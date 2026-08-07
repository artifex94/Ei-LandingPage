"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ShoppingCart } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { useCarrito } from "./carrito";

/**
 * Botón "Agregar al carrito" de una tarjeta de la vitrina.
 *
 * Confirma en el propio botón ("Agregado ✓") en vez de con un toast global: el
 * cliente está mirando ESA tarjeta y el feedback tiene que aparecer donde está
 * su atención. `aria-live="polite"` hace que el lector de pantalla lo anuncie
 * sin interrumpir.
 *
 * Cuando ya no quedan unidades libres el botón se deshabilita con un texto
 * explícito: deshabilitar sin decir por qué deja al cliente probando de nuevo.
 */
export function AgregarAlCarrito({
  productoId,
  nombre,
  disponible,
  className,
}: {
  productoId: string;
  nombre: string;
  disponible: number;
  className?: string;
}) {
  const { items, agregar } = useCarrito();
  const [confirmado, setConfirmado] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const enCarrito = items.find((i) => i.productoId === productoId)?.cantidad ?? 0;
  const sinMargen = enCarrito >= disponible;

  function alAgregar() {
    agregar(productoId, 1, disponible);
    setConfirmado(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setConfirmado(false), 2000);
  }

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <button
        type="button"
        onClick={alAgregar}
        disabled={sinMargen}
        className={cn(
          "portal-action w-full",
          sinMargen ? "opacity-60" : "portal-action-primary",
        )}
      >
        {confirmado ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <ShoppingCart className="h-4 w-4" aria-hidden="true" />
        )}
        {confirmado ? "Agregado" : "Agregar"}
        <span className="sr-only"> {nombre} al carrito</span>
      </button>

      <p aria-live="polite" className="min-h-[1rem] text-xs text-slate-400">
        {sinMargen
          ? `Ya tenés las ${disponible} unidad(es) disponibles en el carrito.`
          : enCarrito > 0
            ? `${enCarrito} en tu carrito`
            : ""}
      </p>
    </div>
  );
}
