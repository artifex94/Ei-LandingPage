import { prisma } from "@/lib/prisma/client";
import { TARIFA_FALLBACK_PESOS } from "@/lib/constants/billing";
import {
  escalonVigente,
  tarifaEstandarDeFuentes,
  type ContratacionVigente,
  type ServicioCatalogo,
} from "@/lib/tarifario";

/**
 * Capa de I/O del tarifario: lee el catálogo comercial y las contrataciones y
 * las entrega en las estructuras que consume `src/lib/tarifario.ts` (que es
 * puro y no sabe nada de Prisma).
 *
 * Regla de performance: el cron mensual recorre ~200 cuentas, así que todo lo
 * que se necesita para el loop se trae ANTES en una sola query. Nada de N+1.
 *
 * SIN `import "server-only"` A PROPÓSITO: este módulo lo comparten el runtime de
 * Next y los CLI que corren con `tsx` fuera del bundler —el cron mensual
 * (scripts/cron-mensual.ts, vía src/lib/cron/cierre-mensual.ts) y la migración
 * de tarifas (scripts/migrar-cuentas-a-servicios.ts)—. `server-only` es un
 * marcador que sólo resuelve el bundler de Next: bajo Node es un paquete que no
 * está instalado y el `require` muere con `Cannot find module 'server-only'`
 * antes de ejecutar una sola línea. El guardián contra el cliente sigue estando
 * donde importa (`src/lib/auth/*`, `src/lib/parametros.ts`) y acá lo cubre
 * Prisma: un Client Component que importe esto no compila igual.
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
  descripcion: string | null;
  tipo: string;
  ambito: string;
  facturable: boolean;
  contratable_online: boolean;
  activo: boolean;
  grupo_exclusivo: string | null;
  requiere_codigo: string | null;
  permite_cantidad: boolean;
  metadata: string | null;
  orden: number;
  precios: { monto: unknown; vigente_desde: Date }[];
}): ServicioCatalogo {
  return {
    id: row.id,
    codigo: row.codigo,
    nombre: row.nombre,
    descripcion: row.descripcion,
    tipo: row.tipo as ServicioCatalogo["tipo"],
    ambito: row.ambito as ServicioCatalogo["ambito"],
    facturable: row.facturable,
    contratable_online: row.contratable_online,
    activo: row.activo,
    grupo_exclusivo: row.grupo_exclusivo,
    requiere_codigo: row.requiere_codigo,
    permite_cantidad: row.permite_cantidad,
    metadata: row.metadata,
    orden: row.orden,
    // Decimal de Prisma → number explícito: sumar Decimals como strings da
    // resultados absurdos ("20000" + "10000" = "2000010000").
    precios: row.precios.map((p) => ({ monto: Number(p.monto), vigente_desde: p.vigente_desde })),
  };
}

/**
 * Catálogo con su historial de precios, indexado por código. UNA query.
 *
 * Trae TODOS los servicios, también los `activo = false`. `activo` es
 * disponibilidad comercial (¿se puede vender?), NO baja de los contratos que
 * ya existen: si el catálogo de cobro filtrara por ese flag, apagarlo dejaría
 * de facturarle el servicio a todos los que ya lo tienen contratado, sin baja,
 * sin log y sin aviso. El flag lo hace valer `validarContratacion` en el alta;
 * para dejar de cobrar hay que cerrar la contratación (`vigente_hasta`).
 */
export async function cargarCatalogo(): Promise<Map<string, ServicioCatalogo>> {
  try {
    const servicios = await prisma.servicio.findMany({
      select: {
        id: true,
        codigo: true,
        nombre: true,
        descripcion: true,
        tipo: true,
        ambito: true,
        facturable: true,
        contratable_online: true,
        activo: true,
        grupo_exclusivo: true,
        requiere_codigo: true,
        permite_cantidad: true,
        metadata: true,
        orden: true,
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
    cuenta_id: row.cuenta_id,
    servicio_codigo: row.servicio.codigo,
    cantidad: row.cantidad,
    precio_pactado: row.precio_pactado === null ? null : Number(row.precio_pactado),
    estado: row.estado,
    vigente_desde: row.vigente_desde,
    vigente_hasta: row.vigente_hasta,
  };
}

/**
 * Filtro de vigencia en SQL: [vigente_desde, vigente_hasta), sin las
 * CANCELADA. Las SOLICITADA entran a propósito: no cobran (eso lo decide
 * `contratacionAplica`, que exige ACTIVA) pero sí ocupan el índice único
 * parcial de la base, así que `validarContratacion` tiene que verlas para
 * poder explicar "ya hay una solicitud pendiente" en vez de reventar.
 */
function whereVigente(al: Date) {
  return {
    estado: { not: "CANCELADA" as const },
    vigente_desde: { lte: al },
    OR: [{ vigente_hasta: null }, { vigente_hasta: { gt: al } }],
  };
}

/**
 * Filtro de las contrataciones que pueden CHOCAR con un alta: igual que
 * `whereVigente` pero sin el piso de `vigente_desde`, porque una contratación
 * futura también ocupa el índice único parcial.
 */
function whereEnConflicto(al: Date) {
  return {
    estado: { not: "CANCELADA" as const },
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
 * Contrataciones de TODAS las cuentas vivas de un titular que pueden chocar
 * con un alta. Es la lista que hay que pasarle a `validarContratacion` cuando
 * el servicio es de ámbito TITULAR: SmartPanics se contrata una vez por
 * cliente, no por instalación.
 *
 * Excluye las cuentas dadas de BAJA_DEFINITIVA: una contratación que quedó
 * colgada de una instalación muerta ya no se cobra (el cron sólo recorre
 * cuentas ACTIVA), así que tampoco puede bloquear el re-alta en otra cuenta
 * del mismo titular.
 */
export async function contratacionesDelTitular(perfilId: string, al: Date): Promise<ContratacionVigente[]> {
  try {
    const filas = await prisma.cuentaServicio.findMany({
      where: {
        cuenta: { perfil_id: perfilId, estado: { not: "BAJA_DEFINITIVA" } },
        ...whereEnConflicto(al),
      },
      select: SELECT_CONTRATACION,
    });
    return filas.map(aContratacion);
  } catch (err) {
    console.warn("[servicios/catalogo] no se pudieron leer las contrataciones del titular:", err);
    return [];
  }
}

/**
 * Cierra las contrataciones abiertas de una cuenta. Se llama cuando la
 * instalación se da de BAJA_DEFINITIVA.
 *
 * Por qué hace falta: el cierre mensual sólo recorre cuentas ACTIVA, así que
 * una contratación que queda abierta en una cuenta muerta deja de cobrarse
 * para siempre sin que nadie lo registre — y encima, si era de ámbito TITULAR
 * (SmartPanics es una sola app para todas las cuentas del cliente), bloquea el
 * re-alta en otra cuenta del mismo titular. Cerrarlas deja el estado explícito:
 * si el cliente sigue usando la app, se vuelve a contratar en una cuenta viva.
 *
 * Las SOLICITADA se CANCELAN en vez de cerrarse con fecha: nunca llegaron a
 * cobrar, así que "estuvo vigente hasta el X" sería falso. Además, una fila
 * SOLICITADA con `vigente_hasta` seguía apareciendo en la cola de
 * /admin/servicios como si se pudiera confirmar.
 *
 * Best-effort: mientras el SQL del catálogo no esté aplicado la tabla no
 * existe y la baja de la cuenta ya se guardó igual.
 */
export async function cerrarContratacionesDeCuenta(cuentaId: string, al: Date): Promise<number> {
  try {
    const [canceladas, cerradas] = await prisma.$transaction([
      prisma.cuentaServicio.updateMany({
        where: { cuenta_id: cuentaId, vigente_hasta: null, estado: "SOLICITADA" },
        data: { estado: "CANCELADA" },
      }),
      prisma.cuentaServicio.updateMany({
        where: { cuenta_id: cuentaId, vigente_hasta: null, estado: "ACTIVA" },
        data: { vigente_hasta: al },
      }),
    ]);
    return canceladas.count + cerradas.count;
  } catch (err) {
    console.warn("[servicios/catalogo] no se pudieron cerrar las contrataciones de la cuenta:", err);
    return 0;
  }
}

/**
 * Tarifa estándar del abono a una fecha. Hay DOS fuentes conviviendo durante
 * la transición y gana la que empezó a regir más tarde (ver
 * `tarifaEstandarDeFuentes`):
 *   - el escalón vigente de ABONO_BASE en el catálogo nuevo;
 *   - la `TarifaHistorico` vigente, que es lo que edita /admin/configuracion.
 * Si no hay ninguna, TARIFA_FALLBACK_PESOS.
 *
 * Por qué NO es una cascada con el catálogo primero: el seed
 * (prisma/sql-manual/2026-08-07_servicios-seed.sql, paso 3) copia todo
 * `tarifas_historico` como escalones de ABONO_BASE con fechas pasadas. Con
 * precedencia incondicional del catálogo, desde el minuto en que se aplica el
 * seed el panel de tarifas quedaría desconectado del cobro: el admin subiría
 * la tarifa, la pantalla mostraría el número nuevo y el cierre mensual seguiría
 * cobrando el viejo.
 *
 * El lado del panel se resuelve a `al` igual que el del catálogo, así los
 * borradores de factura del período y el pago del período usan el mismo número
 * aunque la tarifa se haya editado a mitad de mes.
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
  const delCatalogo = abono ? escalonVigente(abono.precios, al) : null;

  const tarifa = await prisma.tarifaHistorico.findFirst({
    where: { vigente_desde: { lte: al } },
    orderBy: { vigente_desde: "desc" },
  });
  const delPanel = tarifa ? { monto: Number(tarifa.monto), vigente_desde: tarifa.vigente_desde } : null;

  if (delCatalogo || delPanel) {
    return tarifaEstandarDeFuentes(delCatalogo, delPanel, TARIFA_FALLBACK_PESOS);
  }

  // `al` es anterior a TODA la historia de precios (backfill de un período
  // viejo): se mantiene el criterio de siempre, la tarifa más reciente.
  const ultima = await prisma.tarifaHistorico.findFirst({ orderBy: { vigente_desde: "desc" } });
  return ultima ? Number(ultima.monto) : TARIFA_FALLBACK_PESOS;
}
