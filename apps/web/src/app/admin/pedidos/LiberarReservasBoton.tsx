"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PackageOpen } from "lucide-react";
import { liberarReservasVencidas } from "@/lib/actions/pedidos";

/**
 * Escape hatch manual del barrido de reservas.
 *
 * La lógica ya existía y sólo la llamaba el cron DIARIO, así que un pedido
 * abandonado congelaba mercadería hasta la corrida siguiente. La tienda ahora
 * libera lo vencido de forma oportunista al armar un pedido nuevo, pero eso no
 * alcanza cuando el producto ni siquiera se lista (la vitrina filtra por
 * disponible): este botón le da al operador la forma de destrabar el depósito en
 * el momento, sin esperar al cron ni cancelar pedido por pedido a mano.
 */
export function LiberarReservasBoton() {
  const router = useRouter();
  const [mensaje, setMensaje] = useState("");
  const [isPending, startTransition] = useTransition();

  function liberar() {
    setMensaje("");
    startTransition(async () => {
      const resultado = await liberarReservasVencidas();
      setMensaje(
        resultado.liberados === 0
          ? "No había reservas vencidas: todo lo apartado sigue en plazo."
          : `Se liberaron ${resultado.liberados} pedido(s) vencido(s) y volvieron ${resultado.unidades} unidad(es) a la tienda.`,
      );
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center">
      <button
        type="button"
        onClick={liberar}
        disabled={isPending}
        className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-600 px-4 py-2.5 text-sm font-semibold text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-700/60 hover:text-white disabled:opacity-60"
      >
        <PackageOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
        {isPending ? "Liberando…" : "Liberar reservas vencidas"}
      </button>
      {mensaje && (
        <p role="status" className="text-sm text-slate-300">
          {mensaje}
        </p>
      )}
    </div>
  );
}
