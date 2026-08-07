import type { Metadata } from "next";
import Link from "next/link";
import { ShoppingBag } from "lucide-react";
import { requireSesion } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma/client";
import { estadoPedidoConfig } from "@/lib/constants/stock";
import { pesos } from "@/lib/constants/servicios";
import { PortalPageHeader } from "@/components/portal/PortalPageHeader";
import { PortalSection } from "@/components/portal/PortalSection";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { ReservaRegresiva } from "@/components/portal/tienda/ReservaRegresiva";

export const metadata: Metadata = { title: "Mis pedidos" };

/**
 * Historial de compras del cliente en la tienda.
 *
 * Se separa en "en curso" y "cerrados" por la misma razón que /portal/solicitudes:
 * lo que necesita acción (pagar, esperar la instalación) tiene que estar arriba y
 * no mezclado con dos años de compras viejas.
 */
export default async function MisPedidosPage() {
  const { userId } = await requireSesion();

  const pedidos = await prisma.pedido.findMany({
    where: { perfil_id: userId },
    orderBy: { created_at: "desc" },
    take: 60,
    select: {
      id: true,
      numero: true,
      estado: true,
      total: true,
      created_at: true,
      reserva_expira: true,
      ot_id: true,
      items: { select: { id: true, descripcion: true, cantidad: true } },
    },
  });

  const enCurso = pedidos.filter((p) => p.estado !== "COMPLETADO" && p.estado !== "CANCELADO");
  const cerrados = pedidos.filter((p) => p.estado === "COMPLETADO" || p.estado === "CANCELADO");

  return (
    <section className="space-y-7" aria-labelledby="pedidos-heading">
      <PortalPageHeader
        eyebrow="Tienda"
        title="Mis pedidos"
        titleId="pedidos-heading"
        description="Todo lo que compraste, con su estado y el detalle de cada compra."
        action={
          <Link href="/portal/tienda" className="portal-action portal-action-primary shrink-0">
            Ir a la tienda
          </Link>
        }
      />

      {pedidos.length === 0 ? (
        <EmptyState
          icon={ShoppingBag}
          title="Todavía no compraste nada"
          description="En la tienda vas a encontrar sensores, cámaras y accesorios para sumar a tu sistema."
          action={{ label: "Ver la tienda", href: "/portal/tienda" }}
        />
      ) : (
        <>
          {enCurso.length > 0 && (
            <PortalSection title="En curso" ledClass="bg-amber-400" meta={enCurso.length}>
              <ul className="space-y-2" role="list">
                {enCurso.map((pedido) => (
                  <li key={pedido.id}>
                    <TarjetaPedido pedido={pedido} />
                  </li>
                ))}
              </ul>
            </PortalSection>
          )}

          {cerrados.length > 0 && (
            <PortalSection title="Cerrados" ledClass="bg-slate-600" meta={cerrados.length}>
              <ul className="space-y-2" role="list">
                {cerrados.map((pedido) => (
                  <li key={pedido.id}>
                    <TarjetaPedido pedido={pedido} />
                  </li>
                ))}
              </ul>
            </PortalSection>
          )}
        </>
      )}
    </section>
  );
}

interface PedidoFila {
  id: string;
  numero: number;
  estado: string;
  total: unknown;
  created_at: Date;
  reserva_expira: Date | null;
  ot_id: string | null;
  items: { id: string; descripcion: string; cantidad: number }[];
}

function TarjetaPedido({ pedido }: { pedido: PedidoFila }) {
  const cfg = estadoPedidoConfig(pedido.estado);
  const Icono = cfg.icon;

  return (
    <div className="portal-row px-4 py-3">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            href={`/portal/tienda/pedidos/${pedido.id}`}
            className="text-sm font-semibold text-white transition-colors hover:text-tactical-400"
          >
            Pedido #{pedido.numero}
          </Link>
          <p className="mt-0.5 truncate text-sm text-slate-300">
            {pedido.items.map((i) => `${i.cantidad} × ${i.descripcion}`).join(", ")}
          </p>
        </div>

        {/* Triple canal: color (variante + punto), icono y texto. */}
        <Badge variant={cfg.variant} className="shrink-0 gap-1.5">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cfg.ledCls}`} aria-hidden="true" />
          <Icono className="h-3 w-3 shrink-0" aria-hidden="true" strokeWidth={2.4} />
          {cfg.label}
        </Badge>
      </div>

      {pedido.estado === "PENDIENTE_PAGO" && (
        <ReservaRegresiva
          reservaExpira={pedido.reserva_expira?.toISOString() ?? null}
          className="mb-2"
        />
      )}

      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400">
        <span className="font-mono tabular-nums">
          {new Date(pedido.created_at).toLocaleDateString("es-AR", {
            day: "numeric",
            month: "short",
            year: "numeric",
          })}
        </span>
        <span className="font-mono font-semibold tabular-nums text-slate-200">
          {pesos(Number(pedido.total))}
        </span>
        {pedido.ot_id && <span className="text-sky-300">Con instalación</span>}
      </div>
    </div>
  );
}
