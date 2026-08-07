import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CalendarCheck, CheckCircle2, Hourglass, MapPin, PackageX, Truck } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { requireSesion } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma/client";
import { UUID_RE } from "@/lib/constants/validation";
import { estadoPedidoConfig, METODO_PAGO_LABEL } from "@/lib/constants/stock";
import { pesos } from "@/lib/constants/servicios";
import { reservaVencida } from "@/lib/pedidos/reserva";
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

/**
 * Vuelta desde la pasarela. `iniciarPagoPedidoMP` arma las `back_urls` con
 * `?status=ok|error|pending` y hasta ahora la página las descartaba: el cliente
 * que acababa de pagar aterrizaba en la MISMA pantalla de antes ("Esperando
 * pago", botón azul de pagar como acción principal), porque el redirect del
 * comprador es inmediato y el webhook no. Lo esperable era que volviera a tocar
 * el botón y pagara dos veces en la pasarela.
 */
const VUELTAS_PASARELA = ["ok", "pending", "error"] as const;
type VueltaPasarela = (typeof VUELTAS_PASARELA)[number];

function leerVuelta(status: string | undefined): VueltaPasarela | null {
  return VUELTAS_PASARELA.find((v) => v === status) ?? null;
}

export default async function PedidoDetallePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  const { userId } = await requireSesion();
  const [{ id }, { status }] = await Promise.all([params, searchParams]);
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

  // La reserva vence en una hora pero el barrido que cancela el pedido corre una
  // vez por día: en el medio, la ficha decía "esperando pago" y ofrecía los tres
  // botones, y CUALQUIER intento moría con "la reserva venció" recién después de
  // confirmar el importe. Se mira acá para que la pantalla no se contradiga.
  const reservaExpirada = esperandoPago && reservaVencida(pedido.reserva_expira, new Date());
  const vuelta = leerVuelta(status);
  // "Volví de pagar y todavía figura sin pagar" es el caso peligroso: sin acuse,
  // el camino natural es pagar de nuevo.
  const esperandoAcreditacion = esperandoPago && !reservaExpirada && (vuelta === "ok" || vuelta === "pending");

  return (
    <section className="space-y-7" aria-labelledby="pedido-heading">
      <PortalPageHeader
        eyebrow="Tienda"
        title={`Pedido #${pedido.numero}`}
        titleId="pedido-heading"
        description={
          reservaExpirada
            ? "La reserva venció y la mercadería volvió a la tienda."
            : cfg.ayudaCliente
        }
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

      {esperandoPago && !reservaExpirada && (
        <ReservaRegresiva reservaExpira={pedido.reserva_expira?.toISOString() ?? null} />
      )}

      {vuelta === "error" && esperandoPago && (
        <p
          role="status"
          className="rounded-xl border border-amber-700/60 bg-amber-950/30 px-4 py-3 text-sm text-amber-100"
        >
          El pago no se completó en la pasarela. No te cobramos nada: podés volver a intentarlo con
          cualquiera de las formas de pago de abajo.
        </p>
      )}

      {esperandoAcreditacion && (
        <div className="flex flex-col gap-3 rounded-xl border border-sky-800/60 bg-sky-950/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p role="status" className="flex items-start gap-2 text-sm text-sky-100">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" aria-hidden="true" />
            <Hourglass className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Estamos confirmando tu pago con la pasarela. Puede tardar unos minutos; no hace falta
              que pagues de nuevo.
            </span>
          </p>
          <Link href={`/portal/tienda/pedidos/${pedido.id}`} className="portal-action shrink-0">
            Actualizar
          </Link>
        </div>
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

      {/* ── Reserva vencida ───────────────────────────────────────────────── */}
      {/* Sin esta rama la pantalla ofrecía pagar algo que el servidor iba a
          rechazar sí o sí (`pedidoPagable` corta con la reserva vencida). Acá se
          dice qué pasó y cuál es la única salida real: armarlo de nuevo. */}
      {reservaExpirada && (
        <PortalSection title="Este pedido venció" titleId="vencido-heading">
          <div className="portal-panel space-y-4 p-5">
            <p className="flex items-start gap-2 text-sm text-slate-200">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" aria-hidden="true" />
              <PackageX className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />
              <span>
                Te guardábamos la mercadería por un rato y se cumplió el plazo sin que llegara el
                pago, así que volvió a la tienda. No te cobramos nada.
              </span>
            </p>
            <Link href="/portal/tienda" className="portal-action portal-action-primary w-full">
              Volver a la tienda y armarlo de nuevo
            </Link>
            <div className="border-t border-slate-700 pt-4">
              <CancelarPedidoBoton pedidoId={pedido.id} numero={pedido.numero} className="w-full" />
              <p className="mt-2 text-center text-xs text-slate-400">
                Cancelalo para sacarlo de tu lista. Si ya transferiste, escribinos antes de
                cancelar.
              </p>
            </div>
          </div>
        </PortalSection>
      )}

      {/* ── Pagar / cancelar ──────────────────────────────────────────────── */}
      {esperandoPago && !reservaExpirada && (
        <PortalSection title="Cómo querés pagarlo" titleId="pago-heading">
          <div className="portal-panel space-y-5 p-5">
            {esperandoAcreditacion ? (
              // Volvió de la pasarela: las opciones siguen accesibles (el pago
              // pudo fallar), pero plegadas — un botón "Pagar" como acción
              // principal justo después de pagar invita a pagar dos veces.
              <details>
                <summary className="min-h-[44px] cursor-pointer list-none rounded-xl border border-slate-700 px-4 py-3 text-sm text-slate-200 hover:bg-slate-800/60">
                  ¿No se acreditó? Elegir otra forma de pago
                </summary>
                <div className="mt-4">
                  <OpcionesPagoPedido pedidoId={pedido.id} numero={pedido.numero} total={total} />
                </div>
              </details>
            ) : (
              <OpcionesPagoPedido pedidoId={pedido.id} numero={pedido.numero} total={total} />
            )}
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
