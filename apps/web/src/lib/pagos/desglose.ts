import { prisma } from "@/lib/prisma/client";

/**
 * Coherencia del desglose de un pago (`PagoItem`) con su importe.
 *
 * El invariante "la suma de los subtotales de un pago es igual a su `importe`"
 * está afirmado en el schema, en el SQL manual y en el cierre mensual, pero el
 * importe se puede editar DESPUÉS de creado el desglose (descuento cargado a
 * mano, pago manual que pisa el del cron). Cuando eso pasa, el detalle que la
 * policy RLS `cliente_ver_pago_item` le muestra al cliente contradice lo que
 * se le cobra. Preferimos un pago SIN desglose a un desglose que miente: el
 * cierre mensual sabe reconstruirlo, pero sólo si los números cierran (ver
 * `crearItemsDePagosDelPeriodo`).
 */

/** Medio centavo de tolerancia: los dos lados son montos de 2 decimales. */
const TOLERANCIA_PESOS = 0.005;

/** ¿La suma de los subtotales sigue siendo el importe del pago? */
export function desgloseCoincide(subtotales: number[], importe: number): boolean {
  const suma = subtotales.reduce((acc, s) => acc + s, 0);
  return Math.abs(suma - importe) <= TOLERANCIA_PESOS;
}

/**
 * Borra el desglose de un pago si dejó de cuadrar con su importe. Devuelve la
 * cantidad de ítems eliminados (0 = no había desglose o ya cuadraba).
 *
 * Idempotente: correrla dos veces sobre el mismo pago no hace nada la segunda.
 * Best-effort: mientras el SQL del catálogo no esté aplicado la tabla
 * `pago_items` no existe y el pago igual quedó bien guardado.
 */
export async function limpiarDesgloseDesactualizado(pagoId: string, importe: number): Promise<number> {
  try {
    const items = await prisma.pagoItem.findMany({
      where: { pago_id: pagoId },
      select: { subtotal: true },
    });
    if (items.length === 0) return 0;
    if (desgloseCoincide(items.map((i) => Number(i.subtotal)), importe)) return 0;

    const { count } = await prisma.pagoItem.deleteMany({ where: { pago_id: pagoId } });
    console.warn(
      `[pagos] el importe del pago ${pagoId} dejó de coincidir con su desglose; se borraron ${count} ítems`,
    );
    return count;
  } catch (err) {
    console.warn("[pagos] no se pudo revisar el desglose del pago:", err);
    return 0;
  }
}
