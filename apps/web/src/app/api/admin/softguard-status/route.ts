/**
 * GET /api/admin/softguard-status
 *
 * Diagnóstico de la suite web de SoftGuard (:8080) para el área Sistema:
 *   - sesión: login + validez del token (con latencia)
 *   - módulos: catálogo DesktopModules con disponibilidad por módulo
 *   - sondas: chequeos funcionales de los endpoints que el portal consume
 *
 * SOLO LECTURA. Autenticación: sesión con rol ADMIN.
 */

import { NextResponse } from "next/server";
import { getSesionReal } from "@/lib/auth/session";
import {
  softguardWebApiConfigured,
  pingWebApi,
  fetchModulosDesktop,
  fetchCodigosAlarma,
  fetchEventosHistoricoMM,
  fetchEventosPendientesCount,
  fetchCuentasCount,
  fetchOrdenesServicioCount,
  type ModuloSuite,
} from "@/lib/softguard/api";

export const dynamic = "force-dynamic";

export interface SondaResultado {
  nombre: string;
  ok: boolean;
  ms: number;
  detalle?: string;
  error?: string;
  /**
   * La central respondió, pero entregó menos filas de las que declara tener.
   * No es un fallo de conexión (por eso `ok` sigue en true) y tampoco es una
   * respuesta sana: el panel la marca aparte.
   */
  incompleta?: boolean;
}

export interface SoftguardStatusResponse {
  configurado: boolean;
  at: string;
  sesion: SondaResultado | null;
  modulos: ModuloSuite[];
  sondas: SondaResultado[];
}

async function sondar<T>(
  nombre: string,
  fn: () => Promise<T>,
  detalle: (r: T) => string,
  /** Opcional: cómo saber si esa respuesta vino cortada (listas del ACL). */
  incompleta?: (r: T) => boolean,
): Promise<{ resultado: SondaResultado; valor: T | null }> {
  const t0 = Date.now();
  try {
    const valor = await fn();
    const cortada = incompleta?.(valor) ?? false;
    return {
      resultado: {
        nombre,
        ok: true,
        ms: Date.now() - t0,
        detalle: cortada ? `${detalle(valor)} — LISTA INCOMPLETA` : detalle(valor),
        incompleta: cortada,
      },
      valor,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { resultado: { nombre, ok: false, ms: Date.now() - t0, error }, valor: null };
  }
}

export async function GET() {
  const sesion = await getSesionReal();
  if (!sesion || sesion.perfil.rol !== "ADMIN") {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  const at = new Date().toISOString();

  if (!softguardWebApiConfigured()) {
    return NextResponse.json({
      configurado: false, at, sesion: null, modulos: [], sondas: [],
    } satisfies SoftguardStatusResponse);
  }

  // La sesión primero (hace el login si hace falta); el resto reusa la cookie.
  const ping = await sondar("Sesión (login + token)", () => pingWebApi(), (r) =>
    r.ok ? "token válido" : `token inválido (status ${r.status})`,
  );

  const [mods, cuentas, codigos, historico, pendientes, ordenes] = await Promise.all([
    sondar("Módulos del Desktop", () => fetchModulosDesktop(),
      (r) => `${r.datos.filter((m) => m.disponible).length} disponibles de ${r.datos.length}`,
      (r) => !r.completo,
    ),
    sondar("Cuentas visibles (permisos)", () => fetchCuentasCount(), (n) =>
      n > 0 ? `${n} cuentas` : "0 cuentas — revisar permisos del usuario web",
    ),
    sondar("Catálogo de códigos de alarma", () => fetchCodigosAlarma(),
      (r) => `${r.datos.size} de ${r.total} códigos`,
      (r) => !r.completo,
    ),
    sondar("Eventos (grilla multimonitor)", () => fetchEventosHistoricoMM(1),
      (r) => (r.datos.length > 0 ? `último: ${r.datos[0].codigo} ${r.datos[0].descripcion}` : "sin eventos"),
    ),
    // Cuántas alarmas sin atender tiene la central. Como `fetchCuentasCount`:
    // el número sale del encabezado `total` en UN request. Drenar la cola acá
    // (hasta 20 requests secuenciales) para imprimir un número sería pegarle a
    // la central de producción por un diagnóstico. Si la cola llega cortada al
    // portal, quien lo reporta es el cron en /admin/sync-softguard, que es el
    // único que la drena entera.
    sondar("Cola de eventos pendientes", () => fetchEventosPendientesCount(), (n) =>
      `${n} sin atender`,
    ),
    sondar("Órdenes de servicio (SerTec)", () => fetchOrdenesServicioCount(), (n) =>
      `${n} órdenes`,
    ),
  ]);

  return NextResponse.json({
    configurado: true,
    at,
    sesion: ping.resultado,
    modulos: mods.valor?.datos ?? [],
    sondas: [
      mods.resultado, cuentas.resultado, codigos.resultado,
      historico.resultado, pendientes.resultado, ordenes.resultado,
    ],
  } satisfies SoftguardStatusResponse);
}
