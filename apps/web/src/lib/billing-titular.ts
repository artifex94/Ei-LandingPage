import { prisma } from "@/lib/prisma/client";
import { getParam } from "@/lib/parametros";
import { DIAS_GRACIA, DIAS_SUSPENSION } from "@/lib/constants/billing";
import {
  calcularEstadoFinanciero,
  peorEstadoFinanciero,
  type EstadoFinanciero,
} from "@/lib/billing-state";

/**
 * Estado financiero de un TITULAR (el peor de todas sus cuentas vivas).
 *
 * El layout del portal ya calculaba esto para decidir si mostrar el modal de
 * pago requerido, pero lo hacía inline: la tienda necesita la misma respuesta en
 * tres lugares distintos (la vitrina, el checkout y la Server Action que crea el
 * pedido) y no podían tener tres criterios diferentes. Un cliente al que la
 * pantalla le deja comprar y la acción le rechaza el pedido es peor que un
 * bloqueo claro.
 *
 * Los umbrales salen de `ParametroNegocio` con los mismos fallbacks que el
 * layout, así el bloqueo de la tienda y el del portal se mueven juntos cuando
 * alguien cambia la configuración.
 */
export async function estadoFinancieroTitular(perfilId: string): Promise<EstadoFinanciero> {
  const [cuentas, diasGracia, diasSuspension] = await Promise.all([
    prisma.cuenta.findMany({
      where: { perfil_id: perfilId, estado: { not: "BAJA_DEFINITIVA" } },
      select: {
        estado: true,
        override_activo: true,
        override_expira: true,
        pagos: {
          where: { estado: { in: ["PENDIENTE", "VENCIDO", "PROCESANDO"] } },
          select: { estado: true, mes: true, anio: true },
        },
      },
    }),
    getParam("DIAS_GRACIA", DIAS_GRACIA),
    getParam("DIAS_SUSPENSION", DIAS_SUSPENSION),
  ]);

  // Un titular sin cuentas (todavía no es cliente de monitoreo) NO está
  // suspendido: puede comprar en la tienda como cualquiera.
  if (cuentas.length === 0) return { tipo: "ACTIVE" };

  return peorEstadoFinanciero(
    cuentas.map((c) =>
      calcularEstadoFinanciero(c.estado, c.pagos, c.override_activo, c.override_expira, {
        diasGracia,
        diasSuspension,
      }),
    ),
  );
}

/**
 * Mensaje único del bloqueo de checkout. Vive acá para que la vitrina, el modal
 * de compra y la Server Action digan exactamente lo mismo.
 *
 * La decisión de negocio: sólo bloquea SUSPENDED. Con deuda leve el cliente
 * compra igual — cortarle la venta a alguien que debe una cuota es perder dos
 * cobros, no asegurar uno.
 */
export const MENSAJE_CHECKOUT_BLOQUEADO =
  "Tu servicio está suspendido por falta de pago, así que no podemos tomarte pedidos nuevos. Regularizá tu deuda desde Mis pagos y la tienda se habilita sola.";
