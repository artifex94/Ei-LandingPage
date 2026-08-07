/**
 * Decisión pura de reversión de pagos PROCESANDO vencidos (H2/H9).
 *
 * Un pago queda PROCESANDO cuando el cliente avisa una transferencia, genera
 * una intención de Talo o un webhook detecta discrepancia de monto. Si nadie
 * lo resuelve en `diasLimite` días, el barrido diario lo revierte para que la
 * deuda no quede "congelada" en un estado intermedio para siempre.
 *
 * Sin efectos, sin Prisma: el barrido (`ejecutarBarridoDiario`) lee/escribe la
 * DB y solo delega acá la decisión por pago.
 */

const MS_POR_DIA = 24 * 60 * 60 * 1000;

export interface PagoProcesando {
  mes: number;
  anio: number;
  procesando_desde: Date | null;
}

export type DecisionReversionProcesando = "MANTENER" | "PENDIENTE" | "VENCIDO";

/**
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
