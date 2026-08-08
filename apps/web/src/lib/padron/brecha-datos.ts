/**
 * La capa de I/O de la brecha: junta las tres señales que ya están en la base y
 * que nadie estaba mirando juntas, y se las pasa a `brecha.ts` (que es puro).
 *
 * LAS TRES LECTURAS, Y NINGUNA ES UN N+1
 *   · plata por cuenta  — el catálogo y las contrataciones de las ~194 cuentas
 *                         se traen de una vez, igual que en el cierre mensual.
 *   · SoftGuard         — viaja en la misma consulta del padrón
 *                         (`cargarPerfilesDelPadron`), en los campos `sg_*`.
 *   · pagos             — dos consultas con `distinct` por cuenta: el último
 *                         pago acreditado y la primera cuota emitida. La segunda
 *                         es la que le pone escala a "nunca pagó" (ver
 *                         `primerosPeriodosFacturados`).
 *
 * EL IMPORTE POR CUENTA SE CALCULA CON `conceptosDeCuenta`, NO CON
 * `costo_mensual`. Ese campo quedó como override legacy y hoy dice $15.000 en
 * cuentas a las que la contratación de ABONO_BASE les cobra $20.000: leerlo
 * directo subestimaría el techo de la brecha en un 25%. Es la misma función que
 * usa `ejecutarCierreMensual` para emitir la cuota, así que lo que este informe
 * llama "plata en riesgo" es exactamente lo que se cobra.
 *
 * SIN `import "server-only"`: vive en `src/lib/padron/`, que
 * `scripts/auditar-padron.ts` carga bajo tsx. Usa Prisma, así que nunca se
 * importa desde un componente de cliente.
 */

import { prisma } from "@/lib/prisma/client";
import { cargarCatalogo, contratacionesVigentes, tarifaEstandarVigente } from "@/lib/servicios/catalogo";
import { conceptosDeCuenta, importeMensual as importeDeConceptos } from "@/lib/tarifario";
import { armarBrecha, type CuentaDelPadron, type InformeBrecha } from "./brecha";
import type { PeriodoAuditoria } from "./parseo-treinta";
import type { PerfilDelPadron } from "./repositorio";
import type { PropuestaVinculo, TitularBase } from "./tipos";

/**
 * Lo que el portal cobra por mes por cada cuenta viva, indexado por `cuenta_id`.
 *
 * `al` es la fecha a la que se resuelven vigencias y escalones de precio. Se
 * pasa desde afuera —y siempre es el primer día del período auditado, igual que
 * en el cierre mensual— para que el mismo export corrido en dos días distintos
 * dé el mismo informe.
 */
export async function importesPorCuenta(perfiles: PerfilDelPadron[], al: Date): Promise<Map<string, number>> {
  const importes = new Map<string, number>();
  const idsCuenta = perfiles.flatMap((p) => p.cuentas.map((c) => c.id));
  if (idsCuenta.length === 0) return importes;

  const catalogo = await cargarCatalogo();
  const [tarifaEstandar, contratacionesPorCuenta] = await Promise.all([
    tarifaEstandarVigente(al, catalogo),
    contratacionesVigentes(idsCuenta, al),
  ]);

  for (const perfil of perfiles) {
    for (const cuenta of perfil.cuentas) {
      importes.set(
        cuenta.id,
        importeDeConceptos(
          conceptosDeCuenta({
            // `costo_mensual` es un Decimal de Prisma: la conversión es
            // explícita para que nunca se opere sobre un objeto.
            costoMensual: cuenta.costo_mensual === null ? null : Number(cuenta.costo_mensual),
            contrataciones: contratacionesPorCuenta.get(cuenta.id) ?? [],
            catalogo,
            tarifaEstandar,
            al,
          }),
        ),
      );
    }
  }

  return importes;
}

/**
 * El período del último `Pago` en estado PAGADO de cada cuenta.
 *
 * Se busca por PERÍODO (mes/año) y no por `acreditado_en`: el período es lo que
 * dice qué mes quedó cubierto, y `acreditado_en` viene en null en los pagos
 * cargados a mano. `distinct` deja una sola fila por cuenta —la más nueva— así
 * que la consulta no crece con los meses de historial.
 */
export async function ultimosPagosPorCuenta(
  cuentaIds: string[],
): Promise<Map<string, PeriodoAuditoria>> {
  const ultimos = new Map<string, PeriodoAuditoria>();
  if (cuentaIds.length === 0) return ultimos;

  const filas = await prisma.pago.findMany({
    where: { estado: "PAGADO", cuenta_id: { in: cuentaIds } },
    select: { cuenta_id: true, mes: true, anio: true },
    orderBy: [{ cuenta_id: "asc" }, { anio: "desc" }, { mes: "desc" }],
    distinct: ["cuenta_id"],
  });

  for (const fila of filas) ultimos.set(fila.cuenta_id, { mes: fila.mes, anio: fila.anio });
  return ultimos;
}

/**
 * El período de la PRIMERA cuota que el portal le emitió a cada cuenta, en
 * cualquier estado.
 *
 * Es la escala que le falta a "nunca pagó". `ejecutarCierreMensual` crea un
 * `Pago` por cuenta ACTIVA y por mes, así que la cuota más vieja de una cuenta
 * dice desde cuándo el portal le viene cobrando: sin ese dato, el cliente que se
 * fue hace dos años y el que se dio de alta el mes pasado son la misma fila —
 * los dos tienen cero pagos acreditados— y la señal 3 los acusa a los dos.
 *
 * Sin filtro de estado A PROPÓSITO: la pregunta es desde cuándo se le EMITE, no
 * desde cuándo paga. Mismo `distinct` que la consulta de arriba, en el orden
 * inverso, así que tampoco crece con los meses de historial.
 */
export async function primerosPeriodosFacturados(
  cuentaIds: string[],
): Promise<Map<string, PeriodoAuditoria>> {
  const primeros = new Map<string, PeriodoAuditoria>();
  if (cuentaIds.length === 0) return primeros;

  const filas = await prisma.pago.findMany({
    where: { cuenta_id: { in: cuentaIds } },
    select: { cuenta_id: true, mes: true, anio: true },
    orderBy: [{ cuenta_id: "asc" }, { anio: "asc" }, { mes: "asc" }],
    distinct: ["cuenta_id"],
  });

  for (const fila of filas) primeros.set(fila.cuenta_id, { mes: fila.mes, anio: fila.anio });
  return primeros;
}

export interface EntradaInformeBrecha {
  /** Padrón vivo completo, tal como lo devuelve `cargarPerfilesDelPadron`. */
  perfiles: PerfilDelPadron[];
  /** Los mismos perfiles en forma de titular (`aTitularBase`). */
  titulares: TitularBase[];
  /** Las propuestas con las decisiones humanas YA aplicadas. */
  propuestas: PropuestaVinculo[];
  /** Primer día del período auditado: resuelve precios y vigencias. */
  al: Date;
  /** Momento de referencia: decide si la proyección de SoftGuard todavía sirve. */
  ahora: Date;
  /** Importes ya calculados, si el que llama los tiene. Si no, se calculan acá. */
  importes?: Map<string, number>;
}

/** Lee las tres señales de la base y arma el informe de brecha. */
export async function cargarInformeBrecha(entrada: EntradaInformeBrecha): Promise<InformeBrecha> {
  const { perfiles, titulares, propuestas, al, ahora } = entrada;

  const idsCuenta = perfiles.flatMap((p) => p.cuentas.map((c) => c.id));
  const [importes, ultimosPagos, primerosPagos] = await Promise.all([
    entrada.importes ? Promise.resolve(entrada.importes) : importesPorCuenta(perfiles, al),
    ultimosPagosPorCuenta(idsCuenta),
    primerosPeriodosFacturados(idsCuenta),
  ]);

  const cuentas: CuentaDelPadron[] = perfiles.flatMap((perfil) =>
    perfil.cuentas.map((cuenta) => ({
      cuenta_id: cuenta.id,
      softguard_ref: cuenta.softguard_ref,
      perfil_id: perfil.id,
      titular: perfil.nombre,
      telefono: perfil.telefono,
      descripcion: cuenta.descripcion,
      estado: cuenta.estado,
      importeMensual: importes.get(cuenta.id) ?? 0,
      sgSituacion: cuenta.sg_situacion,
      sgEnFalloTst: cuenta.sg_en_fallo_tst,
      sgFalloTstDesde: cuenta.sg_fallo_tst_desde,
      sgSyncedAt: cuenta.sg_synced_at,
      ultimoPagoPeriodo: ultimosPagos.get(cuenta.id) ?? null,
      primerPeriodoFacturado: primerosPagos.get(cuenta.id) ?? null,
    })),
  );

  return armarBrecha({ cuentas, titulares, propuestas, ahora });
}
