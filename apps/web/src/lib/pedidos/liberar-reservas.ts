import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { registrarAudit } from "@/lib/audit";
import { expandirRenglonesDePedido } from "@/lib/tienda/kits";

/**
 * Liberación de reservas VENCIDAS — el barrido que evita que un checkout
 * abandonado congele mercadería para siempre.
 *
 * Vive en `lib/pedidos/` y no en `lib/actions/pedidos.ts` a propósito: lo llama
 * el barrido diario (src/lib/cron/barrido-diario.ts), que además de correr por
 * /api/cron corre bajo `tsx` desde la línea de comandos. Un archivo
 * `"use server"` arrastra los guards de sesión y `server-only`, que bajo Node no
 * existe: importarlo desde el cron lo rompería antes de ejecutar nada (ya pasó
 * dos veces en este proyecto). La Server Action equivalente es un envoltorio
 * fino con el guard, en `lib/actions/pedidos.ts`.
 *
 * Recibe el cliente Prisma por parámetro, igual que `ejecutarBarridoDiario`.
 */

export interface ResumenLiberacion {
  /** Pedidos que pasaron a CANCELADO por vencimiento de la reserva. */
  liberados: number;
  /** Unidades que volvieron al disponible. */
  unidades: number;
  /**
   * Renglones cuyo contador de reservado no alcanzaba para descontar. No aborta
   * el barrido (ver más abajo), pero es la señal de que algo escribió
   * `stock_reservado` por fuera de las acciones.
   */
  inconsistencias: number;
}

const MOTIVO = "La reserva de stock venció sin recibir el pago.";

/**
 * A qué reservas vencidas apuntar. Sin filtro barre TODAS (es lo que hace el
 * cron); con filtro se usa como barrido OPORTUNISTA desde la tienda, porque el
 * TTL de la reserva es de una hora y el único cron corre una vez por día: entre
 * medio, un checkout abandonado dejaba la mercadería congelada —invisible en la
 * vitrina y sin poder rearmarla— hasta 24 horas.
 *
 * Los criterios se combinan con OR: "liberá lo vencido que toque cualquiera de
 * estas cosas".
 */
export interface AlcanceLiberacion {
  /** Un pedido puntual (el cliente volvió a su ficha con la reserva vencida). */
  pedidoId?: string;
  /** Todo lo vencido de un titular (antes de dejarlo crear otro pedido). */
  perfilId?: string;
  /** Lo vencido que retenga alguno de estos productos (antes de reservarlos). */
  productoIds?: string[];
}

export async function liberarReservasVencidas(
  prisma: PrismaClient,
  ahora: Date = new Date(),
  alcance: AlcanceLiberacion = {},
): Promise<ResumenLiberacion> {
  const criterios: Prisma.PedidoWhereInput[] = [];
  if (alcance.pedidoId) criterios.push({ id: alcance.pedidoId });
  if (alcance.perfilId) criterios.push({ perfil_id: alcance.perfilId });
  if (alcance.productoIds?.length) {
    criterios.push({ items: { some: { producto_id: { in: alcance.productoIds } } } });
  }

  const vencidos = await prisma.pedido.findMany({
    where: {
      estado: "PENDIENTE_PAGO",
      reserva_expira: { not: null, lt: ahora },
      ...(criterios.length > 0 ? { OR: criterios } : {}),
    },
    select: {
      id: true,
      numero: true,
      perfil_id: true,
      items: { select: { producto_id: true, cantidad: true } },
    },
    // Índice [estado, reserva_expira]: el más viejo primero, así un lote grande
    // libera antes lo que más tiempo lleva congelado.
    orderBy: { reserva_expira: "asc" },
    take: 500,
  });

  const resumen: ResumenLiberacion = { liberados: 0, unidades: 0, inconsistencias: 0 };
  const detalle: { pedido_id: string; numero: number; unidades: number }[] = [];

  for (const pedido of vencidos) {
    // Una transacción por pedido: un pedido que falle no puede arrastrarse al
    // resto del lote, y el claim de estado hace que la operación sea idempotente
    // aunque el barrido corra dos veces en paralelo.
    const resultado = await prisma.$transaction(async (tx) => {
      const claim = await tx.pedido.updateMany({
        where: { id: pedido.id, estado: "PENDIENTE_PAGO", reserva_expira: { lt: ahora } },
        data: {
          estado: "CANCELADO",
          reserva_expira: null,
          motivo_cancelacion: MOTIVO,
        },
      });
      // Otro proceso ganó la carrera: o lo acreditaron, o ya lo liberó otra
      // corrida. En cualquier caso, la reserva no es nuestra para devolver.
      if (claim.count === 0) return { cancelado: false, unidades: 0, inconsistencias: 0 };

      let devueltas = 0;
      let inconsistencias = 0;

      // Kits explotados en sus componentes: lo que este pedido tiene apartado
      // son las partes (ver src/lib/tienda/kits.ts). Liberar por el kit no
      // bajaría ningún contador y la mercadería quedaría congelada aunque el
      // pedido figure cancelado.
      for (const item of await expandirRenglonesDePedido(tx, pedido.items)) {
        // Claim atómico sobre el contador: `stock_reservado >= cantidad` impide
        // dejarlo en negativo. Las RESERVAS no son movimientos del depósito, así
        // que esto NO escribe kardex — `stock` no cambia, sólo vuelve a estar
        // disponible lo que estaba apartado.
        const filas = await tx.$executeRaw`
          UPDATE productos
             SET stock_reservado = stock_reservado - ${item.cantidad},
                 updated_at = now()
           WHERE id = ${item.producto_id}
             AND stock_reservado >= ${item.cantidad}
        `;

        if (filas === 0) {
          // El contador ya no alcanza. NO se aborta: el pedido está vencido y
          // dejarlo colgado haría que el barrido lo reintente para siempre. Se
          // cuenta la inconsistencia para que quede a la vista en el resumen.
          inconsistencias += 1;
          continue;
        }
        devueltas += item.cantidad;
      }

      return { cancelado: true, unidades: devueltas, inconsistencias };
    });

    resumen.inconsistencias += resultado.inconsistencias;
    if (!resultado.cancelado) continue;

    resumen.liberados += 1;
    resumen.unidades += resultado.unidades;
    detalle.push({ pedido_id: pedido.id, numero: pedido.numero, unidades: resultado.unidades });
  }

  // AuditLog AGREGADO: una fila por corrida y no una por pedido. El barrido es
  // automático y de alto volumen potencial; el detalle de qué pedidos cayeron va
  // en el payload, que es lo que se necesita para reconstruir el día.
  if (resumen.liberados > 0 || resumen.inconsistencias > 0) {
    await registrarAudit({
      admin_id: "system",
      admin_nombre: "Cron automático",
      accion: "PEDIDO_RESERVA_VENCIDA",
      entidad: "pedido",
      entidad_id: detalle.length === 1 ? detalle[0].pedido_id : "batch",
      state_transition: { prior_state: "PENDIENTE_PAGO", new_state: "CANCELADO" },
      detalle: {
        liberados: resumen.liberados,
        unidades: resumen.unidades,
        inconsistencias: resumen.inconsistencias,
        pedidos: detalle,
      },
    });
  }

  return resumen;
}
