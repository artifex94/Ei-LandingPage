import "server-only";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAuditTx } from "@/lib/audit";
import type { MetodoPago } from "@/generated/prisma/client";
import { refExternaAcreditada, type RefExterna } from "@/lib/pagos/referencia-externa";
import { cerrarCandidatosSuspensionPorPago } from "@/lib/pagos/cerrar-candidatos";
import { RUTAS_REVALIDAR_COBROS } from "@/lib/pagos/rutas-revalidacion";

/**
 * Acreditación de pagos por webhook — fuente ÚNICA.
 *
 * Antes cada webhook (Mercado Pago, Talo) acreditaba por su cuenta con un
 * updateMany propio; eso dejó dos bugs gemelos: el pago bulk de MP escribía
 * el MISMO `ref_externa` en N filas (unique → P2002 → 500 → MP reintentaba en
 * loop y el pago nunca se acreditaba) y ninguno auditaba ni cerraba la cola
 * de suspensión. Ahora los webhooks son adaptadores finos (firma + parseo del
 * payload) y TODA la acreditación pasa por acá.
 */

/** Tolerancia en pesos al comparar el monto informado por la pasarela con el esperado. */
const TOLERANCIA_MONTO_PESOS = 1;

// El inventario de rutas vive en `rutas-revalidacion.ts` — lo comparten los
// webhooks y las Server Actions de tesorería. Se re-exporta para no romper a
// los importadores existentes.
export { RUTAS_REVALIDAR_COBROS };

export interface DatosAcreditacion {
  metodo: MetodoPago;
  /**
   * Id del pago en la pasarela (payment id de MP / id del cobro en Talo). Si
   * la pasarela no lo informa (Talo: el payload documentado no trae `data.id`),
   * se omite y `ref_externa` se CONSERVA — ahí vive el id interno de Talo
   * guardado por crearIntencionTalo, la única traza para reclamos/soporte.
   */
  refPasarela?: string;
  /** Monto que la pasarela dice haber cobrado; si viene, se verifica contra los pagos (H7). */
  montoInformado?: number;
  origen: "MP" | "TALO";
}

export interface ResultadoAcreditacion {
  pagosAcreditados: number;
  /** true si el monto informado no cuadró y los pagos quedaron PROCESANDO para revisión humana. */
  discrepancia?: boolean;
  motivo?: string;
}

const TAG_ORIGEN: Record<DatosAcreditacion["origen"], string> = {
  MP: "[conciliacion][mercadopago]",
  TALO: "[conciliacion][talo]",
};

const NOMBRE_ORIGEN: Record<DatosAcreditacion["origen"], string> = {
  MP: "Webhook Mercado Pago",
  TALO: "Webhook Talo",
};

// Mensaje histórico por origen — se preserva el texto exacto para no romper
// búsquedas en logs (el de MP existe desde la primera versión del webhook).
const MSG_SIN_PAGO_LOCAL: Record<DatosAcreditacion["origen"], string> = {
  MP: "pago approved sin pago local con ese id",
  TALO: "payment.completed sin pago local con ese id",
};

export async function acreditarReferencia(
  ref: RefExterna,
  datos: DatosAcreditacion,
): Promise<ResultadoAcreditacion> {
  const tag = TAG_ORIGEN[datos.origen];

  if (ref.tipo === "DESCONOCIDA") {
    console.error(`${tag} referencia externa desconocida — no se acredita nada`, {
      raw: ref.raw,
      refPasarela: datos.refPasarela ?? null,
      montoInformado: datos.montoInformado ?? null,
    });
    return { pagosAcreditados: 0, motivo: "referencia_desconocida" };
  }

  if (ref.tipo === "PEDIDO") {
    // La tienda todavía no existe: el branch se activa en un PR posterior.
    console.log(`${tag} referencia de pedido recibida — acreditación de pedidos pendiente de la tienda`, {
      pedidoId: ref.pedidoId,
      refPasarela: datos.refPasarela ?? null,
    });
    return { pagosAcreditados: 0, motivo: "pedido" };
  }

  // Los ya PAGADO se ignoran (idempotencia entre reintentos del webhook).
  // `ref_externa` se lee para dejar en la auditoría la ref previa (la que se
  // pisa al acreditar, o la que se conserva si la pasarela no informa la suya).
  const pagos = await prisma.pago.findMany({
    where: { id: { in: ref.pagoIds }, estado: { not: "PAGADO" } },
    select: { id: true, cuenta_id: true, estado: true, importe: true, ref_externa: true },
  });

  if (pagos.length === 0) {
    // Todo ya pagado (reintento) o ids inexistentes. Solo es un problema real
    // si NINGÚN id existe — ahí sí se loguea para investigar.
    const existentes = await prisma.pago.count({ where: { id: { in: ref.pagoIds } } });
    if (existentes === 0) {
      console.error(`${tag} ${MSG_SIN_PAGO_LOCAL[datos.origen]}`, {
        refPasarela: datos.refPasarela ?? null,
        pagoIds: ref.pagoIds,
        monto: datos.montoInformado ?? null,
      });
    }
    return { pagosAcreditados: 0 };
  }

  const estadosPrevios = [...new Set(pagos.map((p) => p.estado))].join(",");
  const entidadId = pagos.length === 1 ? pagos[0].id : "batch";

  // ── Verificación de monto (H7) ─────────────────────────────────────────────
  // Si la pasarela informa cuánto cobró, tiene que cuadrar con lo que vamos a
  // acreditar. Si difiere, NO se acredita ni se tira error (el webhook debe
  // responder 200): los pagos quedan PROCESANDO en la bandeja "transferencias
  // a verificar" y un humano resuelve.
  if (datos.montoInformado !== undefined) {
    const montoEsperado = pagos.reduce((suma, p) => suma + Number(p.importe), 0);
    if (Math.abs(datos.montoInformado - montoEsperado) > TOLERANCIA_MONTO_PESOS) {
      const motivo =
        `El monto informado por la pasarela ($${datos.montoInformado}) difiere del esperado ($${montoEsperado}).`;

      await prisma.$transaction(async (tx) => {
        await tx.pago.updateMany({
          where: { id: { in: pagos.map((p) => p.id) }, estado: { not: "PAGADO" } },
          data: { estado: "PROCESANDO", metodo: datos.metodo, procesando_desde: new Date() },
        });
        await registrarAuditTx(tx, {
          admin_id: "system",
          admin_nombre: NOMBRE_ORIGEN[datos.origen],
          accion: "PAGO_MONTO_DISCREPANTE",
          entidad: "pago",
          entidad_id: entidadId,
          state_transition: { prior_state: estadosPrevios, new_state: "PROCESANDO" },
          detalle: {
            pagoIds: pagos.map((p) => p.id),
            montoInformado: datos.montoInformado,
            montoEsperado,
            refPasarela: datos.refPasarela ?? null,
            origen: datos.origen,
          },
        });
      });

      for (const ruta of RUTAS_REVALIDAR_COBROS) revalidatePath(ruta);
      return { pagosAcreditados: 0, discrepancia: true, motivo };
    }
  }

  // ── Cierre de candidatos de suspensión (H4) — sondeo previo ───────────────
  // Si `candidatos_suspension` no existe en la DB (drift conocido — mismo
  // best-effort que el paso 4 del cierre mensual), el paso se omite SIN
  // abortar la acreditación. El sondeo va FUERA de la transacción porque un
  // error dentro de una tx de Postgres la aborta entera.
  const cuentaIds = [...new Set(pagos.map((p) => p.cuenta_id))];
  let tablaCandidatosDisponible = true;
  try {
    await prisma.candidatoSuspension.findFirst({
      where: { cuenta_id: { in: cuentaIds }, resuelto_en: null },
      select: { id: true },
    });
  } catch (err) {
    tablaCandidatosDisponible = false;
    console.warn(`${tag} cola de suspensión no disponible, se acredita sin cerrar candidatos:`, err);
  }

  // Bulk-ness según la REFERENCIA original (no según cuántos quedaban impagos):
  // así el sufijo es estable aunque parte del lote ya se hubiera acreditado
  // por otra vía entre el checkout y el webhook.
  const esBulk = ref.pagoIds.length > 1;
  const acreditadoEn = new Date();
  let pagosAcreditados = 0;

  await prisma.$transaction(async (tx) => {
    for (const pago of pagos) {
      // updateMany con guard de estado: idempotente ante carreras (otro
      // webhook o un registro manual pudo acreditarlo entremedio).
      const { count } = await tx.pago.updateMany({
        where: { id: pago.id, estado: { not: "PAGADO" } },
        data: {
          estado: "PAGADO",
          metodo: datos.metodo,
          // Sin refPasarela se conserva la ref_externa existente (id interno
          // de Talo de la intención) en vez de pisarla — ver DatosAcreditacion.
          ...(datos.refPasarela !== undefined
            ? { ref_externa: refExternaAcreditada(datos.refPasarela, pago.id, esBulk) }
            : {}),
          acreditado_en: acreditadoEn,
          procesando_desde: null,
        },
      });
      pagosAcreditados += count;
    }

    await registrarAuditTx(tx, {
      admin_id: "system",
      admin_nombre: NOMBRE_ORIGEN[datos.origen],
      accion: "PAGO_ACREDITADO_WEBHOOK",
      entidad: "pago",
      entidad_id: entidadId,
      state_transition: { prior_state: estadosPrevios, new_state: "PAGADO" },
      detalle: {
        pagos: pagos.map((p) => ({
          id: p.id,
          cuenta_id: p.cuenta_id,
          importe: Number(p.importe),
          // Traza: la ref que había antes de acreditar (se pisa con la de la
          // pasarela, o se conserva si la pasarela no informó la suya).
          ref_externa_previa: p.ref_externa,
        })),
        refPasarela: datos.refPasarela ?? null,
        montoInformado: datos.montoInformado ?? null,
        origen: datos.origen,
      },
    });

    if (tablaCandidatosDisponible) {
      await cerrarCandidatosSuspensionPorPago(tx, cuentaIds, {
        admin_id: "system",
        admin_nombre: NOMBRE_ORIGEN[datos.origen],
      });
    }
  });

  for (const ruta of RUTAS_REVALIDAR_COBROS) revalidatePath(ruta);
  return { pagosAcreditados };
}
