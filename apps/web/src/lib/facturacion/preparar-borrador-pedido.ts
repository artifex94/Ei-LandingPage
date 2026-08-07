import { prisma } from "@/lib/prisma/client";
import { registrarAuditTx } from "@/lib/audit";
import { siteConfig } from "@/config/site";

/**
 * Borrador de factura de una VENTA de la tienda.
 *
 * Es un borrador SEPARADO del mensual, y no un ítem más dentro de él, porque el
 * período de una venta no es un mes de servicio: un sensor comprado el 14 se
 * factura por el 14, no por "agosto". Meterlo en la factura del abono obligaría
 * a estirar el período a todo el mes (mintiendo sobre la fecha de la operación)
 * y a esperar al cierre para emitir algo que ya se cobró.
 *
 * Cómo NO rompe la idempotencia del borrador mensual: `prepararBorradoresFactura`
 * omite un titular cuando ya existe una factura suya con el MISMO
 * `periodo_desde` **y** `periodo_hasta`. El borrador de una venta usa el día del
 * pago para las dos puntas (`desde = hasta`), y un período mensual nunca puede
 * empezar y terminar el mismo día — así una compra hecha un día 1° no le tapa el
 * abono de ese mes.
 *
 * Idempotente: `Pedido.factura_id` se reclama con un `updateMany where
 * factura_id: null` dentro de la misma transacción que crea la factura. Dos
 * clicks concurrentes crean una sola factura; la que pierde la carrera se borra.
 */

export interface ResultadoBorradorPedido {
  ok: boolean;
  facturaId?: string;
  /** true cuando el pedido ya tenía factura y se devolvió la existente. */
  yaExistia?: boolean;
  error?: string;
}

/** Estados en los que la venta ya se cobró y por lo tanto se puede facturar. */
const ESTADOS_FACTURABLES = ["PAGADO", "EN_PREPARACION", "COMPLETADO"];

/** Fecha (sin hora) para las columnas `@db.Date` del período. */
function soloFecha(fecha: Date): Date {
  return new Date(Date.UTC(fecha.getFullYear(), fecha.getMonth(), fecha.getDate()));
}

export async function prepararBorradorDePedido(
  pedidoId: string,
  actor: { id: string; nombre: string },
): Promise<ResultadoBorradorPedido> {
  const pedido = await prisma.pedido.findUnique({
    where: { id: pedidoId },
    select: {
      id: true,
      numero: true,
      estado: true,
      total: true,
      cuenta_id: true,
      pagado_en: true,
      factura_id: true,
      perfil: {
        select: {
          id: true,
          nombre: true,
          cuit: true,
          razon_social: true,
          condicion_iva: true,
        },
      },
      items: {
        select: { descripcion: true, cantidad: true, precio_unit: true, subtotal: true },
      },
    },
  });

  if (!pedido) return { ok: false, error: "Pedido no encontrado." };
  if (pedido.factura_id) {
    return { ok: true, facturaId: pedido.factura_id, yaExistia: true };
  }
  if (!ESTADOS_FACTURABLES.includes(pedido.estado)) {
    return {
      ok: false,
      error: "Solo se facturan pedidos ya cobrados: este todavía está esperando el pago.",
    };
  }
  if (pedido.items.length === 0) {
    return { ok: false, error: "El pedido no tiene renglones para facturar." };
  }

  // Fecha de la operación: cuándo entró la plata. Si por algún motivo el pedido
  // quedó sin `pagado_en` (dato viejo), se usa hoy — una factura sin período es
  // peor que una con el período del día en que se generó.
  const fecha = soloFecha(pedido.pagado_en ?? new Date());
  const subtotal = Number(pedido.total);

  const factura = await prisma.$transaction(async (tx) => {
    const creada = await tx.factura.create({
      data: {
        perfil_id: pedido.perfil.id,
        tipo: "FACTURA_C",
        cuit_emisor: siteConfig.fiscal.cuitRaw,
        razon_social_emisor: siteConfig.fiscal.razonSocial,
        cuit_receptor: pedido.perfil.cuit ?? null,
        razon_social_receptor: pedido.perfil.razon_social ?? pedido.perfil.nombre,
        condicion_iva_receptor: pedido.perfil.condicion_iva ?? "RESPONSABLE_INSCRIPTO",
        periodo_desde: fecha,
        periodo_hasta: fecha,
        // Ya está cobrado: no hay vencimiento de pago que informar.
        fecha_vto_pago: null,
        subtotal,
        iva: 0,
        total: subtotal,
        estado: "BORRADOR",
        generada_por: actor.id,
        items: {
          create: pedido.items.map((item) => ({
            cuenta_id: pedido.cuenta_id,
            pedido_id: pedido.id,
            descripcion: item.descripcion,
            cantidad: item.cantidad,
            precio_unit: Number(item.precio_unit),
            subtotal: Number(item.subtotal),
          })),
        },
      },
      select: { id: true },
    });

    // Claim atómico: si otro click ya vinculó una factura, esta se descarta.
    const claim = await tx.pedido.updateMany({
      where: { id: pedido.id, factura_id: null },
      data: { factura_id: creada.id },
    });

    if (claim.count === 0) {
      await tx.factura.delete({ where: { id: creada.id } });
      const actual = await tx.pedido.findUnique({
        where: { id: pedido.id },
        select: { factura_id: true },
      });
      return { id: actual?.factura_id ?? null, yaExistia: true };
    }

    await registrarAuditTx(tx, {
      admin_id: actor.id,
      admin_nombre: actor.nombre,
      accion: "FACTURA_BORRADOR_PEDIDO",
      entidad: "factura",
      entidad_id: creada.id,
      state_transition: { prior_state: null, new_state: "BORRADOR" },
      detalle: {
        pedido_id: pedido.id,
        numero_pedido: pedido.numero,
        total: subtotal,
        periodo: fecha.toISOString().slice(0, 10),
        items: pedido.items.length,
      },
    });

    return { id: creada.id, yaExistia: false };
  });

  if (!factura.id) {
    return { ok: false, error: "No se pudo vincular la factura al pedido. Reintentá." };
  }
  return { ok: true, facturaId: factura.id, yaExistia: factura.yaExistia };
}
