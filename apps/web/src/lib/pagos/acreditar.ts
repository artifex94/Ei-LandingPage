import "server-only";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit, registrarAuditTx } from "@/lib/audit";
import type { MetodoPago } from "@/generated/prisma/client";
import { refExternaAcreditada, type RefExterna } from "@/lib/pagos/referencia-externa";
import { cerrarCandidatosSuspensionPorPago } from "@/lib/pagos/cerrar-candidatos";
import { RUTAS_REVALIDAR_COBROS, RUTAS_REVALIDAR_TIENDA } from "@/lib/pagos/rutas-revalidacion";
import {
  acreditarPedido,
  MINUTOS_ESPERA_REVISION,
  type ResultadoAcreditacionPedido,
} from "@/lib/pedidos/acreditar-pedido";
import { calcularVencimientoReserva } from "@/lib/pedidos/reserva";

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

// El inventario de rutas a refrescar vive en `rutas-revalidacion.ts`: lo
// comparten este flujo (webhooks) y las Server Actions de tesorería.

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
  /** true si entró plata que no se pudo aplicar: hay una fila en AuditLog para revisar. */
  requiereRevision?: boolean;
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
    // Compra en la tienda. TODO el trabajo (claim idempotente, verificación de
    // monto, descuento del depósito, orden de instalación, auditoría) vive en
    // `acreditarPedido`, la MISMA función que usa el registro manual del
    // operador: por eso un pedido cobrado por dos vías descuenta stock una vez.
    let resultado: ResultadoAcreditacionPedido;
    try {
      resultado = await prisma.$transaction((tx) =>
        acreditarPedido(tx, ref.pedidoId, {
          metodo: datos.metodo,
          refPasarela: datos.refPasarela,
          montoInformado: datos.montoInformado,
          actor: { id: "system", nombre: NOMBRE_ORIGEN[datos.origen] },
        }),
      );
    } catch (error) {
      // El webhook DEBE responder 200 (si no, la pasarela reintenta en loop),
      // así que la plata ya está cobrada y el pedido sigue sin acreditar. Las
      // dos escrituras de abajo son lo único que impide que eso se pierda:
      //
      //  1. La fila de AuditLog es el rastro DURABLE. Antes el único registro
      //     era este console.error en el servidor: nadie se enteraba nunca.
      //  2. La reserva se estira hasta la ventana de revisión. Si no, el
      //     barrido cancelaba el pedido a la hora y devolvía a la vitrina
      //     mercadería de una compra ya pagada.
      console.error(`${tag} no se pudo acreditar el pedido`, {
        pedidoId: ref.pedidoId,
        refPasarela: datos.refPasarela ?? null,
        error,
      });

      await registrarAudit({
        admin_id: "system",
        admin_nombre: NOMBRE_ORIGEN[datos.origen],
        accion: "PEDIDO_ACREDITACION_FALLIDA",
        entidad: "pedido",
        entidad_id: ref.pedidoId,
        state_transition: { prior_state: "PENDIENTE_PAGO", new_state: "PENDIENTE_PAGO" },
        detalle: {
          refPasarela: datos.refPasarela ?? null,
          montoInformado: datos.montoInformado ?? null,
          origen: datos.origen,
          error: error instanceof Error ? error.message : String(error),
        },
      });

      // Best-effort: si esto también falla, el AuditLog ya dejó el rastro.
      try {
        await prisma.pedido.updateMany({
          where: { id: ref.pedidoId, estado: "PENDIENTE_PAGO" },
          data: {
            reserva_expira: calcularVencimientoReserva(new Date(), MINUTOS_ESPERA_REVISION),
          },
        });
      } catch (err) {
        console.error(`${tag} tampoco se pudo estirar la reserva del pedido`, {
          pedidoId: ref.pedidoId,
          error: err,
        });
      }

      return { pagosAcreditados: 0, motivo: "pedido_error", requiereRevision: true };
    }

    for (const ruta of RUTAS_REVALIDAR_TIENDA) revalidatePath(ruta);
    revalidatePath(`/portal/tienda/pedidos/${ref.pedidoId}`);

    if (!resultado.acreditado) {
      const traza = {
        pedidoId: ref.pedidoId,
        motivo: resultado.motivo ?? null,
        discrepancia: resultado.discrepancia ?? false,
      };
      // `requiereRevision` = entró plata que no se aplicó (pedido cancelado,
      // monto discrepante). Eso es un error operativo, no el reintento normal
      // del webhook sobre un pedido ya pagado.
      if (resultado.requiereRevision) {
        console.error(`${tag} pedido con cobro sin aplicar — revisar`, traza);
      } else {
        console.log(`${tag} pedido no acreditado`, traza);
      }
    }

    return {
      pagosAcreditados: resultado.acreditado ? 1 : 0,
      discrepancia: resultado.discrepancia,
      requiereRevision: resultado.requiereRevision,
      motivo: resultado.motivo,
    };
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
