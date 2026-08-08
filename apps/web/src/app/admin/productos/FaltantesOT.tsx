"use client";

import { useActionState, useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Textarea from "@/components/ui/Textarea";
import { cn } from "@/lib/ui/cn";
import { marcarFaltanteOTConciliado } from "@/lib/actions/productos";
import type { FaltanteFila } from "./tipos";

/**
 * Huecos de inventario que dejó el cierre de una OT.
 *
 * Cuando el técnico registra más material del que el sistema creía tener, el
 * cierre NO se bloquea: descuenta lo que hay y anota la diferencia (ver
 * src/lib/ot-consumo-stock.ts). Esas unidades salieron del estante igual, así
 * que el depósito quedó diciendo un número más alto que la realidad.
 *
 * Este panel existe para que ese desfasaje tenga dueño. Conciliar no toca el
 * stock a propósito: si además hay que corregir el número, se hace con un
 * AJUSTE, que deja su propio movimiento en el kardex con su motivo. "Ya lo
 * miré" y "corregí el inventario" son dos hechos distintos y mezclarlos
 * escondería una corrección adentro de un visto bueno.
 */

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors";

type EstadoAccion = { ok?: boolean; error?: string; mensaje?: string };

function fechaHora(iso: string): string {
  return new Date(iso).toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function FaltantesOT({ faltantes }: { faltantes: FaltanteFila[] }) {
  const [conciliando, setConciliando] = useState<FaltanteFila | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const total = faltantes.reduce((suma, f) => suma + f.faltante, 0);

  return (
    <div className="space-y-3">
      {aviso && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200"
        >
          <p className="min-w-0 flex-1">{aviso}</p>
          <button
            type="button"
            onClick={() => setAviso(null)}
            className="-m-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg text-emerald-300 hover:bg-emerald-900/40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Cerrar el aviso</span>
          </button>
        </div>
      )}

      {/*
        Qué pasó y por qué, arriba de todo: el operador que entra por el badge
        del menú no vio cerrar la OT y necesita el contexto antes que la lista.
        Triple canal — icono (decorativo), color y TEXTO.
      */}
      <div className="flex items-start gap-3 rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" strokeWidth={2.4} />
        <p className="min-w-0 text-sm text-amber-100">
          Al cerrar {faltantes.length === 1 ? "una orden" : "algunas órdenes"} de trabajo se usó más
          material del que figuraba en el depósito. Se descontó lo que había y quedaron{" "}
          <span className="font-mono font-bold tabular-nums">{total}</span> unidad
          {total === 1 ? "" : "es"} sin explicar. La visita nunca se bloquea por esto: la mercadería
          ya había salido.
        </p>
      </div>

      <ul role="list" className="space-y-3">
        {faltantes.map((f) => (
          <li key={f.productoId}>
            <Card className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-white">{f.nombre}</p>
                  <p className="font-mono text-xs text-slate-400">{f.sku}</p>
                </div>
                <p className="text-right">
                  <span className="block font-mono text-xl font-bold tabular-nums text-amber-300">
                    {f.faltante}
                  </span>
                  <span className="text-xs text-slate-400">
                    unidad{f.faltante === 1 ? "" : "es"} sin explicar
                  </span>
                </p>
              </div>

              <ul role="list" className="mt-3 space-y-1.5 border-t border-slate-700 pt-3">
                {f.ordenes.map((orden, indice) => (
                  <li key={`${orden.otId ?? "sin-ot"}-${indice}`} className="min-w-0">
                    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-slate-300">
                      <span className="font-mono text-white">
                        {orden.otNumero === null
                          ? "OT sin número"
                          : `OT #${String(orden.otNumero).padStart(4, "0")}`}
                      </span>
                      <span className="text-slate-400">faltaron {orden.faltante}</span>
                      {orden.material && <span className="text-slate-400">· {orden.material}</span>}
                      <span className="text-slate-400">· {fechaHora(orden.creadoEl)}</span>
                    </p>
                    {/*
                      Un faltante que NO viene de "no había suficiente" sino de un
                      rechazo del depósito (el producto quedó convertido en kit,
                      por ejemplo) se repite en cada visita y ningún ajuste lo
                      cierra. Decir el motivo es lo único que lleva al operador a
                      la causa en vez de al síntoma.
                    */}
                    {orden.bloqueo && (
                      <p className="mt-0.5 text-xs text-amber-200">
                        No se pudo descontar del depósito: {orden.bloqueo}
                      </p>
                    )}
                  </li>
                ))}
              </ul>

              <p className="mt-3 text-xs text-slate-400">
                Detectado por {f.detectadoPor} · último el {fechaHora(f.ultimoEl)}
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAviso(null);
                    setConciliando(f);
                  }}
                  className={cn(btn, "bg-slate-700 text-slate-200 hover:bg-slate-600")}
                >
                  Marcar conciliado<span className="sr-only"> el faltante de {f.nombre}</span>
                </button>
              </div>
            </Card>
          </li>
        ))}
      </ul>

      {conciliando && (
        <DialogoConciliar
          faltante={conciliando}
          onClose={() => setConciliando(null)}
          onExito={(mensaje) => {
            setAviso(mensaje);
            setConciliando(null);
          }}
        />
      )}
    </div>
  );
}

function DialogoConciliar({
  faltante,
  onClose,
  onExito,
}: {
  faltante: FaltanteFila;
  onClose: () => void;
  onExito: (mensaje: string) => void;
}) {
  const [estado, accion, pendiente] = useActionState(
    async (_prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> =>
      marcarFaltanteOTConciliado(faltante.productoId, String(formData.get("nota") ?? "")),
    null,
  );

  useEffect(() => {
    if (estado?.ok) onExito(estado.mensaje ?? "Listo.");
  }, [estado, onExito]);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Conciliar el faltante de ${faltante.nombre}`}
      description="Dejá escrito qué pasó con esas unidades. Esto CIERRA el aviso pero NO cambia el stock: si el número del depósito está mal, corregilo después con un ajuste."
    >
      <form action={accion} className="space-y-4">
        {estado?.error && (
          <p
            role="alert"
            className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200"
          >
            {estado.error}
          </p>
        )}

        <dl className="grid grid-cols-2 gap-2 rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5 text-xs">
          <div>
            <dt className="text-slate-400">SKU</dt>
            <dd className="font-mono text-white">{faltante.sku}</dd>
          </div>
          <div>
            <dt className="text-slate-400">Unidades sin explicar</dt>
            <dd className="font-mono tabular-nums text-amber-300">{faltante.faltante}</dd>
          </div>
        </dl>

        <FormField
          label="Qué pasó"
          required
          hint="Obligatorio: es lo único que cierra el caso. Ej. “se contó mal el ingreso del 05/08, ya lo ajusté”."
        >
          {(field) => (
            <Textarea
              {...field}
              name="nota"
              rows={3}
              required
              minLength={3}
              maxLength={500}
              placeholder="El técnico había cargado 5 y usó 3: corregí la OT."
            />
          )}
        </FormField>

        <button
          type="submit"
          disabled={pendiente}
          className={cn(btn, "w-full bg-orange-500 text-slate-900 hover:bg-orange-400 disabled:opacity-60")}
        >
          {pendiente ? "Guardando…" : "Marcar como conciliado"}
        </button>
      </form>
    </Modal>
  );
}
