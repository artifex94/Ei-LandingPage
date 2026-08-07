import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarCheck, CheckCircle2, MapPin, Truck } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { requireSesion } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma/client";
import { UUID_RE } from "@/lib/constants/validation";
import { estadoPedidoConfig, METODO_PAGO_LABEL } from "@/lib/constants/stock";
import { pesos } from "@/lib/constants/servicios";
import { PortalPageHeader } from "@/components/portal/PortalPageHeader";
import { PortalSection } from "@/components/portal/PortalSection";
import { Badge } from "@/components/ui/Badge";
import { ReservaRegresiva } from "@/components/portal/tienda/ReservaRegresiva";
import { OpcionesPagoPedido } from "@/components/portal/tienda/OpcionesPagoPedido";
import { CancelarPedidoBoton } from "@/components/tienda/CancelarPedidoBoton";

export const metadata: Metadata = { title: "Detalle del pedido" };

/**
 * Ficha de un pedido, del lado del cliente.
 *
 * Muestra ESTADO, no datos internos: el progreso de la instalación se traduce
 * del estado de la OT al lenguaje del cliente con el mismo `PROGRESO_OT` que ya
 * usa /portal/solicitudes. Nunca aparecen notas del técnico, costos internos ni
 * quién está asignado más allá de su nombre de pila — el cliente quiere saber
 * "cuándo llegan", no cómo se organiza la empresa.
 */

// Traducción del estado interno de la OT al lenguaje del cliente, con triple
// canal (color + icono + texto). Mismo vocabulario que /portal/solicitudes: el
// cliente no tiene por qué aprender dos jergas para la misma visita técnica.
const PROGRESO_OT: Record<
  string,
  { label: string; icon: LucideIcon; cls: string; ledCls: string; activo: boolean }
> = {
  SOLICITADA: { label: "Instalación en evaluación", icon: CalendarCheck, cls: "text-slate-200", ledCls: "bg-slate-400", activo: false },
  ASIGNADA:   { label: "Instalación programada",    icon: CalendarCheck, cls: "text-sky-300",    ledCls: "bg-sky-400",    activo: false },
  EN_RUTA:    { label: "Técnico en camino",         icon: Truck,         cls: "text-emerald-300", ledCls: "bg-emerald-400", activo: true },
  EN_SITIO:   { label: "Técnico en tu domicilio",   icon: MapPin,        cls: "text-emerald-300", ledCls: "bg-emerald-400", activo: true },
  COMPLETADA: { label: "Instalación completada",    icon: CheckCircle2,  cls: "text-emerald-400", ledCls: "bg-emerald-500", activo: false },
};

export default async function PedidoDetallePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { userId } = await requireSesion();
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();

  const pedido = await prisma.pedido.findUnique({
    where: { id },
    select: {
      id: true,
      numero: true,
      perfil_id: true,
      estado: true,
      total: true,
      metodo: true,
      pagado_en: true,
      created_at: true,
      reserva_expira: true,
      direccion_entrega: true,
      notas_cliente: true,
      motivo_cancelacion: true,
      cuenta: { select: { id: true, descripcion: true } },
      items: {
        select: {
          id: true,
          descripcion: true,
          cantidad: true,
          precio_unit: true,
          subtotal: true,
        },
      },
      // Solo lo que el cliente puede ver de la instalación: estado, fecha y el
      // nombre del técnico. Nunca notas internas ni costos.
      ot: {
        select: {
          numero: true,
          estado: true,
          fecha_visita: true,
          tecnico: { select: { perfil: { select: { nombre: true } } } },
        },
      },
    },
  });

  // 404 (y no 403) cuando el pedido es de otro: confirmar que existe ya sería
  // filtrar información.
  if (!pedido || pedido.perfil_id !== userId) notFound();

  const cfg = estadoPedidoConfig(pedido.estado);
  const Icono = cfg.icon;
  const total = Number(pedido.total);
  const esperandoPago = pedido.estado === "PENDIENTE_PAGO";

  return (
    <section className="space-y-7" aria-labelledby="pedido-heading">
      <PortalPageHeader
        eyebrow="Tienda"
        title={`Pedido #${pedido.numero}`}
        titleId="pedido-heading"
        description={cfg.ayudaCliente}
        action={
          <Link href="/portal/tienda/pedidos" className="portal-action shrink-0">
            ← Mis pedidos
          </Link>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={cfg.variant} size="md" className="gap-1.5">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cfg.ledCls}`} aria-hidden="true" />
          <Icono className="h-3.5 w-3.5 shrink-0" aria-hidden="true" strokeWidth={2.4} />
          {cfg.label}
        </Badge>
        <span className="font-mono text-sm tabular-nums text-slate-300">
          {new Date(pedido.created_at).toLocaleDateString("es-AR", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}
        </span>
        {pedido.metodo && (
          <span className="text-sm text-slate-400">
            {METODO_PAGO_LABEL[pedido.metodo] ?? pedido.metodo}
          </span>
        )}
      </div>

      {esperandoPago && (
        <ReservaRegresiva reservaExpira={pedido.reserva_expira?.toISOString() ?? null} />
      )}

      {pedido.estado === "CANCELADO" && pedido.motivo_cancelacion && (
        <p className="rounded-xl border border-slate-700 bg-slate-900/60 px-4 py-3 text-sm text-slate-200">
          <span className="font-semibold text-white">Motivo de la cancelación:</span>{" "}
          {pedido.motivo_cancelacion}
        </p>
      )}

      {/* ── Qué compraste ─────────────────────────────────────────────────── */}
      <PortalSection title="Qué compraste" titleId="items-heading">
        <div className="portal-panel overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">
              Detalle del pedido: producto, cantidad, precio unitario y subtotal
            </caption>
            <thead className="border-b border-slate-700/60">
              <tr>
                <th scope="col" className="px-4 py-3 text-left font-medium text-slate-400">
                  Producto
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium text-slate-400">
                  Cantidad
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium text-slate-400">
                  Precio
                </th>
                <th scope="col" className="px-4 py-3 text-right font-medium text-slate-400">
                  Subtotal
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700/40">
              {pedido.items.map((item) => (
                <tr key={item.id}>
                  <td className="px-4 py-3 text-slate-100">{item.descripcion}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-200">
                    {item.cantidad}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                    {pesos(Number(item.precio_unit))}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-white">
                    {pesos(Number(item.subtotal))}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-slate-700/60">
              <tr>
                <th scope="row" colSpan={3} className="px-4 py-3 text-right font-medium text-slate-300">
                  Total
                </th>
                <td className="px-4 py-3 text-right font-mono text-lg font-bold tabular-nums text-white">
                  {pesos(total)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {(pedido.cuenta || pedido.direccion_entrega || pedido.notas_cliente) && (
          <dl className="mt-3 grid gap-3 sm:grid-cols-2">
            {pedido.cuenta && (
              <div className="portal-panel p-4">
                <dt className="text-xs text-slate-400">Instalación</dt>
                <dd className="mt-0.5 text-sm text-slate-100">{pedido.cuenta.descripcion}</dd>
              </div>
            )}
            {pedido.direccion_entrega && (
              <div className="portal-panel p-4">
                <dt className="text-xs text-slate-400">Domicilio indicado</dt>
                <dd className="mt-0.5 text-sm text-slate-100">{pedido.direccion_entrega}</dd>
              </div>
            )}
            {pedido.notas_cliente && (
              <div className="portal-panel p-4 sm:col-span-2">
                <dt className="text-xs text-slate-400">Lo que nos aclaraste</dt>
                <dd className="mt-0.5 text-sm text-slate-100">{pedido.notas_cliente}</dd>
              </div>
            )}
          </dl>
        )}
      </PortalSection>

      {/* ── Progreso de la instalación ────────────────────────────────────── */}
      {pedido.ot && PROGRESO_OT[pedido.ot.estado] && (
        <PortalSection title="Tu instalación" titleId="instalacion-heading">
          <ProgresoInstalacion ot={pedido.ot} />
        </PortalSection>
      )}

      {/* ── Pagar / cancelar ──────────────────────────────────────────────── */}
      {esperandoPago && (
        <PortalSection title="Cómo querés pagarlo" titleId="pago-heading">
          <div className="portal-panel space-y-5 p-5">
            <OpcionesPagoPedido pedidoId={pedido.id} numero={pedido.numero} total={total} />
            <div className="border-t border-slate-700 pt-4">
              <CancelarPedidoBoton pedidoId={pedido.id} numero={pedido.numero} className="w-full" />
              <p className="mt-2 text-center text-xs text-slate-400">
                Si cancelás, la mercadería vuelve a la tienda y queda disponible para otros
                clientes.
              </p>
            </div>
          </div>
        </PortalSection>
      )}
    </section>
  );
}

function ProgresoInstalacion({
  ot,
}: {
  ot: {
    numero: number;
    estado: string;
    fecha_visita: Date | null;
    tecnico: { perfil: { nombre: string } } | null;
  };
}) {
  const cfg = PROGRESO_OT[ot.estado];
  if (!cfg) return null;

  const Icono = cfg.icon;
  const detalle: string[] = [];
  if (ot.tecnico) detalle.push(ot.tecnico.perfil.nombre.split(" ")[0]);
  if (ot.fecha_visita) {
    detalle.push(
      new Date(ot.fecha_visita).toLocaleDateString("es-AR", {
        weekday: "long",
        day: "numeric",
        month: "long",
      }),
    );
  }

  return (
    <div className="portal-panel p-4">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${cfg.ledCls} ${cfg.activo ? "animate-pulse" : ""}`}
          aria-hidden="true"
        />
        <Icono className={`h-4 w-4 shrink-0 ${cfg.cls}`} aria-hidden="true" />
        <span className={`font-semibold ${cfg.cls}`}>{cfg.label}</span>
        {detalle.length > 0 && (
          <span className="capitalize text-slate-300">· {detalle.join(" · ")}</span>
        )}
      </p>
      <p className="mt-2 text-xs text-slate-400">
        Orden de trabajo #{ot.numero}. Te avisamos por WhatsApp cada vez que cambia.
      </p>
    </div>
  );
}
