"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Textarea from "@/components/ui/Textarea";
import { cancelarPedido } from "@/lib/actions/pedidos";
import { cn } from "@/lib/ui/cn";

/**
 * Cancelación de un pedido, con motivo obligatorio.
 *
 * Sirve tanto al cliente (sus pedidos sin pagar) como al operador (cualquiera
 * que no esté completado): la Server Action resuelve sola quién llama y qué le
 * está permitido, así que el botón no necesita saberlo — y no puede
 * equivocarse. El motivo es obligatorio en los dos casos: una cancelación sin
 * explicación deja mercadería moviéndose en el depósito sin que nadie pueda
 * reconstruir por qué.
 *
 * Vive en `components/tienda/` (y no en `components/portal/tienda/`) porque lo
 * usan las DOS audiencias, y las clases son Tailwind explícitas en vez de las
 * utilidades `portal-*`: esas viven en `portal.css`, que sólo se carga bajo
 * /portal, y el botón se vería sin estilo del lado del admin.
 */

const BASE_BOTON =
  "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-600 px-4 py-2.5 text-sm font-semibold text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-700/60 hover:text-white";

export function CancelarPedidoBoton({
  pedidoId,
  numero,
  variante = "cliente",
  className,
}: {
  pedidoId: string;
  numero: number;
  /** Cambia sólo el texto explicativo: el permiso lo decide el servidor. */
  variante?: "cliente" | "operador";
  className?: string;
}) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  function confirmar() {
    setError("");
    startTransition(async () => {
      const resultado = await cancelarPedido(pedidoId, motivo);
      if ("error" in resultado) {
        setError(resultado.error);
        return;
      }
      setAbierto(false);
      setMotivo("");
      router.refresh();
    });
  }

  return (
    <>
      <button type="button" onClick={() => setAbierto(true)} className={cn(BASE_BOTON, className)}>
        Cancelar pedido
        <span className="sr-only"> #{numero}</span>
      </button>

      {abierto && (
        <Modal
          open
          onClose={() => setAbierto(false)}
          title={`Cancelar el pedido #${numero}`}
          description={
            variante === "cliente"
              ? "Si lo cancelás, la mercadería vuelve a la tienda y queda disponible para otros clientes."
              : "La mercadería vuelve al depósito. Si el pedido ya estaba pagado, se registra una devolución en el kardex."
          }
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

            <FormField
              label="¿Por qué lo cancelás?"
              required
              hint="Queda registrado junto al pedido."
            >
              {(field) => (
                <Textarea
                  {...field}
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  rows={3}
                  minLength={3}
                  maxLength={500}
                  placeholder={
                    variante === "cliente"
                      ? "Me equivoqué de producto"
                      : "El cliente pidió cancelarlo por teléfono"
                  }
                />
              )}
            </FormField>

            <div className="flex flex-col gap-2 sm:flex-row-reverse">
              <button
                type="button"
                onClick={confirmar}
                disabled={isPending || motivo.trim().length < 3}
                className={cn(
                  BASE_BOTON,
                  "w-full border-red-800/70 bg-red-900/40 text-red-100 hover:bg-red-900/70 hover:text-white disabled:opacity-60 sm:w-auto",
                )}
              >
                {isPending ? "Cancelando…" : "Sí, cancelar"}
              </button>
              <button
                type="button"
                onClick={() => setAbierto(false)}
                disabled={isPending}
                className={cn(BASE_BOTON, "w-full disabled:opacity-60 sm:w-auto")}
              >
                Volver
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
