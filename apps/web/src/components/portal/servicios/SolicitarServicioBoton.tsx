"use client";

import { useActionState, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import { etiquetaContratar, pesos, TEXTO_A_COTIZAR } from "@/lib/constants/servicios";
import { solicitarContratacion } from "@/lib/actions/contrataciones";

/**
 * Botón de contratación del portal. Nunca contrata de una: abre una
 * confirmación que dice el precio, desde cuándo regiría y —lo importante— que
 * el pedido lo revisa una persona antes de que empiece a cobrarse. Es lo que
 * separa "pedir" de "comprar", que es exactamente lo que hace el servidor
 * (crea una contratación SOLICITADA, no ACTIVA).
 */
export function SolicitarServicioBoton({
  codigo,
  nombre,
  precio,
  permiteCantidad,
  cuentaId,
  cuentaDescripcion,
  desde,
}: {
  codigo: string;
  nombre: string;
  /** Precio de lista. null = a cotizar. */
  precio: number | null;
  permiteCantidad: boolean;
  /** Sólo para servicios de ámbito CUENTA: dónde se instala. */
  cuentaId?: string;
  cuentaDescripcion?: string;
  /** Texto de cuándo empezaría a regir (ya formateado). */
  desde: string;
}) {
  const [abierto, setAbierto] = useState(false);
  const [estado, accion, pendiente] = useActionState(solicitarContratacion, null);

  const aCotizar = precio === null;
  const etiqueta = etiquetaContratar(!aCotizar);
  const listo = Boolean(estado?.ok);

  return (
    <>
      <button
        type="button"
        onClick={() => setAbierto(true)}
        className="portal-action portal-action-primary w-full justify-center"
      >
        {etiqueta}
        <span className="sr-only"> {nombre}</span>
      </button>

      {abierto && (
        <Modal
          open
          onClose={() => setAbierto(false)}
          size="md"
          title={listo ? "Pedido enviado" : `${etiqueta} — ${nombre}`}
          description={
            listo
              ? undefined
              : aCotizar
                ? "Este servicio se cotiza según tu caso. Pedimos que un asesor te contacte con el precio."
                : `Vas a pedir ${nombre}. Un asesor lo revisa y te confirma antes de que empiece a cobrarse.`
          }
        >
          {listo ? (
            <div className="space-y-5 text-center">
              <CheckCircle2
                className="mx-auto h-12 w-12 text-emerald-400"
                aria-hidden="true"
                strokeWidth={1.6}
              />
              <p className="text-base text-slate-200">{estado?.mensaje}</p>
              <button
                type="button"
                onClick={() => setAbierto(false)}
                className="portal-action portal-action-primary w-full justify-center"
              >
                Entendido
              </button>
            </div>
          ) : (
            <form action={accion} className="space-y-4">
              <input type="hidden" name="servicio_codigo" value={codigo} />
              {cuentaId && <input type="hidden" name="cuenta_id" value={cuentaId} />}

              {estado?.error && (
                <p
                  role="alert"
                  className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200"
                >
                  {estado.error}
                </p>
              )}

              <dl className="space-y-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-slate-400">Precio mensual</dt>
                  <dd className="font-mono font-semibold text-white">
                    {aCotizar ? <span className="text-amber-300">{TEXTO_A_COTIZAR}</span> : pesos(precio)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-slate-400">Empezaría a regir</dt>
                  <dd className="text-slate-200">{desde}</dd>
                </div>
                {cuentaDescripcion && (
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-slate-400">Instalación</dt>
                    <dd className="text-slate-200">{cuentaDescripcion}</dd>
                  </div>
                )}
              </dl>

              {permiteCantidad && (
                <FormField label="¿Cuántos necesitás?" hint="Lo podés ajustar con el asesor.">
                  {(field) => (
                    <Input {...field} name="cantidad" type="number" min={1} max={999} defaultValue={1} />
                  )}
                </FormField>
              )}
              {!permiteCantidad && <input type="hidden" name="cantidad" value={1} />}

              <p className="text-xs text-slate-400">
                No se cobra nada todavía. El pedido queda en revisión hasta que lo confirmemos.
              </p>

              <div className="flex flex-col gap-2">
                <button
                  type="submit"
                  disabled={pendiente}
                  className="portal-action portal-action-primary w-full justify-center disabled:opacity-60"
                >
                  {pendiente ? "Enviando…" : `Sí, ${etiqueta.toLowerCase()}`}
                </button>
                <button
                  type="button"
                  onClick={() => setAbierto(false)}
                  className="portal-action w-full justify-center"
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
