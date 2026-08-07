"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { Clock3, Inbox } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import { cn } from "@/lib/ui/cn";
import { ESTADO_CONTRATACION, TEXTO_A_COTIZAR, fechaCorta, pesos } from "@/lib/constants/servicios";
import { confirmarContratacion, rechazarContratacion } from "@/lib/actions/contrataciones";
import type { SolicitudFila } from "./tipos";

const btn =
  "inline-flex items-center justify-center rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors disabled:opacity-60";

/**
 * Cola de pedidos hechos desde el portal. Cada uno espera que un humano diga
 * que sí: hasta entonces la contratación existe pero no cobra
 * (`contratacionAplica` exige ACTIVA).
 */
export function ColaSolicitudes({ solicitudes }: { solicitudes: SolicitudFila[] }) {
  if (solicitudes.length === 0) {
    return (
      <EmptyState
        icon={Inbox}
        tone="success"
        eyebrow="Todo al día"
        title="No hay pedidos esperando"
        description="Cuando un cliente contrate algo desde el portal, aparece acá para confirmar."
      />
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-400">
        {solicitudes.length} pedido{solicitudes.length === 1 ? "" : "s"} esperando confirmación.
      </p>
      {solicitudes.map((solicitud) => (
        <TarjetaSolicitud key={solicitud.id} solicitud={solicitud} />
      ))}
    </div>
  );
}

function TarjetaSolicitud({ solicitud }: { solicitud: SolicitudFila }) {
  const [confirmarEstado, confirmar, confirmando] = useActionState(confirmarContratacion, null);
  const [rechazarEstado, rechazar, rechazando] = useActionState(rechazarContratacion, null);
  const [motivoAbierto, setMotivoAbierto] = useState(false);

  const estado = ESTADO_CONTRATACION.SOLICITADA;
  const error = confirmarEstado?.error ?? rechazarEstado?.error;

  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-white">
            {solicitud.servicioNombre}
            {solicitud.cantidad > 1 && (
              <span className="ml-1 text-slate-400">× {solicitud.cantidad}</span>
            )}
          </p>
          <p className="mt-0.5 text-sm text-slate-400">
            <Link
              href={`/admin/clientes/${solicitud.titularId}`}
              className="text-orange-400 transition-colors hover:text-orange-300"
            >
              {solicitud.titularNombre}
            </Link>
            {" · "}
            <Link
              href={`/admin/cuentas/${solicitud.cuentaId}`}
              className="transition-colors hover:text-white"
            >
              {solicitud.cuentaDescripcion}
            </Link>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Pedido el {fechaCorta(solicitud.solicitadaEl)} · regiría desde el{" "}
            {fechaCorta(solicitud.vigenteDesde)}
          </p>
        </div>

        <div className="flex flex-col items-end gap-1.5">
          <Badge variant={estado.variant} className="gap-1">
            <Clock3 className="h-3 w-3" aria-hidden="true" strokeWidth={2.4} />
            {estado.etiqueta}
          </Badge>
          <span className="text-sm font-mono tabular-nums text-slate-300">
            {solicitud.precioLista === null ? (
              <span className="text-amber-300">{TEXTO_A_COTIZAR}</span>
            ) : (
              pesos(solicitud.precioLista)
            )}
          </span>
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3 border-t border-slate-700 pt-4">
        <form action={confirmar} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="id" value={solicitud.id} />
          {solicitud.aCotizar ? (
            <div className="w-40">
              <FormField label="Precio pactado" required>
                {(field) => (
                  <Input
                    {...field}
                    name="precio_pactado"
                    type="number"
                    min={0}
                    step={100}
                    required
                    placeholder="0"
                  />
                )}
              </FormField>
            </div>
          ) : (
            <input type="hidden" name="precio_pactado" value="" />
          )}
          <button
            type="submit"
            disabled={confirmando}
            className={cn(btn, "bg-emerald-700 text-white hover:bg-emerald-600")}
          >
            {confirmando ? "Confirmando…" : "Confirmar"}
            <span className="sr-only"> {solicitud.servicioNombre}</span>
          </button>
        </form>

        {motivoAbierto ? (
          <form action={rechazar} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="id" value={solicitud.id} />
            <div className="w-56">
              <FormField label="Motivo del rechazo">
                {(field) => (
                  <Input {...field} name="motivo" maxLength={500} placeholder="Opcional" autoFocus />
                )}
              </FormField>
            </div>
            <button
              type="submit"
              disabled={rechazando}
              className={cn(btn, "bg-red-800 text-white hover:bg-red-700")}
            >
              {rechazando ? "Rechazando…" : "Confirmar rechazo"}
            </button>
            <button
              type="button"
              onClick={() => setMotivoAbierto(false)}
              className={cn(btn, "text-slate-400 hover:text-white")}
            >
              Cancelar
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setMotivoAbierto(true)}
            className={cn(btn, "bg-red-900/60 text-red-200 hover:bg-red-900")}
          >
            Rechazar<span className="sr-only"> {solicitud.servicioNombre}</span>
          </button>
        )}
      </div>

      {solicitud.aCotizar && (
        <p className="mt-3 text-xs text-amber-300/90">
          Este servicio no tiene precio de lista: sin precio pactado no se puede confirmar, porque se
          activaría sumando $0 al abono.
        </p>
      )}
    </Card>
  );
}
