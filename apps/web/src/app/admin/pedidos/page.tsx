import type { Metadata } from "next";
import { prisma } from "@/lib/prisma/client";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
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
];

export default async function PedidosAdminPage() {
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
          producto: { select: { requiere_instalacion: true } },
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
      </div>

      <PedidosAdmin pedidos={filas} />

      <TutorialContextual
        section="pedidos"
        titulo="Guía rápida — Pedidos"
        steps={TUTORIAL_PEDIDOS}
      />
    </div>
  );
}
