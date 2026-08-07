"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Textarea from "@/components/ui/Textarea";
import { pesos } from "@/lib/constants/servicios";
import { marcarIncidentePagoRevisado } from "@/lib/actions/pedidos";

/**
 * Bandeja de COBROS SIN APLICAR de la tienda.
 *
 * Es la contraparte de "transferencias a verificar" que las cuotas ya tenían y
 * los pedidos no: cuando entra plata que no se pudo acreditar (monto que no
 * cuadra, pago de un pedido ya cancelado, acreditación caída), el pedido
 * quedaba en la lista como uno más de los "esperando pago", indistinguible de un
 * checkout abandonado — y a los días el barrido lo cancelaba con la plata ya
 * cobrada.
 *
 * Va ARRIBA de la tabla y con triple canal (color + icono + texto): es lo único
 * de esta pantalla donde la empresa puede perder dinero por no mirar.
 */

export interface IncidenteFila {
  pedidoId: string;
  numero: number | null;
  cliente: string | null;
  estado: string | null;
  total: number | null;
  etiqueta: string;
  queHacer: string;
  origen: string;
  ocurridoEl: string;
  montoInformado: number | null;
}

export function IncidentesPago({ incidentes }: { incidentes: IncidenteFila[] }) {
  const router = useRouter();
  const [abierto, setAbierto] = useState<IncidenteFila | null>(null);
  const [nota, setNota] = useState("");
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  if (incidentes.length === 0) return null;

  function confirmar(incidente: IncidenteFila) {
    setError("");
    startTransition(async () => {
      const resultado = await marcarIncidentePagoRevisado(incidente.pedidoId, nota);
      if ("error" in resultado) {
        setError(resultado.error);
        return;
      }
      setAbierto(null);
      setNota("");
      router.refresh();
    });
  }

  return (
    <section
      aria-labelledby="incidentes-heading"
      className="rounded-xl border border-red-800/70 bg-red-950/30 p-4 sm:p-5"
    >
      <h2 id="incidentes-heading" className="flex items-center gap-2 text-base font-bold text-white">
        <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" aria-hidden="true" />
        <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
        Cobros sin aplicar ({incidentes.length})
      </h2>
      <p className="mt-1 text-sm text-red-100">
        Entró plata que el sistema no pudo aplicar al pedido. Revisalos: hasta que alguien los
        resuelva, la venta no existe y la plata está en la pasarela.
      </p>

      <ul role="list" className="mt-4 space-y-3">
        {incidentes.map((incidente) => (
          <li
            key={incidente.pedidoId}
            className="rounded-lg border border-red-900/60 bg-slate-900/60 p-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-sm font-semibold text-white">
                {incidente.numero !== null ? (
                  <Link
                    href={`/admin/pedidos/${incidente.pedidoId}`}
                    className="underline underline-offset-2 hover:text-red-200"
                  >
                    Pedido #{incidente.numero}
                  </Link>
                ) : (
                  "Pedido dado de baja"
                )}
                {incidente.cliente && (
                  <span className="font-normal text-slate-300"> · {incidente.cliente}</span>
                )}
              </p>
              <span className="font-mono text-sm tabular-nums text-slate-300">
                {new Date(incidente.ocurridoEl).toLocaleString("es-AR", {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            </div>

            <p className="mt-1.5 text-sm font-medium text-red-200">{incidente.etiqueta}</p>
            <p className="mt-1 text-sm text-slate-300">{incidente.queHacer}</p>

            <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-400">
              {incidente.total !== null && (
                <div className="flex gap-1">
                  <dt>Total del pedido:</dt>
                  <dd className="font-mono tabular-nums text-slate-200">{pesos(incidente.total)}</dd>
                </div>
              )}
              {incidente.montoInformado !== null && (
                <div className="flex gap-1">
                  <dt>Informado por la pasarela:</dt>
                  <dd className="font-mono tabular-nums text-slate-200">
                    {pesos(incidente.montoInformado)}
                  </dd>
                </div>
              )}
              <div className="flex gap-1">
                <dt>Detectado por:</dt>
                <dd className="text-slate-200">{incidente.origen}</dd>
              </div>
            </dl>

            <button
              type="button"
              onClick={() => {
                setAbierto(incidente);
                setNota("");
                setError("");
              }}
              className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-600 px-4 py-2.5 text-sm font-semibold text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-700/60 hover:text-white"
            >
              Marcar como revisado
            </button>
          </li>
        ))}
      </ul>

      {abierto && (
        <Modal
          open
          onClose={() => setAbierto(null)}
          title={
            abierto.numero !== null
              ? `Revisar el cobro del pedido #${abierto.numero}`
              : "Revisar el cobro"
          }
          description="Queda en la auditoría junto al pedido. No cambia el estado del pedido: si el cobro es válido, registrá el pago aparte."
        >
          <div className="space-y-4">
            {error && (
              <p
                role="alert"
                className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200"
              >
                {error}
              </p>
            )}

            <FormField label="¿Qué hiciste con ese cobro?" required hint="Lo lee quien audite después.">
              {(field) => (
                <Textarea
                  {...field}
                  value={nota}
                  onChange={(e) => setNota(e.target.value)}
                  rows={3}
                  minLength={3}
                  maxLength={500}
                  placeholder="Devolví los $2.000 desde Mercado Pago y le avisé al cliente por WhatsApp"
                />
              )}
            </FormField>

            <div className="flex flex-col gap-2 sm:flex-row-reverse">
              <button
                type="button"
                onClick={() => confirmar(abierto)}
                disabled={isPending || nota.trim().length < 3}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-emerald-800/70 bg-emerald-900/40 px-4 py-2.5 text-sm font-semibold text-emerald-100 transition-colors hover:bg-emerald-900/70 hover:text-white disabled:opacity-60 sm:w-auto"
              >
                {isPending ? "Guardando…" : "Marcar como revisado"}
              </button>
              <button
                type="button"
                onClick={() => setAbierto(null)}
                disabled={isPending}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-slate-600 px-4 py-2.5 text-sm font-semibold text-slate-200 transition-colors hover:bg-slate-700/60 disabled:opacity-60 sm:w-auto"
              >
                Volver
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
