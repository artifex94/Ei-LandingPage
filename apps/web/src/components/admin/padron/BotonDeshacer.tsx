"use client";

import { useActionState, useEffect } from "react";
import { Undo2 } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { deshacerDecision } from "@/app/admin/padron/actions";
import type { EstadoAccionPadron } from "@/lib/padron/tipos";

/**
 * La salida de emergencia: devolver un contacto a la cola.
 *
 * Va en CADA decisión tomada y no escondido en un menú. Una decisión guardada
 * gana sobre cualquier señal del matcheo, así que si se vinculó al cliente
 * equivocado el sistema deja de ofrecer al correcto — sin este botón el error
 * es para siempre.
 */
export function BotonDeshacer({ vinculoId, contacto }: { vinculoId: string; contacto: string }) {
  const [estado, deshacer, enviando] = useActionState<EstadoAccionPadron | null, FormData>(
    deshacerDecision,
    null,
  );
  const toast = useToast();

  useEffect(() => {
    if (estado?.ok) toast({ title: "Decisión deshecha", description: estado.ok });
    if (estado?.error) toast({ variant: "error", title: "No se pudo deshacer", description: estado.error });
  }, [estado, toast]);

  return (
    <form action={deshacer}>
      <input type="hidden" name="vinculo_id" value={vinculoId} />
      <button
        type="submit"
        disabled={enviando}
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800/60 px-3 py-2 text-xs font-semibold text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-50"
      >
        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
        {enviando ? "Deshaciendo…" : "Deshacer"}
        <span className="sr-only"> la decisión sobre {contacto}</span>
      </button>
    </form>
  );
}

export default BotonDeshacer;
