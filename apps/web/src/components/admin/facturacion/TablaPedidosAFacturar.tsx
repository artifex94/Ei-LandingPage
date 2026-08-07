"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Receipt, ShoppingBag } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { pesos } from "@/lib/constants/servicios";
import { estadoPedidoConfig, METODO_PAGO_LABEL } from "@/lib/constants/stock";
import { generarBorradorPedido } from "@/lib/actions/facturacion";

/**
 * Ventas de la tienda ya cobradas que todavía no tienen factura.
 *
 * Es una pestaña aparte y no una fila más de "Borradores" porque el comprobante
 * de una venta se genera de a uno y a demanda: el período es el día del pago, no
 * un mes, así que no hay un "generar todos" mensual que las incluya (ver
 * src/lib/facturacion/preparar-borrador-pedido.ts).
 */

export interface PedidoAFacturar {
  id: string;
  numero: number;
  cliente: string;
  clienteId: string;
  /** true si el titular está marcado para facturar. */
  requiereFactura: boolean;
  tieneCuit: boolean;
  estado: string;
  total: number;
  metodo: string | null;
  /** ISO-8601. */
  pagadoEl: string | null;
}

export function TablaPedidosAFacturar({ pedidos }: { pedidos: PedidoAFacturar[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function generar(pedido: PedidoAFacturar) {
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
          ? `El pedido #${pedido.numero} ya tenía borrador.`
          : `Se generó el borrador del pedido #${pedido.numero}. Está en la pestaña Borradores.`,
      );
      router.refresh();
    });
  }

  const botonGenerar = (pedido: PedidoAFacturar, ancho: string) => (
    <button
      type="button"
      onClick={() => generar(pedido)}
      disabled={isPending}
      className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-orange-500 px-3 py-2 text-xs font-semibold text-slate-900 transition-colors hover:bg-orange-400 disabled:opacity-60 ${ancho}`}
    >
      <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
      Generar borrador
      <span className="sr-only"> del pedido #{pedido.numero}</span>
    </button>
  );

  const columnas: Column<PedidoAFacturar>[] = [
    {
      id: "numero",
      header: "N°",
      cell: (p) => <span className="font-mono text-xs text-slate-300">#{p.numero}</span>,
    },
    {
      id: "cliente",
      header: "Titular",
      cell: (p) => (
        <div className="min-w-0">
          <Link
            href={`/admin/clientes/${p.clienteId}`}
            className="font-medium text-white hover:text-orange-400"
          >
            {p.cliente}
          </Link>
          {!p.tieneCuit && (
            <p className="text-xs text-amber-300">Sin CUIT cargado: el receptor queda vacío.</p>
          )}
        </div>
      ),
    },
    {
      id: "pagado",
      header: "Cobrado el",
      cell: (p) => (
        <span className="whitespace-nowrap font-mono text-xs tabular-nums text-slate-300">
          {p.pagadoEl
            ? new Date(p.pagadoEl).toLocaleDateString("es-AR", {
                day: "2-digit",
                month: "2-digit",
                year: "2-digit",
              })
            : "—"}
        </span>
      ),
    },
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
      id: "estado",
      header: "Estado",
      cell: (p) => {
        const cfg = estadoPedidoConfig(p.estado);
        const Icono = cfg.icon;
        return (
          <Badge variant={cfg.variant} className="gap-1.5">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${cfg.ledCls}`} aria-hidden="true" />
            <Icono className="h-3 w-3 shrink-0" aria-hidden="true" strokeWidth={2.4} />
            {cfg.label}
          </Badge>
        );
      },
    },
    {
      id: "total",
      header: "Total",
      align: "right",
      cell: (p) => <span className="font-mono tabular-nums text-white">{pesos(p.total)}</span>,
    },
    {
      id: "accion",
      header: "Acciones",
      srOnlyHeader: true,
      align: "right",
      cell: (p) => botonGenerar(p, ""),
    },
  ];

  return (
    <div className="space-y-4">
      {aviso && (
        <p
          role="status"
          className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200"
        >
          {aviso}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200"
        >
          {error}
        </p>
      )}

      <DataTable
        columns={columnas}
        rows={pedidos}
        keyExtractor={(p) => p.id}
        caption="Ventas de la tienda ya cobradas sin factura: número, titular, fecha de cobro, método, estado y total"
        emptyState={
          <EmptyState
            tone="success"
            icon={ShoppingBag}
            eyebrow="Todo facturado"
            title="No hay ventas pendientes de facturar"
            description="Cuando se cobre un pedido de la tienda, va a aparecer acá para generar su comprobante."
          />
        }
        renderCard={(p) => (
          <Card className="p-4">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-white">
                  #{p.numero} · {p.cliente}
                </p>
                <p className="font-mono text-xs tabular-nums text-slate-400">{pesos(p.total)}</p>
              </div>
            </div>
            {!p.tieneCuit && (
              <p className="mb-2 text-xs text-amber-300">Sin CUIT cargado.</p>
            )}
            {botonGenerar(p, "w-full")}
          </Card>
        )}
      />
    </div>
  );
}
