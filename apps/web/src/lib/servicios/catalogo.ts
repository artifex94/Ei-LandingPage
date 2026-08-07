import "server-only";

import { prisma } from "@/lib/prisma/client";
import { TARIFA_FALLBACK_PESOS } from "@/lib/constants/billing";
import { precioVigente, type ContratacionVigente, type ServicioCatalogo } from "@/lib/tarifario";

/**
 * Capa de I/O del tarifario: lee el catálogo comercial y las contrataciones y
 * las entrega en las estructuras que consume `src/lib/tarifario.ts` (que es
 * puro y no sabe nada de Prisma).
 *
 * Regla de performance: el cron mensual recorre ~200 cuentas, así que todo lo
 * que se necesita para el loop se trae ANTES en una sola query. Nada de N+1.
 *
 * PRE-MIGRACIÓN — las tablas `servicios`, `servicio_precios` y
 * `cuenta_servicios` recién existen cuando se aplica
 * prisma/sql-manual/2026-08-07_servicios-catalogo.sql. Hasta entonces las
 * lecturas del catálogo devuelven vacío en vez de tirar: con catálogo vacío
 * `conceptosDeCuenta` cae al camino legacy y el sistema factura exactamente
 * igual que antes. Es el mismo criterio best-effort del paso 4 de
 * `ejecutarCierreMensual`. Estos `catch` se pueden borrar una vez aplicado el
 * SQL en producción.
 */

const CODIGO_ABONO_BASE = "ABONO_BASE";

/** Traduce el enum de Prisma al del dominio puro (mismos valores, tipo propio). */
function aServicioCatalogo(row: {
  id: string;
  codigo: string;
  nombre: string;
  tipo: string;
  ambito: string;
  facturable: boolean;
  grupo_exclusivo: string | null;
  requiere_codigo: string | null;
  precios: { monto: unknown; vigente_desde: Date }[];
}): ServicioCatalogo {
  return {
    id: row.id,
    codigo: row.codigo,
    nombre: row.nombre,
    tipo: row.tipo as ServicioCatalogo["tipo"],
    ambito: row.ambito as ServicioCatalogo["ambito"],
    facturable: row.facturable,
    grupo_exclusivo: row.grupo_exclusivo,
    requiere_codigo: row.requiere_codigo,
    // Decimal de Prisma → number explícito: sumar Decimals como strings da
    // resultados absurdos ("20000" + "10000" = "2000010000").
    precios: row.precios.map((p) => ({ monto: Number(p.monto), vigente_desde: p.vigente_desde })),
  };
}

/** Catálogo activo con su historial de precios, indexado por código. UNA query. */
export async function cargarCatalogo(): Promise<Map<string, ServicioCatalogo>> {
  try {
    const servicios = await prisma.servicio.findMany({
      where: { activo: true },
      select: {
        id: true,
        codigo: true,
        nombre: true,
        tipo: true,
        ambito: true,
        facturable: true,
        grupo_exclusivo: true,
        requiere_codigo: true,
        precios: { select: { monto: true, vigente_desde: true }, orderBy: { vigente_desde: "asc" } },
      },
      orderBy: [{ orden: "asc" }, { codigo: "asc" }],
    });

    return new Map(servicios.map((s) => [s.codigo, aServicioCatalogo(s)]));
  } catch (err) {
    console.warn("[servicios/catalogo] no se pudo leer el catálogo, se usa el abono legacy:", err);
    return new Map();
  }
}

type FilaContratacion = {
  cuenta_id: string;
  cantidad: number;
  precio_pactado: unknown;
  estado: string;
  vigente_desde: Date;
  vigente_hasta: Date | null;
  servicio: { codigo: string };
};

function aContratacion(row: FilaContratacion): ContratacionVigente {
  return {
    servicio_codigo: row.servicio.codigo,
    cantidad: row.cantidad,
    precio_pactado: row.precio_pactado === null ? null : Number(row.precio_pactado),
    estado: row.estado,
    vigente_desde: row.vigente_desde,
    vigente_hasta: row.vigente_hasta,
  };
}

/** Filtro de vigencia en SQL: [vigente_desde, vigente_hasta) y sólo ACTIVA. */
function whereVigente(al: Date) {
  return {
    estado: "ACTIVA" as const,
    vigente_desde: { lte: al },
    OR: [{ vigente_hasta: null }, { vigente_hasta: { gt: al } }],
  };
}

const SELECT_CONTRATACION = {
  cuenta_id: true,
  cantidad: true,
  precio_pactado: true,
  estado: true,
  vigente_desde: true,
  vigente_hasta: true,
  servicio: { select: { codigo: true } },
} as const;

/**
 * Contrataciones vigentes de N cuentas a una fecha, agrupadas por cuenta.
 * UNA sola query para todas las cuentas del cron (nada de N+1); las cuentas sin
 * contrataciones simplemente no aparecen en el Map.
 *
 * Nota de ámbito: las contrataciones por TITULAR (SmartPanics) también salen
 * acá, porque se registran contra la cuenta PORTADORA — que es donde se cobran.
 */
export async function contratacionesVigentes(
  cuentaIds: string[],
  al: Date,
): Promise<Map<string, ContratacionVigente[]>> {
  const porCuenta = new Map<string, ContratacionVigente[]>();
  if (cuentaIds.length === 0) return porCuenta;

  try {
    const filas = await prisma.cuentaServicio.findMany({
      where: { cuenta_id: { in: cuentaIds }, ...whereVigente(al) },
      select: SELECT_CONTRATACION,
    });

    for (const fila of filas) {
      const lista = porCuenta.get(fila.cuenta_id);
      if (lista) lista.push(aContratacion(fila));
      else porCuenta.set(fila.cuenta_id, [aContratacion(fila)]);
    }
  } catch (err) {
    console.warn("[servicios/catalogo] no se pudieron leer las contrataciones, se usa el abono legacy:", err);
  }

  return porCuenta;
}

/**
 * Contrataciones vigentes de TODAS las cuentas de un titular. Es la lista que
 * hay que pasarle a `validarContratacion` cuando el servicio es de ámbito
 * TITULAR: SmartPanics se contrata una vez por cliente, no por instalación.
 */
export async function contratacionesDelTitular(perfilId: string, al: Date): Promise<ContratacionVigente[]> {
  try {
    const filas = await prisma.cuentaServicio.findMany({
      where: { cuenta: { perfil_id: perfilId }, ...whereVigente(al) },
      select: SELECT_CONTRATACION,
    });
    return filas.map(aContratacion);
  } catch (err) {
    console.warn("[servicios/catalogo] no se pudieron leer las contrataciones del titular:", err);
    return [];
  }
}

/**
 * Tarifa estándar del abono, en cascada:
 *   1. precio vigente del servicio ABONO_BASE del catálogo nuevo;
 *   2. `TarifaHistorico` más reciente (lo que edita /admin/configuracion);
 *   3. TARIFA_FALLBACK_PESOS.
 *
 * La cascada es lo que deja convivir los dos mundos durante la transición: el
 * admin sigue cambiando la tarifa desde la pantalla de siempre hasta que el
 * catálogo tenga su propio precio de ABONO_BASE cargado.
 *
 * El paso 2 replica el `findFirst` sin filtro de fecha que ya usaban el cron y
 * los borradores de factura: se mantiene tal cual a propósito para no cambiar
 * ningún importe en este PR.
 *
 * `catalogo` es opcional para que quien ya lo cargó (el cron, los borradores)
 * no pague una segunda query.
 */
export async function tarifaEstandarVigente(
  al: Date,
  catalogoPrecargado?: Map<string, ServicioCatalogo>,
): Promise<number> {
  const catalogo = catalogoPrecargado ?? (await cargarCatalogo());
  const abono = catalogo.get(CODIGO_ABONO_BASE);
  if (abono) {
    const precio = precioVigente(abono.precios, al);
    if (precio !== null) return precio;
  }

  const tarifa = await prisma.tarifaHistorico.findFirst({ orderBy: { vigente_desde: "desc" } });
  return tarifa ? Number(tarifa.monto) : TARIFA_FALLBACK_PESOS;
}
