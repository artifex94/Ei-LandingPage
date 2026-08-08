import type { Metadata } from "next";
import { prisma } from "@/lib/prisma/client";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import {
  ACCION_INCIDENTE_RESUELTO,
  ACCIONES_INCIDENTE_PAGO,
  incidentesAbiertos,
} from "@/lib/pedidos/incidentes-pago";
import { IncidentesPago, type IncidenteFila } from "./IncidentesPago";
import { LiberarReservasBoton } from "./LiberarReservasBoton";
import { PedidosAdmin } from "./PedidosAdmin";
import type { PedidoAdminFila } from "./tipos";

export const metadata: Metadata = { title: "Pedidos" };

const TUTORIAL_PEDIDOS = [
  {
    titulo: "Qué es esta pantalla",
    descripcion:
      "Todas las compras que los clientes hacen en la tienda del portal, desde que se arman hasta que se entregan.",
  },
  {
    titulo: "Esperando pago = mercadería apartada",
    descripcion:
      "Un pedido sin pagar tiene stock reservado: no está vendido, pero tampoco se le ofrece a nadie más. Si el cliente no paga, el barrido diario lo cancela solo y la mercadería vuelve a la tienda.",
  },
  {
    titulo: "Registrar un cobro a mano",
    descripcion:
      "Cuando el cliente paga en efectivo o ya verificaste su transferencia, usá “Registrar pago”. Ahí se descuenta el stock del depósito y, si algún producto requiere instalación, se genera la orden de trabajo.",
  },
  {
    titulo: "Avanzar y facturar",
    descripcion:
      "Pagado → En preparación → Completado. La factura de una venta es un borrador aparte del abono mensual: se genera desde acá o desde la pestaña “Pedidos a facturar”.",
  },
  {
    titulo: "Cobros sin aplicar",
    descripcion:
      "Si aparece el panel rojo arriba de todo, entró plata que el sistema no pudo aplicar a un pedido (monto que no cuadra, pago de un pedido ya cancelado, acreditación caída). Resolvelo en la pasarela y dejá la nota: hasta entonces la venta no existe.",
  },
];

/**
 * Cobros que entraron y no se pudieron aplicar. El rastro vive en `AuditLog` (no
 * hay tabla nueva) y `incidentesAbiertos` decide cuáles siguen sin resolver.
 * La ventana de 300 filas es la misma escala que el listado de pedidos.
 */
async function cargarIncidentes(): Promise<IncidenteFila[]> {
  const filas = await prisma.auditLog.findMany({
    where: {
      entidad: "pedido",
      accion: { in: [...ACCIONES_INCIDENTE_PAGO, ACCION_INCIDENTE_RESUELTO] },
    },
    select: {
      accion: true,
      entidad_id: true,
      admin_nombre: true,
      detalle: true,
      created_at: true,
    },
    orderBy: { created_at: "desc" },
    take: 300,
  });

  const abiertos = incidentesAbiertos(filas);
  if (abiertos.length === 0) return [];

  const pedidos = await prisma.pedido.findMany({
    where: { id: { in: abiertos.map((i) => i.pedidoId) } },
    select: {
      id: true,
      numero: true,
      estado: true,
      total: true,
      perfil: { select: { nombre: true } },
    },
  });
  const porId = new Map(pedidos.map((p) => [p.id, p]));

  return abiertos.map((incidente) => {
    const pedido = porId.get(incidente.pedidoId);
    const informado = incidente.detalle.montoInformado;
    return {
      pedidoId: incidente.pedidoId,
      numero: pedido?.numero ?? null,
      cliente: pedido?.perfil.nombre ?? null,
      estado: pedido?.estado ?? null,
      total: pedido ? Number(pedido.total) : null,
      etiqueta: incidente.etiqueta,
      queHacer: incidente.queHacer,
      origen: incidente.origen,
      ocurridoEl: incidente.ocurridoEl,
      montoInformado: typeof informado === "number" ? informado : null,
    };
  });
}

export default async function PedidosAdminPage() {
  const incidentes = await cargarIncidentes();

  const pedidos = await prisma.pedido.findMany({
    orderBy: { created_at: "desc" },
    take: 300,
    select: {
      id: true,
      numero: true,
      estado: true,
      total: true,
      metodo: true,
      created_at: true,
      pagado_en: true,
      reserva_expira: true,
      direccion_entrega: true,
      notas_cliente: true,
      motivo_cancelacion: true,
      perfil: { select: { id: true, nombre: true } },
      cuenta: { select: { descripcion: true } },
      ot: { select: { id: true, numero: true, estado: true } },
      factura: { select: { id: true, numero_oficial: true } },
      items: {
        select: {
          id: true,
          descripcion: true,
          cantidad: true,
          precio_unit: true,
          subtotal: true,
          producto: {
            select: {
              requiere_instalacion: true,
              // Qué hay que juntar del depósito cuando el renglón es un KIT.
              // Sin esto, quien prepara el pedido leía "1 × Kit Casa segura" y
              // tenía que salir a /admin/productos a buscar la receta para
              // saber que son 1 panel + 2 sensores + 1 sirena.
              //
              // Es la receta VIGENTE, no la del momento de la compra: mientras
              // el pedido tenga stock en juego la receta está congelada (ver
              // `pedidosQueCongelanLaReceta`), así que para los que se están
              // preparando es exactamente la que se apartó.
              componentes: {
                select: {
                  cantidad: true,
                  componente: { select: { sku: true, nombre: true } },
                },
                orderBy: { componente: { nombre: "asc" } },
              },
            },
          },
        },
      },
    },
  });

  const filas: PedidoAdminFila[] = pedidos.map((p) => ({
    id: p.id,
    numero: p.numero,
    cliente: p.perfil.nombre,
    clienteId: p.perfil.id,
    cuenta: p.cuenta?.descripcion ?? null,
    estado: p.estado,
    // Decimal → number explícito: sin esto viaja como string al componente
    // cliente y cualquier suma o comparación se vuelve alfabética.
    total: Number(p.total),
    metodo: p.metodo,
    creadoEl: p.created_at.toISOString(),
    pagadoEl: p.pagado_en?.toISOString() ?? null,
    reservaExpira: p.reserva_expira?.toISOString() ?? null,
    otId: p.ot?.id ?? null,
    otNumero: p.ot?.numero ?? null,
    otEstado: p.ot?.estado ?? null,
    facturaId: p.factura?.id ?? null,
    facturaNumero: p.factura?.numero_oficial ?? null,
    direccionEntrega: p.direccion_entrega,
    notasCliente: p.notas_cliente,
    motivoCancelacion: p.motivo_cancelacion,
    items: p.items.map((i) => ({
      id: i.id,
      descripcion: i.descripcion,
      cantidad: i.cantidad,
      precioUnit: Number(i.precio_unit),
      subtotal: Number(i.subtotal),
      requiereInstalacion: i.producto.requiere_instalacion,
      // Ya multiplicado por las unidades del renglón: quien arma la caja
      // necesita cuántos sensores juntar en total, no cuántos trae UN kit.
      componentes: i.producto.componentes.map((c) => ({
        sku: c.componente.sku,
        nombre: c.componente.nombre,
        cantidad: c.cantidad * i.cantidad,
      })),
    })),
  }));

  return (
    <div className="max-w-6xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-white">Pedidos</h1>
        <p className="mt-1 text-sm text-slate-400">
          Las compras que hacen los clientes en la tienda del portal. Un pedido sin pagar tiene
          mercadería apartada; uno pagado ya salió del depósito.
        </p>
        <div className="mt-4">
          <LiberarReservasBoton />
        </div>
      </div>

      <IncidentesPago incidentes={incidentes} />

      <PedidosAdmin pedidos={filas} />

      <TutorialContextual
        section="pedidos"
        titulo="Guía rápida — Pedidos"
        steps={TUTORIAL_PEDIDOS}
      />
    </div>
  );
}
