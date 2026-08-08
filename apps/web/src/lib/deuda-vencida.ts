/**
 * Criterio ÚNICO de "deuda vencida" — lógica PURA (sin React y sin cliente
 * Prisma en runtime: el único import es de tipos, que TypeScript borra al
 * compilar, así los scripts CLI lo pueden importar bajo `tsx`).
 *
 * Un pago cuenta como deuda vencida si:
 *   a) su estado es VENCIDO — el cierre mensual ya lo transicionó; o
 *   b) su estado es PENDIENTE y su período YA CERRÓ (es anterior al período de
 *      referencia): el cron todavía no corrió, pero el mes ya pasó.
 *
 * La cuota del período EN CURSO NO es deuda: se emite el día 1 y el cliente
 * tiene todo el mes para pagarla. Confundirlas fue exactamente el bug del
 * cierre mensual, que le mandaba un aviso de morosidad a titulares al día por
 * la cuota que su propio paso 1 acababa de crear.
 *
 * Este archivo es la fuente de verdad de ese criterio. Antes vivía copiado en
 * cuatro lugares (`TesoreriaVista`, `MorosidadVista`, el hub de mensajería y,
 * mal, el cron); ahora todos lo importan de acá. Expone las DOS formas del
 * MISMO criterio y los tests las mantienen alineadas:
 *
 *   - `filtroPagoVencido` para el `where` de Prisma (filtrar en la base);
 *   - `esDeudaVencida` / `soloDeudaVencida` para filtrar en memoria.
 *
 * Todo lo que no sea VENCIDO ni PENDIENTE (PAGADO, PROCESANDO) queda afuera a
 * propósito: un pago en verificación manual no es mora del cliente.
 *
 * El criterio tiene una SEGUNDA mitad, la del MONTO: deber $0 no es adeudar
 * (una cuenta bonificada emite cuotas de $0 que vencen igual). Esa mitad estaba
 * copiada en /admin/morosidad, en el ranking de deudores del hub y en el aviso
 * del cron, y faltaba en la cobranza progresiva — que llegaba a auto-suspender
 * por una deuda de $0. Vive acá, junto a la del período, en las mismas tres
 * formas: `filtroPagoCobrable`, `esDeudaCobrable` y `soloDeudaCobrable`.
 */

import type { Prisma } from "@/generated/prisma/client";

/** Período de facturación, con el mes 1-indexado igual que en `Pago`. */
export interface Periodo {
  mes: number;
  anio: number;
}

/** Lo mínimo de un `Pago` para decidir si es deuda vencida. */
export interface PagoConPeriodo {
  mes: number;
  anio: number;
  estado: string;
}

/** Lo mínimo para decidir además si esa deuda es COBRABLE (tiene monto). */
export interface PagoConMonto extends PagoConPeriodo {
  importe: number;
}

/**
 * Período de referencia al que pertenece una fecha (default: ahora).
 *
 * Se pasa explícito a todas las funciones de este módulo en vez de leer
 * `new Date()` adentro: así el criterio queda determinista y testeable, y el
 * cron puede usar el MISMO período con el que emitió las cuotas del paso 1
 * aunque la corrida se demore o se re-ejecute otro día del mes.
 */
export function periodoDe(fecha: Date = new Date()): Periodo {
  return { mes: fecha.getMonth() + 1, anio: fecha.getFullYear() };
}

/** `true` si `periodo` es anterior a `ref`, es decir: ya cerró. */
export function periodoYaCerro(periodo: Periodo, ref: Periodo): boolean {
  return periodo.anio < ref.anio || (periodo.anio === ref.anio && periodo.mes < ref.mes);
}

/** Predicado en memoria del criterio compartido de deuda vencida. */
export function esDeudaVencida(pago: PagoConPeriodo, ref: Periodo): boolean {
  if (pago.estado === "VENCIDO") return true;
  if (pago.estado !== "PENDIENTE") return false;
  return periodoYaCerro(pago, ref);
}

/** Se queda solo con los pagos que son deuda vencida, del más antiguo al más reciente. */
export function soloDeudaVencida<T extends PagoConPeriodo>(pagos: readonly T[], ref: Periodo): T[] {
  return pagos
    .filter((p) => esDeudaVencida(p, ref))
    .sort((a, b) => a.anio - b.anio || a.mes - b.mes);
}

/**
 * El mismo criterio, escrito como `where` de Prisma para no traer de la base lo
 * que después habría que descartar en memoria.
 *
 * Sirve tanto de filtro de `Pago` (`where: filtro`, `pagos: { where: filtro }`)
 * como de condición de existencia (`pagos: { some: filtro }`).
 */
export function filtroPagoVencido(ref: Periodo): Prisma.PagoWhereInput {
  return {
    OR: [
      { estado: "VENCIDO" },
      {
        estado: "PENDIENTE",
        OR: [{ anio: { lt: ref.anio } }, { anio: ref.anio, mes: { lt: ref.mes } }],
      },
    ],
  };
}

// ── Criterio completo: período vencido + monto ───────────────────────────────
//
// Un pago de $0 que venció NO es deuda. Pasa de verdad: una cuenta bonificada
// (`costo_mensual = 0`) emite una cuota de $0 todos los meses y el paso 2 del
// cierre se la marca VENCIDO igual. Reclamarla —o peor, suspender el monitoreo
// por ella— es acusar a alguien que no debe nada.

/** El criterio completo: deuda vencida Y con monto a cobrar. */
export function esDeudaCobrable(pago: PagoConMonto, ref: Periodo): boolean {
  return pago.importe > 0 && esDeudaVencida(pago, ref);
}

/** Se queda solo con la deuda cobrable, del período más antiguo al más reciente. */
export function soloDeudaCobrable<T extends PagoConMonto>(pagos: readonly T[], ref: Periodo): T[] {
  return soloDeudaVencida(pagos, ref).filter((pago) => pago.importe > 0);
}

/** El criterio completo escrito como `where` de Prisma (las dos mitades en AND). */
export function filtroPagoCobrable(ref: Periodo): Prisma.PagoWhereInput {
  return { ...filtroPagoVencido(ref), importe: { gt: 0 } };
}
