import { prisma } from "@/lib/prisma/client";
import { registrarAuditTx } from "@/lib/audit";

// Mismo truco que en src/lib/audit.ts: acepta tanto el cliente global como el
// client de una $transaction.
type TxClient = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export interface ActorCierreCandidatos {
  admin_id: string;
  admin_nombre: string;
}

/**
 * Cierra como PAGO_RECIBIDO los candidatos de suspensión ABIERTOS de las
 * cuentas cuya deuda quedó saldada tras acreditar un pago (H4). Respeta la
 * máquina de estados de la cola (`decidirCandidatoSuspension`): el cierre
 * automático por pago solo aplica cuando NO queda deuda (pagos
 * PENDIENTE/VENCIDO); con deuda restante el candidato sigue abierto para
 * decisión humana desde /cobros.
 *
 * Corre sobre `db` (cliente global o transacción) para que el caller decida
 * la atomicidad. NO captura errores: si `candidatos_suspension` no existe en
 * la DB (drift conocido — SQL manual pendiente), el caller es responsable de
 * tratarlo como best-effort (try/catch) o de sondear la tabla ANTES de entrar
 * a su transacción (un error dentro de una tx de Postgres la aborta entera).
 */
export async function cerrarCandidatosSuspensionPorPago(
  db: TxClient,
  cuentaIds: string[],
  actor: ActorCierreCandidatos,
): Promise<number> {
  if (cuentaIds.length === 0) return 0;

  const abiertos = await db.candidatoSuspension.findMany({
    where: { cuenta_id: { in: cuentaIds }, resuelto_en: null },
    select: { id: true, cuenta_id: true, dpd: true, deuda_total: true },
  });
  if (abiertos.length === 0) return 0;

  // Cuentas que todavía deben algo: su candidato queda abierto (misma regla
  // que el cron mensual — solo se cierra solo cuando la deuda llega a cero).
  const cuentasConDeuda = new Set(
    (
      await db.pago.findMany({
        where: {
          cuenta_id: { in: abiertos.map((c) => c.cuenta_id) },
          estado: { in: ["PENDIENTE", "VENCIDO"] },
        },
        select: { cuenta_id: true },
      })
    ).map((p) => p.cuenta_id),
  );

  let cerrados = 0;
  for (const candidato of abiertos) {
    if (cuentasConDeuda.has(candidato.cuenta_id)) continue;

    // Guard de estado: si otro proceso lo resolvió entremedio, no lo pisa.
    const { count } = await db.candidatoSuspension.updateMany({
      where: { id: candidato.id, resuelto_en: null },
      data: { resuelto_en: new Date(), accion: "PAGO_RECIBIDO" },
    });
    if (count === 0) continue;

    await registrarAuditTx(db, {
      admin_id: actor.admin_id,
      admin_nombre: actor.admin_nombre,
      accion: "CANDIDATO_SUSPENSION_CERRADO_PAGO",
      entidad: "candidato_suspension",
      entidad_id: candidato.id,
      state_transition: { prior_state: "ABIERTO", new_state: "PAGO_RECIBIDO" },
      detalle: {
        cuenta_id: candidato.cuenta_id,
        dpd: candidato.dpd,
        deuda_total: Number(candidato.deuda_total),
      },
    });
    cerrados++;
  }

  return cerrados;
}
