"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileText, Receipt, ShoppingBag, Wrench, X } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Select from "@/components/ui/Select";
import { cn } from "@/lib/ui/cn";
import { pesos } from "@/lib/constants/servicios";
import {
  ESTADO_PEDIDO_LABEL,
  METODO_PAGO_LABEL,
  estadoPedidoConfig,
} from "@/lib/constants/stock";
import { siguienteAvanceManual, type EstadoPedido } from "@/lib/pedidos/estado";
import { avanzarEstadoPedido, marcarPedidoPagadoManual } from "@/lib/actions/pedidos";
import { generarBorradorPedido } from "@/lib/actions/facturacion";
import { CancelarPedidoBoton } from "@/components/tienda/CancelarPedidoBoton";
import type { PedidoAdminFila } from "./tipos";

/**
 * Listado y gestión de los pedidos de la tienda.
 *
 * El orden de las columnas sigue el orden de las preguntas del operador: quién,
 * cuánto, en qué estado, cómo pagó y qué falta hacer (OT / factura). Nada de
 * eso es decorativo: "tiene OT" y "está facturado" son las dos cosas que quedan
 * pendientes después de cobrar, y sin verlas en el listado hay que abrir uno por
 * uno para saber cuál falta.
 */

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors";

const TODOS = "TODOS";

const METODOS_MANUALES = [
  { valor: "EFECTIVO", etiqueta: "Efectivo" },
  { valor: "TRANSFERENCIA_BANCARIA", etiqueta: "Transferencia bancaria" },
  { valor: "CHEQUE", etiqueta: "Cheque" },
];

type Dialogo =
  | { tipo: "detalle"; pedido: PedidoAdminFila }
  | { tipo: "cobrar"; pedido: PedidoAdminFila }
  | null;

function fechaCorta(iso: string): string {
  return new Date(iso).toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  });
}

/** Estado con los TRES canales: color (punto + variante), icono y palabra. */
function EstadoCelda({ estado }: { estado: string }) {
  const cfg = estadoPedidoConfig(estado);
  const Icono = cfg.icon;
  return (
    <Badge variant={cfg.variant} className="gap-1.5" title={cfg.ayudaOperador}>
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", cfg.ledCls)} aria-hidden="true" />
      <Icono className="h-3 w-3 shrink-0" aria-hidden="true" strokeWidth={2.4} />
      {cfg.label}
    </Badge>
  );
}

export function PedidosAdmin({ pedidos }: { pedidos: PedidoAdminFila[] }) {
  const router = useRouter();
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [estado, setEstado] = useState<string>(TODOS);
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const filtrados = useMemo(
    () => (estado === TODOS ? pedidos : pedidos.filter((p) => p.estado === estado)),
    [pedidos, estado],
  );

  function ejecutar(accion: () => Promise<{ ok?: true; mensaje?: string } | { error: string }>) {
    setAviso(null);
    setError(null);
    startTransition(async () => {
      const resultado = await accion();
      if ("error" in resultado) {
        setError(resultado.error);
        return;
      }
      setAviso(resultado.mensaje ?? "Listo.");
      setDialogo(null);
      router.refresh();
    });
  }

  function avanzar(pedido: PedidoAdminFila) {
    const siguiente = siguienteAvanceManual(pedido.estado as EstadoPedido);
    if (!siguiente) return;
    ejecutar(() => avanzarEstadoPedido(pedido.id, siguiente));
  }

  function facturar(pedido: PedidoAdminFila) {
    setAviso(null);
    setError(null);
    startTransition(async () => {
      const resultado = await generarBorradorPedido(pedido.id);
      if ("error" in resultado) {
        setError(resultado.error);
        return;
      }
      setAviso(
        resultado.yaExistia
          ? `El pedido #${pedido.numero} ya tenía su borrador de factura.`
          : `Se generó el borrador de factura del pedido #${pedido.numero}. Está en /admin/facturacion.`,
      );
      router.refresh();
    });
  }

  const acciones = (pedido: PedidoAdminFila, formato: "fila" | "card") => {
    const siguiente = siguienteAvanceManual(pedido.estado as EstadoPedido);
    const ancho = formato === "card" ? "flex-1" : "";

    return (
      <div className={cn("flex flex-wrap gap-1.5", formato === "fila" && "justify-end")}>
        <button
          type="button"
          onClick={() => setDialogo({ tipo: "detalle", pedido })}
          className={cn(btn, ancho, "bg-slate-700 text-slate-200 hover:bg-slate-600")}
        >
          Ver<span className="sr-only"> el detalle del pedido #{pedido.numero}</span>
        </button>

        {pedido.estado === "PENDIENTE_PAGO" && (
          <button
            type="button"
            onClick={() => setDialogo({ tipo: "cobrar", pedido })}
            className={cn(btn, ancho, "bg-emerald-900/50 text-emerald-200 hover:bg-emerald-900/80")}
          >
            Registrar pago<span className="sr-only"> del pedido #{pedido.numero}</span>
          </button>
        )}

        {siguiente && (
          <button
            type="button"
            onClick={() => avanzar(pedido)}
            disabled={isPending}
            className={cn(btn, ancho, "bg-sky-900/50 text-sky-200 hover:bg-sky-900/80 disabled:opacity-60")}
          >
            Pasar a {ESTADO_PEDIDO_LABEL[siguiente]?.toLowerCase() ?? siguiente}
            <span className="sr-only"> el pedido #{pedido.numero}</span>
          </button>
        )}

        {pedido.estado !== "PENDIENTE_PAGO" && !pedido.facturaId && pedido.estado !== "CANCELADO" && (
          <button
            type="button"
            onClick={() => facturar(pedido)}
            disabled={isPending}
            className={cn(btn, ancho, "bg-amber-900/50 text-amber-200 hover:bg-amber-900/80 disabled:opacity-60")}
          >
            <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
            Facturar<span className="sr-only"> el pedido #{pedido.numero}</span>
          </button>
        )}

        {pedido.estado !== "COMPLETADO" && pedido.estado !== "CANCELADO" && (
          <CancelarPedidoBoton
            pedidoId={pedido.id}
            numero={pedido.numero}
            variante="operador"
            className={cn("min-h-[44px] px-3 py-2 text-xs", ancho)}
          />
        )}
      </div>
    );
  };

  const columnas: Column<PedidoAdminFila>[] = [
    {
      id: "numero",
      header: "N°",
      cell: (p) => <span className="font-mono text-xs text-slate-300">#{p.numero}</span>,
    },
    {
      id: "cliente",
      header: "Cliente",
      cell: (p) => (
        <div className="min-w-0">
          <Link
            href={`/admin/clientes/${p.clienteId}`}
            className="font-medium text-white hover:text-orange-400"
          >
            {p.cliente}
          </Link>
          {p.cuenta && <p className="text-xs text-slate-400">{p.cuenta}</p>}
        </div>
      ),
    },
    {
      id: "fecha",
      header: "Fecha",
      cell: (p) => (
        <span className="whitespace-nowrap font-mono text-xs tabular-nums text-slate-300">
          {fechaCorta(p.creadoEl)}
        </span>
      ),
    },
    {
      id: "total",
      header: "Total",
      align: "right",
      cell: (p) => (
        <span className="font-mono tabular-nums text-white">{pesos(p.total)}</span>
      ),
    },
    { id: "estado", header: "Estado", cell: (p) => <EstadoCelda estado={p.estado} /> },
    {
      id: "metodo",
      header: "Cómo pagó",
      cell: (p) => (
        <span className="text-xs text-slate-300">
          {p.metodo ? (METODO_PAGO_LABEL[p.metodo] ?? p.metodo) : "—"}
        </span>
      ),
    },
    {
      id: "pendientes",
      header: "Instalación y factura",
      cell: (p) => (
        <div className="flex flex-wrap gap-1.5">
          {p.otId ? (
            <Link
              href={`/admin/ot/${p.otId}`}
              className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:text-sky-200"
            >
              <Wrench className="h-3 w-3" aria-hidden="true" />
              OT #{p.otNumero}
            </Link>
          ) : (
            <span className="text-xs text-slate-400">Sin instalación</span>
          )}
          {p.facturaId ? (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
              <FileText className="h-3 w-3" aria-hidden="true" />
              {p.facturaNumero ?? "Facturado"}
            </span>
          ) : (
            <span className="text-xs text-slate-400">Sin factura</span>
          )}
        </div>
      ),
    },
    {
      id: "acciones",
      header: "Acciones",
      srOnlyHeader: true,
      align: "right",
      cell: (p) => acciones(p, "fila"),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FormField label="Estado" className="w-auto min-w-[14rem]">
          {(field) => (
            <Select {...field} value={estado} onChange={(e) => setEstado(e.target.value)}>
              <option value={TODOS}>Todos</option>
              {Object.entries(ESTADO_PEDIDO_LABEL).map(([valor, etiqueta]) => (
                <option key={valor} value={valor}>
                  {etiqueta}
                </option>
              ))}
            </Select>
          )}
        </FormField>
      </div>

      {aviso && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200"
        >
          <p className="min-w-0 flex-1">{aviso}</p>
          <button
            type="button"
            onClick={() => setAviso(null)}
            className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-emerald-300 hover:bg-emerald-900/40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Cerrar el aviso</span>
          </button>
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200"
        >
          {error}
        </p>
      )}

      <p className="text-sm text-slate-400" role="status">
        {filtrados.length} de {pedidos.length} pedido{pedidos.length === 1 ? "" : "s"}.
      </p>

      <DataTable
        columns={columnas}
        rows={filtrados}
        keyExtractor={(p) => p.id}
        caption="Pedidos de la tienda: número, cliente, fecha, total, estado, método de pago, orden de instalación y factura"
        emptyState={
          pedidos.length === 0 ? (
            <EmptyState
              icon={ShoppingBag}
              title="Todavía no hay pedidos"
              description="Cuando un cliente compre en la tienda del portal, su pedido va a aparecer acá."
            />
          ) : (
            <EmptyState
              icon={ShoppingBag}
              title="Ningún pedido en ese estado"
              description="Probá con otro filtro."
            />
          )
        }
        renderCard={(p) => (
          <Card className="p-4">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-white">#{p.numero} · {p.cliente}</p>
                <p className="font-mono text-xs tabular-nums text-slate-400">
                  {fechaCorta(p.creadoEl)} · {pesos(p.total)}
                </p>
              </div>
              <EstadoCelda estado={p.estado} />
            </div>
            <dl className="mb-3 grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-slate-400">Cómo pagó</dt>
                <dd className="text-slate-200">
                  {p.metodo ? (METODO_PAGO_LABEL[p.metodo] ?? p.metodo) : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Instalación</dt>
                <dd className="text-slate-200">{p.otNumero ? `OT #${p.otNumero}` : "Sin OT"}</dd>
              </div>
              <div>
                <dt className="text-slate-400">Factura</dt>
                <dd className="text-slate-200">
                  {p.facturaId ? (p.facturaNumero ?? "Borrador") : "Sin factura"}
                </dd>
              </div>
            </dl>
            {acciones(p, "card")}
          </Card>
        )}
      />

      {dialogo?.tipo === "detalle" && (
        <DialogoDetalle pedido={dialogo.pedido} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "cobrar" && (
        <DialogoCobro
          pedido={dialogo.pedido}
          pendiente={isPending}
          onClose={() => setDialogo(null)}
          onConfirmar={(metodo) =>
            ejecutar(() => marcarPedidoPagadoManual(dialogo.pedido.id, metodo))
          }
        />
      )}
    </div>
  );
}

// ── Detalle ─────────────────────────────────────────────────────────────────

function DialogoDetalle({
  pedido,
  onClose,
}: {
  pedido: PedidoAdminFila;
  onClose: () => void;
}) {
  const cfg = estadoPedidoConfig(pedido.estado);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Pedido #${pedido.numero}`}
      description={`${pedido.cliente} · ${cfg.label} — ${cfg.ayudaOperador}`}
    >
      <div className="space-y-4">
        <div className="overflow-x-auto rounded-lg border border-slate-700">
          <table className="w-full text-sm">
            <caption className="sr-only">
              Renglones del pedido: producto, cantidad, precio unitario y subtotal
            </caption>
            <thead className="border-b border-slate-700 bg-slate-800">
              <tr>
                <th scope="col" className="px-4 py-2.5 text-left font-medium text-slate-400">
                  Producto
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium text-slate-400">
                  Cant.
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium text-slate-400">
                  Precio
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium text-slate-400">
                  Subtotal
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700/50">
              {pedido.items.map((item) => (
                <tr key={item.id} className="bg-slate-900">
                  <td className="px-4 py-2.5 text-slate-100">
                    {item.descripcion}
                    {item.requiereInstalacion && (
                      <span className="ml-2 text-xs text-sky-300">· con instalación</span>
                    )}
                    {/*
                      Qué juntar del depósito. Un kit se arma al prepararlo: sin
                      esta lista, quien va al estante con el celular lee "1 × Kit
                      Casa segura" y tiene que salir a /admin/productos a buscar
                      la receta. Las unidades ya vienen multiplicadas por la
                      cantidad del renglón.
                    */}
                    {item.componentes.length > 0 && (
                      <div className="mt-1.5 border-l-2 border-slate-700 pl-2.5">
                        <p className="text-xs text-slate-400">Para armarlo, juntá:</p>
                        <ul role="list" className="mt-0.5 space-y-0.5">
                          {item.componentes.map((parte) => (
                            <li key={parte.sku} className="text-xs text-slate-300">
                              <span className="font-mono tabular-nums text-white">
                                {parte.cantidad}×
                              </span>{" "}
                              {parte.nombre}{" "}
                              <span className="font-mono text-slate-500">{parte.sku}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-200">
                    {item.cantidad}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-300">
                    {pesos(item.precioUnit)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-white">
                    {pesos(item.subtotal)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-slate-700 bg-slate-800/60">
              <tr>
                <th scope="row" colSpan={3} className="px-4 py-2.5 text-right font-medium text-slate-300">
                  Total
                </th>
                <td className="px-4 py-2.5 text-right font-mono text-base font-bold tabular-nums text-white">
                  {pesos(pedido.total)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        <dl className="grid gap-3 sm:grid-cols-2">
          <Dato etiqueta="Cómo pagó">
            {pedido.metodo ? (METODO_PAGO_LABEL[pedido.metodo] ?? pedido.metodo) : "Todavía no pagó"}
          </Dato>
          <Dato etiqueta="Cuándo se cobró">
            {pedido.pagadoEl ? fechaCorta(pedido.pagadoEl) : "—"}
          </Dato>
          {pedido.cuenta && <Dato etiqueta="Instalación">{pedido.cuenta}</Dato>}
          {pedido.direccionEntrega && (
            <Dato etiqueta="Domicilio indicado">{pedido.direccionEntrega}</Dato>
          )}
          {pedido.otId && (
            <Dato etiqueta="Orden de trabajo">
              <Link href={`/admin/ot/${pedido.otId}`} className="text-sky-300 hover:text-sky-200">
                OT #{pedido.otNumero} ({pedido.otEstado})
              </Link>
            </Dato>
          )}
          {pedido.facturaId && (
            <Dato etiqueta="Factura">{pedido.facturaNumero ?? "Borrador generado"}</Dato>
          )}
          {pedido.notasCliente && (
            <Dato etiqueta="Notas del cliente" ancho>
              {pedido.notasCliente}
            </Dato>
          )}
          {pedido.motivoCancelacion && (
            <Dato etiqueta="Motivo de la cancelación" ancho>
              {pedido.motivoCancelacion}
            </Dato>
          )}
        </dl>
      </div>
    </Modal>
  );
}

function Dato({
  etiqueta,
  children,
  ancho = false,
}: {
  etiqueta: string;
  children: React.ReactNode;
  ancho?: boolean;
}) {
  return (
    <div className={cn("rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2", ancho && "sm:col-span-2")}>
      <dt className="text-xs text-slate-400">{etiqueta}</dt>
      <dd className="mt-0.5 text-sm text-slate-100">{children}</dd>
    </div>
  );
}

// ── Cobro manual ────────────────────────────────────────────────────────────

function DialogoCobro({
  pedido,
  pendiente,
  onClose,
  onConfirmar,
}: {
  pedido: PedidoAdminFila;
  pendiente: boolean;
  onClose: () => void;
  onConfirmar: (metodo: string) => void;
}) {
  const [metodo, setMetodo] = useState(METODOS_MANUALES[0].valor);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Registrar el cobro del pedido #${pedido.numero}`}
      description={`${pedido.cliente} · ${pesos(pedido.total)}. Al registrarlo se descuenta el stock del depósito y, si algún producto requiere instalación, se genera la orden de trabajo.`}
    >
      <div className="space-y-4">
        <FormField
          label="Cómo cobraste"
          required
          hint="Sólo para cobros que no pasaron por una pasarela: efectivo, cheque o una transferencia ya verificada."
        >
          {(field) => (
            <Select {...field} value={metodo} onChange={(e) => setMetodo(e.target.value)}>
              {METODOS_MANUALES.map((m) => (
                <option key={m.valor} value={m.valor}>
                  {m.etiqueta}
                </option>
              ))}
            </Select>
          )}
        </FormField>

        <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          Si el cliente además paga por Mercado Pago o Talo, el sistema no cobra dos veces: la
          acreditación es idempotente y sólo la primera descuenta stock.
        </p>

        <button
          type="button"
          onClick={() => onConfirmar(metodo)}
          disabled={pendiente}
          className={cn(btn, "w-full bg-orange-500 text-slate-900 hover:bg-orange-400 disabled:opacity-60")}
        >
          {pendiente ? "Registrando…" : "Registrar el cobro"}
        </button>
      </div>
    </Modal>
  );
}
