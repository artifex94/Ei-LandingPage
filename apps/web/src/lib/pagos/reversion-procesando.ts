/**
 * Decisión pura de reversión de pagos PROCESANDO vencidos (H2/H9).
 *
 * Un pago queda PROCESANDO cuando el cliente avisa una transferencia, genera
 * una intención de Talo o un webhook detecta discrepancia de monto. Si nadie
 * lo resuelve en `diasLimite` días, el barrido diario lo revierte para que la
 * deuda no quede "congelada" en un estado intermedio para siempre.
 *
 * Revertir solo es seguro cuando NO hubo plata movida (aviso sin confirmar,
 * intención de Talo abandonada). Las discrepancias de monto de Mercado Pago
 * (H7) vienen de un payment `approved`: la pasarela YA capturó el dinero, y
 * revertirlas reabriría como deuda un pago cobrado → MANTENER (ver abajo).
 *
 * Sin efectos, sin Prisma: el barrido (`ejecutarBarridoDiario`) lee/escribe la
 * DB y solo delega acá la decisión por pago.
 */

import type { MetodoPago } from "@/generated/prisma/client";

const MS_POR_DIA = 24 * 60 * 60 * 1000;

export interface PagoProcesando {
  mes: number;
  anio: number;
  procesando_desde: Date | null;
  metodo: MetodoPago | null;
}

export type DecisionReversionProcesando = "MANTENER" | "PENDIENTE" | "VENCIDO";

/**
 * - `metodo` MERCADOPAGO → MANTENER: PROCESANDO con ese método solo nace del
 *   path de discrepancia de monto de `acreditarReferencia` (H7) — MP ya
 *   capturó la plata y no reintenta el webhook (recibió 200). Revertirlo
 *   sacaría el pago de la bandeja y reabriría la deuda de un cobro real
 *   (doble cobro). Queda hasta resolución humana. OJO: si Talo empezara a
 *   informar monto, sus discrepancias (metodo TALO_CVU) serían
 *   indistinguibles de una intención abierta — habría que marcarlas
 *   explícitamente antes de habilitar esa verificación.
 * - `procesando_desde` null (dato pre-migración sin backfill) o límite aún no
 *   cumplido → MANTENER.
 * - Límite cumplido: si el período (mes, anio) es anterior al mes de `hoy` →
 *   VENCIDO (misma regla que el paso 2 del cierre mensual); si no → PENDIENTE.
 */
export function decidirReversionProcesando(
  pago: PagoProcesando,
  hoy: Date,
  diasLimite: number,
): DecisionReversionProcesando {
  if (pago.metodo === "MERCADOPAGO") return "MANTENER";
  if (!pago.procesando_desde) return "MANTENER";

  const transcurridoMs = hoy.getTime() - pago.procesando_desde.getTime();
  if (transcurridoMs < diasLimite * MS_POR_DIA) return "MANTENER";

  const periodoAnterior =
    pago.anio < hoy.getFullYear() ||
    (pago.anio === hoy.getFullYear() && pago.mes < hoy.getMonth() + 1);

  return periodoAnterior ? "VENCIDO" : "PENDIENTE";
}

/** Días completos que un pago lleva en verificación (para el badge de la bandeja). */
export function diasEnProcesando(desde: Date, hoy: Date): number {
  return Math.max(0, Math.floor((hoy.getTime() - desde.getTime()) / MS_POR_DIA));
}
