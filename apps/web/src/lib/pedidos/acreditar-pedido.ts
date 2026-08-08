import type { MetodoPago } from "@/generated/prisma/client";
import { registrarAuditTx } from "@/lib/audit";
import { moverStockEnTx, type TxStock } from "@/lib/stock-tx";
import { expandirRenglonesDePedido } from "@/lib/tienda/kits";
import { calcularVencimientoReserva } from "@/lib/pedidos/reserva";

/**
 * Acreditación de un PEDIDO de la tienda — fuente ÚNICA.
 *
 * La llaman dos caminos que no se conocen entre sí: el webhook de la pasarela
 * (`acreditarReferencia`, branch PEDIDO) y el registro manual del operador
 * ("cobré en efectivo"). Que los dos pasen por acá es lo que garantiza que un
 * pedido cobrado por dos vías —el cliente pagó por Mercado Pago justo cuando el
 * operador registraba la transferencia— descuente el stock UNA sola vez.
 *
 * Recibe el `tx` en vez de abrirlo: acreditar es un solo hecho compuesto por
 * cuatro escrituras (marcar el pedido, descontar el depósito, crear la orden de
 * instalación, auditar) y ninguna tiene sentido sin las otras. Si el descuento
 * de stock quedara escrito y la marca del pedido no, la mercadería habría salido
 * del depósito para un pedido que sigue esperando pago.
 *
 * Los pagos de pedido NO crean filas en `Pago`: viven en el propio `Pedido`
 * (estado / metodo / ref_externa / pagado_en). Es deliberado — un `Pago` es una
 * cuota del abono mensual y entra en la mora, el aging y el DPD del cliente; una
 * venta de mostrador no debe ensuciar ninguno de esos tres números.
 */

/** Tolerancia en pesos al comparar el monto informado por la pasarela con el esperado. */
const TOLERANCIA_MONTO_PESOS = 1;

/**
 * Cuánto se extiende la reserva cuando la acreditación NO se puede completar
 * pero la plata YA entró (monto discrepante, fallo de infraestructura). El
 * pedido queda esperando pago (no hay estado "en revisión" para pedidos) y sin
 * esto el barrido lo cancelaría en minutos, liberando mercadería de una compra
 * ya cobrada. Tres días le da margen a una persona para resolverlo.
 */
export const MINUTOS_ESPERA_REVISION = 3 * 24 * 60;

export interface DatosAcreditacionPedido {
  metodo: MetodoPago;
  /** Id del pago en la pasarela. Si no viene, `ref_externa` se conserva. */
  refPasarela?: string;
  /** Monto que la pasarela dice haber cobrado; si viene, se verifica contra el total. */
  montoInformado?: number;
  /**
   * Cuándo entró la plata. Por defecto ahora, que es lo correcto para un webhook
   * o un cobro en mostrador; la conciliación bancaria pasa la fecha del
   * movimiento del extracto, que puede ser de días atrás — y es la que tiene que
   * quedar en `pagado_en` para que la liquidez del mes no cuente el ingreso en
   * el mes equivocado.
   */
  fechaPago?: Date;
  /** Quién acredita: el webhook ("system") o el operador que registró el cobro. */
  actor: { id: string; nombre: string };
}

export interface ResultadoAcreditacionPedido {
  acreditado: boolean;
  /** true si el monto informado no cuadró: NO se acredita y queda para revisión humana. */
  discrepancia?: boolean;
  /**
   * true cuando entró plata que NO se pudo aplicar al pedido. Es lo que
   * distingue el reintento inocuo del webhook de un cobro que hay que resolver
   * a mano: siempre viene acompañado de una fila en AuditLog.
   */
  requiereRevision?: boolean;
  motivo?: string;
  numero?: number;
  /** OT de instalación creada, si algún producto la requería. */
  otId?: string | null;
}

/** Se lanza para abortar la transacción cuando el stock no se puede mover. */
export class ErrorAcreditacionPedido extends Error {}

function descripcionOT(
  numero: number,
  items: { cantidad: number; descripcion: string }[],
  direccion: string | null,
): string {
  const detalle = items.map((i) => `${i.cantidad} × ${i.descripcion}`).join(", ");
  const base = `Instalación de la compra #${numero} en la tienda: ${detalle}.`;
  const conDomicilio = direccion ? `${base} Domicilio indicado: ${direccion}` : base;
  return conDomicilio.slice(0, 1000);
}

export async function acreditarPedido(
  tx: TxStock,
  pedidoId: string,
  datos: DatosAcreditacionPedido,
): Promise<ResultadoAcreditacionPedido> {
  const pedido = await tx.pedido.findUnique({
    where: { id: pedidoId },
    select: {
      id: true,
      numero: true,
      perfil_id: true,
      cuenta_id: true,
      estado: true,
      total: true,
      direccion_entrega: true,
      ot_id: true,
      items: {
        select: {
          producto_id: true,
          cantidad: true,
          descripcion: true,
          producto: { select: { requiere_instalacion: true } },
        },
      },
    },
  });

  if (!pedido) return { acreditado: false, motivo: "pedido_inexistente" };

  const total = Number(pedido.total);

  // Idempotencia barata: si ya no está esperando pago, no hay nada que hacer.
  // El claim de más abajo es el que realmente cierra la carrera; esto sólo evita
  // trabajo (y un audit de discrepancia) en el reintento típico del webhook.
  if (pedido.estado !== "PENDIENTE_PAGO") {
    // CANCELADO no es "ya acreditado": es plata que entró por un pedido cuya
    // mercadería ya volvió a la vitrina (o se le vendió a otro). Pasa de verdad
    // — el link de checkout de Mercado Pago no caduca, así que el cliente puede
    // pagarlo al día siguiente de que el barrido cancelara la reserva. Sin esta
    // fila el único rastro sería un console.log en el servidor.
    if (pedido.estado === "CANCELADO") {
      await registrarAuditTx(tx, {
        admin_id: datos.actor.id,
        admin_nombre: datos.actor.nombre,
        accion: "PEDIDO_PAGO_HUERFANO",
        entidad: "pedido",
        entidad_id: pedido.id,
        state_transition: { prior_state: "CANCELADO", new_state: "CANCELADO" },
        detalle: {
          numero: pedido.numero,
          total,
          metodo: datos.metodo,
          refPasarela: datos.refPasarela ?? null,
          montoInformado: datos.montoInformado ?? null,
        },
      });
      return {
        acreditado: false,
        motivo: "pedido_cancelado",
        requiereRevision: true,
        numero: pedido.numero,
      };
    }
    return { acreditado: false, motivo: "ya_acreditado", numero: pedido.numero };
  }

  // ── Verificación de monto ──────────────────────────────────────────────────
  // Misma política que las cuotas (`acreditar.ts`): si la pasarela informa
  // cuánto cobró y no cuadra, NO se acredita y NO se tira error (el webhook debe
  // responder 200). Queda rastro en auditoría y el pedido espera a un humano.
  if (datos.montoInformado !== undefined) {
    if (Math.abs(datos.montoInformado - total) > TOLERANCIA_MONTO_PESOS) {
      const motivo = `El monto informado por la pasarela ($${datos.montoInformado}) difiere del total del pedido ($${total}).`;

      // La reserva se estira: la plata entró y la mercadería no puede volver a
      // la vitrina mientras alguien revisa.
      await tx.pedido.updateMany({
        where: { id: pedido.id, estado: "PENDIENTE_PAGO" },
        data: {
          metodo: datos.metodo,
          reserva_expira: calcularVencimientoReserva(new Date(), MINUTOS_ESPERA_REVISION),
        },
      });

      await registrarAuditTx(tx, {
        admin_id: datos.actor.id,
        admin_nombre: datos.actor.nombre,
        accion: "PEDIDO_MONTO_DISCREPANTE",
        entidad: "pedido",
        entidad_id: pedido.id,
        state_transition: { prior_state: "PENDIENTE_PAGO", new_state: "PENDIENTE_PAGO" },
        detalle: {
          numero: pedido.numero,
          montoInformado: datos.montoInformado,
          totalEsperado: total,
          refPasarela: datos.refPasarela ?? null,
        },
      });

      return {
        acreditado: false,
        discrepancia: true,
        requiereRevision: true,
        motivo,
        numero: pedido.numero,
      };
    }
  }

  // ── 1. Claim idempotente del estado ────────────────────────────────────────
  // `where: { estado: "PENDIENTE_PAGO" }` es la única barrera real contra la
  // doble acreditación: si dos webhooks (o un webhook y el registro manual)
  // llegan a la vez, sólo uno matchea una fila y el otro sale sin error.
  const acreditadoEn = datos.fechaPago ?? new Date();
  const claim = await tx.pedido.updateMany({
    where: { id: pedido.id, estado: "PENDIENTE_PAGO" },
    data: {
      estado: "PAGADO",
      metodo: datos.metodo,
      // Sin refPasarela se conserva la ref existente (el id interno de Talo o el
      // código EI- de la transferencia): es la única traza para reclamos.
      ...(datos.refPasarela !== undefined ? { ref_externa: datos.refPasarela } : {}),
      pagado_en: acreditadoEn,
      // El pedido ya no reserva nada: la mercadería sale del depósito.
      reserva_expira: null,
    },
  });

  if (claim.count === 0) {
    return { acreditado: false, motivo: "ya_acreditado", numero: pedido.numero };
  }

  // ── 2. La reserva se convierte en salida física ────────────────────────────
  // Los KITS se explotan en sus componentes, igual que al reservar: lo que está
  // apartado son las partes, así que es de las partes que sale la mercadería.
  // Expandir con la misma función que la reserva es lo que garantiza que se
  // consuma EXACTAMENTE lo que se apartó — un kit descontado como si tuviera
  // stock propio dejaría los componentes reservados para siempre.
  //
  // Viene ordenado por producto: mismo criterio anti-deadlock que la creación
  // del pedido (dos acreditaciones concurrentes que comparten productos toman
  // los locks de fila en el mismo orden).
  const itemsOrdenados = await expandirRenglonesDePedido(tx, pedido.items);

  for (const item of itemsOrdenados) {
    const movimiento = await moverStockEnTx(tx, {
      actor: datos.actor,
      productoId: item.producto_id,
      modo: "VENTA",
      cantidad: item.cantidad,
      tipo: "VENTA",
      motivo: `Venta del pedido #${pedido.numero}`,
      pedidoId: pedido.id,
      accionAudit: "STOCK_VENTA",
    });

    // Un error acá significa que la reserva ya no está (la liberó el barrido o
    // una cancelación): abortar es la única salida honesta. Marcar el pedido
    // como pagado sin descontar el depósito dejaría mercadería prometida dos
    // veces, y no marcarlo dejaría un cobro sin pedido.
    if (!movimiento.ok) {
      throw new ErrorAcreditacionPedido(
        `No se pudo descontar el stock del pedido #${pedido.numero}: ${movimiento.error}`,
      );
    }
  }

  // ── 3. Orden de instalación, si algún producto la requiere ─────────────────
  let otId: string | null = null;
  const necesitaInstalacion = pedido.items.some((i) => i.producto.requiere_instalacion);

  if (necesitaInstalacion && !pedido.ot_id) {
    const nuevaOT = await tx.ordenTrabajo.create({
      data: {
        tipo: "INSTALACION",
        descripcion: descripcionOT(
          pedido.numero,
          pedido.items.filter((i) => i.producto.requiere_instalacion),
          pedido.direccion_entrega,
        ),
        prioridad: "MEDIA",
        cuenta_id: pedido.cuenta_id,
        // Sin cuenta la OT igual tiene dueño: el titular que compró. Es lo que
        // permite avisarle y lo que la hace visible en su portal.
        perfil_id: pedido.cuenta_id ? null : pedido.perfil_id,
      },
      select: { id: true },
    });

    // Reclamo atómico — calcado de `crearOTDesdeSolicitud`: bajo Read Committed
    // dos acreditaciones podrían crear dos OT para el mismo pedido. El
    // `ot_id: null` (columna @unique) hace que sólo una gane; la que pierde
    // borra la OT que creó y sigue con la que quedó vinculada.
    const claimOT = await tx.pedido.updateMany({
      where: { id: pedido.id, ot_id: null },
      data: { ot_id: nuevaOT.id },
    });

    if (claimOT.count === 0) {
      await tx.ordenTrabajo.delete({ where: { id: nuevaOT.id } });
      const actual = await tx.pedido.findUnique({
        where: { id: pedido.id },
        select: { ot_id: true },
      });
      otId = actual?.ot_id ?? null;
    } else {
      otId = nuevaOT.id;
    }
  } else {
    otId = pedido.ot_id;
  }

  // ── 4. Auditoría ───────────────────────────────────────────────────────────
  await registrarAuditTx(tx, {
    admin_id: datos.actor.id,
    admin_nombre: datos.actor.nombre,
    accion: "PEDIDO_ACREDITADO",
    entidad: "pedido",
    entidad_id: pedido.id,
    state_transition: { prior_state: "PENDIENTE_PAGO", new_state: "PAGADO" },
    detalle: {
      numero: pedido.numero,
      total,
      metodo: datos.metodo,
      refPasarela: datos.refPasarela ?? null,
      montoInformado: datos.montoInformado ?? null,
      items: pedido.items.map((i) => ({
        producto_id: i.producto_id,
        descripcion: i.descripcion,
        cantidad: i.cantidad,
      })),
      ot_id: otId,
    },
  });

  return { acreditado: true, numero: pedido.numero, otId };
}
