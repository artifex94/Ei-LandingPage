import type { PrismaClient } from "@/generated/prisma/client";
import { registrarAuditTx } from "@/lib/audit";
import { getParam } from "@/lib/parametros";
import { DIAS_VENCE_AVISO_TRANSFERENCIA } from "@/lib/constants/billing";
import { decidirReversionProcesando } from "@/lib/pagos/reversion-procesando";
import { liberarReservasVencidas } from "@/lib/pedidos/liberar-reservas";
import { revertirOverridesSuspensionExpirados } from "./revertir-overrides";

/**
 * Barrido diario — tareas de mantenimiento de cobros que no pueden esperar al
 * cierre mensual (H9). Correr una vez por día vía /api/cron/diario.
 *
 * Pasos:
 *   1. Revierte pagos PROCESANDO vencidos (aviso de transferencia o intención
 *      de Talo que nadie confirmó en DIAS_VENCE_AVISO_TRANSFERENCIA días) a
 *      PENDIENTE/VENCIDO según su período — la decisión es pura
 *      (`decidirReversionProcesando`). Las discrepancias de monto de Mercado
 *      Pago (PROCESANDO + metodo MERCADOPAGO, H7) se MANTIENEN: la plata ya
 *      fue capturada por la pasarela y revertirlas reabriría la deuda de un
 *      pago cobrado; se quedan en la bandeja hasta resolución humana.
 *   2. Revierte/limpia overrides de suspensión expirados (lógica compartida
 *      con el paso 0 del cierre mensual — antes solo corría el día 1 y un
 *      override vencido el día 2 quedaba activo un mes entero).
 *   3. Libera las reservas de stock vencidas: cancela los pedidos de la tienda
 *      que nadie pagó dentro del TTL y devuelve las unidades al disponible
 *      (`liberarReservasVencidas`). Sin este paso, un checkout abandonado deja
 *      mercadería congelada para siempre.
 *
 * Recibe el cliente Prisma por parámetro para no acoplarse al entry point
 * (mismo criterio que `ejecutarCierreMensual`).
 */

type Logger = (msg: string) => void;
const noop: Logger = () => {};

export interface ResumenBarridoDiario {
  diasLimiteProcesando: number;
  procesandoRevertidosPendiente: number;
  procesandoRevertidosVencido: number;
  overridesRevertidos: number;
  overridesLimpiados: number;
  /** Pedidos de la tienda cancelados por vencimiento de la reserva de stock. */
  reservasLiberadas: number;
  /** Unidades que volvieron al disponible al liberar esas reservas. */
  unidadesLiberadas: number;
}

export async function ejecutarBarridoDiario(
  prisma: PrismaClient,
  log: Logger = noop,
): Promise<ResumenBarridoDiario> {
  const hoy = new Date();

  // ── 1. Revertir PROCESANDO vencidos ───────────────────────────────────────
  const diasLimite = await getParam(
    "DIAS_VENCE_AVISO_TRANSFERENCIA",
    DIAS_VENCE_AVISO_TRANSFERENCIA,
  );

  // Los PROCESANDO sin procesando_desde (datos pre-migración sin backfill) se
  // mantienen — la función pura decide MANTENER ante null; filtrarlos acá solo
  // ahorra filas y aprovecha el índice [estado, procesando_desde]. El `metodo`
  // viaja a la función pura, que MANTIENE las discrepancias de MP (H7).
  const procesando = await prisma.pago.findMany({
    where: { estado: "PROCESANDO", procesando_desde: { not: null } },
    select: { id: true, mes: true, anio: true, procesando_desde: true, metodo: true },
  });

  const aPendiente: string[] = [];
  const aVencido: string[] = [];
  for (const pago of procesando) {
    const decision = decidirReversionProcesando(pago, hoy, diasLimite);
    if (decision === "PENDIENTE") aPendiente.push(pago.id);
    else if (decision === "VENCIDO") aVencido.push(pago.id);
  }

  let procesandoRevertidosPendiente = 0;
  let procesandoRevertidosVencido = 0;

  const lotes = [
    { estado: "PENDIENTE" as const, ids: aPendiente },
    { estado: "VENCIDO" as const, ids: aVencido },
  ];

  for (const lote of lotes) {
    if (lote.ids.length === 0) continue;

    await prisma.$transaction(async (tx) => {
      // Guard de estado: idempotente ante carreras (un webhook o confirmación
      // manual pudo acreditar el pago entre el findMany y este update).
      const { count } = await tx.pago.updateMany({
        where: { id: { in: lote.ids }, estado: "PROCESANDO" },
        data: { estado: lote.estado, procesando_desde: null },
      });

      await registrarAuditTx(tx, {
        admin_id: "system",
        admin_nombre: "Cron automático",
        accion: "PAGO_PROCESANDO_REVERTIDO",
        entidad: "pago",
        entidad_id: lote.ids.length === 1 ? lote.ids[0] : "batch",
        state_transition: { prior_state: "PROCESANDO", new_state: lote.estado },
        detalle: { pagoIds: lote.ids, diasLimite, revertidos: count },
      });

      if (lote.estado === "PENDIENTE") procesandoRevertidosPendiente = count;
      else procesandoRevertidosVencido = count;
    });
  }
  log(
    `⏳ PROCESANDO vencidos (> ${diasLimite} días): ${procesandoRevertidosPendiente} a PENDIENTE, ${procesandoRevertidosVencido} a VENCIDO`,
  );

  // ── 2. Overrides de suspensión expirados (compartido con cierre mensual) ──
  const { overridesRevertidos, overridesLimpiados } =
    await revertirOverridesSuspensionExpirados(prisma, hoy);
  log(`🔒 Overrides expirados: revertidos ${overridesRevertidos}, limpiados ${overridesLimpiados}`);

  // ── 3. Liberar reservas de stock vencidas ─────────────────────────────────
  // Un checkout abandonado deja mercadería apartada (`stock_reservado`) que no
  // se vende ni se ofrece. Acá se cancelan esos pedidos y las unidades vuelven
  // al disponible. Idempotente y con claim de estado: si el cliente pagó entre
  // medio, el pedido ya no está PENDIENTE_PAGO y el barrido lo saltea.
  const reservas = await liberarReservasVencidas(prisma, hoy);
  log(
    `📦 Reservas de stock vencidas: ${reservas.liberados} pedido(s) cancelado(s), ${reservas.unidades} unidad(es) liberada(s)` +
      (reservas.inconsistencias > 0
        ? ` — ⚠ ${reservas.inconsistencias} renglón(es) con el contador de reservado desfasado`
        : ""),
  );

  return {
    diasLimiteProcesando: diasLimite,
    procesandoRevertidosPendiente,
    procesandoRevertidosVencido,
    overridesRevertidos,
    overridesLimpiados,
    reservasLiberadas: reservas.liberados,
    unidadesLiberadas: reservas.unidades,
  };
}
