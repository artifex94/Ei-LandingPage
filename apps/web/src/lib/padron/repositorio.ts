/**
 * Las lecturas de base que comparten la pantalla `/admin/padron` y el script
 * `scripts/auditar-padron.ts`.
 *
 * No es una capa por prolijidad: acá viven dos definiciones que, duplicadas,
 * hacen que los dos caminos hablen de padrones distintos.
 *
 *   · QUIÉN ES DEL PADRÓN VIVO — un perfil CLIENTE con al menos una cuenta que
 *     no esté en BAJA_DEFINITIVA. Si la pantalla contara las bajas y el script
 *     no, la brecha contra Treinta daría dos números y ninguno sería falso.
 *   · QUÉ SE HACE CON UN VINCULADO HUÉRFANO — el que apunta a un perfil que ya
 *     no está en ese padrón. Esa decisión NO se puede aplicar (no hay a quién
 *     apuntar) y dejarla pasar la haría comportarse como un DESCARTADO: vaciaría
 *     los candidatos y el contacto desaparecería de la revisión justo cuando más
 *     falta hace mirarlo.
 *
 * SIN `import "server-only"`: lo importa el script bajo tsx. Usa Prisma, así
 * que nunca se importa desde un componente de cliente.
 */

import { prisma } from "@/lib/prisma/client";
import { fechaAR, horaCortaAR } from "@/lib/fecha-ar";
import { normalizarContacto, type DecisionPrevia } from "./decisiones";
import { parsearClavePeriodo, type FilaTreinta, type PeriodoAuditoria } from "./parseo-treinta";
import type { CuentaPortalVista } from "./vista";
import type { EstadoDecision, TitularBase, VinculoGuardado } from "./tipos";

/** Plataforma externa de esta auditoría. Hoy hay una sola. */
export const PLATAFORMA = "TREINTA" as const;

/** Perfil del padrón vivo con sus cuentas, tal como lo devuelve la consulta. */
export interface PerfilDelPadron {
  id: string;
  nombre: string;
  telefono: string | null;
  cuentas: {
    id: string;
    softguard_ref: string;
    estado: string;
    costo_mensual: unknown;
    descripcion: string;
    /** Proyección SoftGuard: la señal 2 de la brecha (ver `brecha.ts`). */
    sg_situacion: string | null;
    sg_en_fallo_tst: boolean;
    sg_fallo_tst_desde: Date | null;
    sg_synced_at: Date | null;
  }[];
}

/**
 * Titulares CLIENTE con al menos una cuenta viva, con sus cuentas vivas.
 *
 * Devuelve el perfil completo (con `costo_mensual` y `estado` de cada cuenta)
 * aunque la pantalla sólo use el nombre y las refs: el script calcula plata
 * sobre estas mismas filas y una segunda consulta con otro `where` es la forma
 * más fácil de que los dos informes dejen de coincidir.
 */
export async function cargarPerfilesDelPadron(): Promise<PerfilDelPadron[]> {
  return prisma.perfil.findMany({
    where: { rol: "CLIENTE", cuentas: { some: { estado: { not: "BAJA_DEFINITIVA" } } } },
    select: {
      id: true,
      nombre: true,
      telefono: true,
      cuentas: {
        where: { estado: { not: "BAJA_DEFINITIVA" } },
        select: {
          id: true,
          softguard_ref: true,
          estado: true,
          costo_mensual: true,
          // La dirección no la usa el matcheo: la usa la sección de diferencias
          // para poder decir CUÁLES son las cuentas que el portal tiene de más.
          descripcion: true,
          // Proyección SoftGuard. Viaja en ESTA consulta y no en una aparte
          // porque es la segunda señal de la brecha (`brecha.ts`) y tiene que
          // hablar de las mismas cuentas que el resto del informe: una lectura
          // separada, con su propio `where`, podría traer un padrón distinto.
          sg_situacion: true,
          sg_en_fallo_tst: true,
          sg_fallo_tst_desde: true,
          sg_synced_at: true,
        },
        orderBy: { softguard_ref: "asc" },
      },
    },
    orderBy: { nombre: "asc" },
  });
}

/** Lo mínimo que el matcheo necesita de un titular. */
export function aTitularBase(perfil: PerfilDelPadron): TitularBase {
  return {
    perfil_id: perfil.id,
    nombre: perfil.nombre,
    telefono: perfil.telefono,
    refs: perfil.cuentas.map((c) => c.softguard_ref),
    cuentas: perfil.cuentas.length,
  };
}

/**
 * Un vínculo VINCULADO cuyo titular ya no está en el padrón vivo: el perfil se
 * quedó sin cuentas fuera de BAJA_DEFINITIVA, dejó de ser CLIENTE, o (raro,
 * porque el CHECK de la base lo frena) se borró y la FK lo dejó en null.
 */
export interface VinculoHuerfano {
  id: string;
  contacto: string;
  perfil_id: string | null;
  perfil_nombre: string | null;
}

export interface DecisionesGuardadas {
  /** Las que la lógica pura puede aplicar. */
  decisiones: DecisionPrevia[];
  /** Todas las filas, para poder mostrarlas y deshacerlas desde la pantalla. */
  vinculos: VinculoGuardado[];
  huerfanos: VinculoHuerfano[];
  /** Vínculos en PENDIENTE: propuestas guardadas, todavía sin revisar. */
  pendientes: number;
}

/** "07/08/2026 15:57" en hora de Argentina, o null si nunca se decidió. */
function momento(fecha: Date | null): string | null {
  return fecha ? `${fechaAR(fecha)} ${horaCortaAR(fecha)}` : null;
}

/**
 * Trae lo que un humano ya decidió sobre los contactos de Treinta.
 *
 * Se leen TODOS los vínculos de la plataforma (son ~100 filas) y no sólo los
 * del export de hoy: hace falta el padrón completo de decisiones para poder
 * avisar que un contacto volvió con otra grafía.
 *
 * `titulares` tiene que ser el padrón vivo COMPLETO (incluidos los perfiles que
 * quedan fuera del padrón real): es contra esa lista que se resuelve si un
 * VINCULADO tiene a quién apuntar.
 */
export async function cargarDecisiones(titulares: TitularBase[]): Promise<DecisionesGuardadas> {
  const filas = await prisma.vinculoExterno.findMany({
    where: { plataforma: PLATAFORMA },
    select: {
      id: true,
      contacto_externo: true,
      estado: true,
      notas: true,
      perfil_id: true,
      decidido_por: true,
      decidido_en: true,
      perfil: { select: { nombre: true } },
    },
    orderBy: { contacto_externo: "asc" },
  });

  const porPerfil = new Map(titulares.map((t) => [t.perfil_id, t]));
  const decisiones: DecisionPrevia[] = [];
  const vinculos: VinculoGuardado[] = [];
  const huerfanos: VinculoHuerfano[] = [];
  let pendientes = 0;

  for (const fila of filas) {
    if (fila.estado === "PENDIENTE") pendientes++;

    const titular = fila.perfil_id ? (porPerfil.get(fila.perfil_id) ?? null) : null;

    vinculos.push({
      id: fila.id,
      contacto_externo: fila.contacto_externo,
      // El estado viene tipado con el enum de Prisma: si algún día se agrega un
      // valor en la base y no en `EstadoDecision`, esta línea no compila.
      estado: fila.estado satisfies EstadoDecision,
      perfil_id: fila.perfil_id,
      perfil_nombre: fila.perfil?.nombre ?? null,
      notas: fila.notas,
      decidido_por: fila.decidido_por,
      decidido_en: momento(fila.decidido_en),
    });

    if (fila.estado === "VINCULADO" && !titular) {
      huerfanos.push({
        id: fila.id,
        contacto: fila.contacto_externo,
        perfil_id: fila.perfil_id,
        perfil_nombre: fila.perfil?.nombre ?? null,
      });
      continue;
    }

    decisiones.push({
      contacto_externo: normalizarContacto(fila.contacto_externo),
      estado: fila.estado,
      titular,
      notas: fila.notas,
    });
  }

  return { decisiones, vinculos, huerfanos, pendientes };
}

/**
 * La importación del MES MÁS RECIENTE, o null si nunca se subió nada.
 *
 * Ordena por `periodo` y no por `created_at`, y la diferencia es cara: la
 * pantalla entera —tablero, cola, resueltos, titulares sin contacto— se arma a
 * partir de esta única fila y NO hay selector de importación. Con el orden por
 * fecha de carga, subir por equivocación el export de un mes viejo (Treinta
 * genera nombres opacos tipo "61656331-3066-...-070826155736.xlsx", imposibles de
 * distinguir de un vistazo) hacía retroceder la pantalla un mes entero y dejaba
 * el snapshot nuevo inalcanzable desde la interfaz. Con el orden por período, el
 * archivo viejo se guarda —el histórico sirve— pero la pantalla sigue mostrando
 * el mes que corresponde.
 *
 * `periodo` es "AAAA-MM", así que el orden alfabético ES el cronológico.
 * `created_at` desempata: reimportar el mismo mes gana sobre la carga anterior.
 */
export async function ultimaImportacion() {
  return prisma.importacionExterna.findFirst({
    where: { plataforma: PLATAFORMA },
    orderBy: [{ periodo: "desc" }, { created_at: "desc" }],
  });
}

/** Las filas crudas que se guardaron en esa importación, en orden de planilla. */
export async function filasDeImportacion(importacionId: string) {
  return prisma.filaExterna.findMany({
    where: { importacion_id: importacionId },
    orderBy: { fila: "asc" },
  });
}

/** Las cuentas vivas de cada titular, indexadas por `perfil_id`. */
export function cuentasPorTitular(perfiles: PerfilDelPadron[]): Record<string, CuentaPortalVista[]> {
  const indice: Record<string, CuentaPortalVista[]> = {};
  for (const perfil of perfiles) {
    indice[perfil.id] = perfil.cuentas.map((c) => ({
      ref: c.softguard_ref,
      estado: c.estado,
      descripcion: c.descripcion,
    }));
  }
  return indice;
}

/**
 * TODO lo que hace falta para armar la vista del padrón, leído de una sola vez.
 *
 * Existe porque hay DOS caminos que necesitan exactamente lo mismo: la pantalla
 * `/admin/padron`, que lo muestra, y las acciones que proponen altas de cuentas,
 * que tienen que razonar sobre las MISMAS diferencias que la persona está
 * viendo. Con la carga duplicada, un detalle que se moviera en un lado —el mes
 * que se elige, cómo se normaliza el contacto de una fila— haría que la acción
 * decidiera sobre un cruce distinto del que se ve en pantalla, sin ningún
 * síntoma visible.
 *
 * Devuelve null si nunca se importó ninguna planilla.
 */
export async function cargarContextoPadron() {
  const importacion = await ultimaImportacion();
  if (!importacion) return null;

  const [filasGuardadas, perfiles] = await Promise.all([
    filasDeImportacion(importacion.id),
    cargarPerfilesDelPadron(),
  ]);
  const titulares = perfiles.map(aTitularBase);
  const { decisiones, vinculos, huerfanos } = await cargarDecisiones(titulares);

  // Las filas vuelven a la misma forma con la que las leyó el parser, así el
  // agrupado por contacto y la clasificación de abono corren con el código de
  // siempre en vez de con una segunda versión escrita para la pantalla.
  const filas: FilaTreinta[] = filasGuardadas.map((f) => ({
    fila: f.fila,
    fecha: f.fecha,
    vendedor: f.vendedor ?? "",
    descripcion: f.descripcion,
    contacto: f.contacto_externo,
    producto: f.producto,
    cantidad: f.cantidad,
    precio_unitario: Number(f.precio_unit),
    total: Number(f.total),
  }));

  // El período es el que se auditó al importar, no el mes de hoy: la pantalla
  // tiene que mostrar exactamente lo mismo que se guardó.
  const periodo: PeriodoAuditoria | null = parsearClavePeriodo(importacion.periodo);

  return {
    importacion,
    periodo,
    filas,
    perfiles,
    titulares,
    decisiones,
    vinculos,
    huerfanos,
    cuentasPorTitular: cuentasPorTitular(perfiles),
  };
}
