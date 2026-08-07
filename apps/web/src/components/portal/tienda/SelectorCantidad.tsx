"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Minus, Plus, ShoppingCart } from "lucide-react";
import { pesos } from "@/lib/constants/servicios";
import { topeDeRenglon } from "@/lib/tienda/carrito-limites";
import type { ProductoVitrina } from "@/lib/tienda/vitrina";
import { useCarrito } from "./carrito";

/**
 * Selector de cantidad + agregar, para la ficha del producto.
 *
 * El tope NO es el disponible de la ficha sino el que deja el resto del
 * carrito: un kit y sus partes salen del mismo estante (ver
 * src/lib/tienda/carrito-limites.ts). No reemplaza la validación del servidor
 * —la reserva se resuelve contra la base, con un UPDATE condicional— pero evita
 * que el cliente arme un carrito que ya se sabe que va a fallar. Los botones
 * son de 44px porque acá se toca con el pulgar.
 */
export function SelectorCantidad({
  productoId,
  nombre,
  catalogo,
  precio,
}: {
  productoId: string;
  nombre: string;
  /** Vitrina completa: sin las recetas no se sabe qué comparte estante. */
  catalogo: ProductoVitrina[];
  precio: number;
}) {
  const { items, agregar } = useCarrito();
  const [cantidad, setCantidad] = useState(1);
  const [confirmado, setConfirmado] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const enCarrito = items.find((i) => i.productoId === productoId)?.cantidad ?? 0;
  const { tope: maximo, limitadoPor } = useMemo(
    () => topeDeRenglon(productoId, items, catalogo),
    [productoId, items, catalogo],
  );
  const margen = Math.max(0, maximo - enCarrito);
  const tope = Math.min(cantidad, margen);

  function alAgregar() {
    if (margen <= 0) return;
    agregar(productoId, tope, maximo);
    setConfirmado(true);
    setCantidad(1);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setConfirmado(false), 2500);
  }

  return (
    <div className="portal-panel space-y-4 p-5">
      <div className="flex items-center justify-between gap-3">
        <span id="cantidad-label" className="text-sm font-medium text-slate-200">
          ¿Cuántos querés?
        </span>

        <div className="flex items-center gap-2" role="group" aria-labelledby="cantidad-label">
          <button
            type="button"
            onClick={() => setCantidad((c) => Math.max(1, c - 1))}
            disabled={cantidad <= 1}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-600 text-slate-200 transition-colors hover:bg-slate-700 disabled:opacity-50"
          >
            <Minus className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Restar una unidad</span>
          </button>

          <output
            aria-live="polite"
            className="min-w-[3rem] text-center font-mono text-lg tabular-nums text-white"
          >
            {cantidad}
          </output>

          <button
            type="button"
            onClick={() => setCantidad((c) => Math.min(margen || 1, c + 1))}
            disabled={cantidad >= margen}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-600 text-slate-200 transition-colors hover:bg-slate-700 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Sumar una unidad</span>
          </button>
        </div>
      </div>

      <div className="flex items-baseline justify-between gap-3 border-t border-slate-700 pt-4">
        <span className="text-sm text-slate-300">Subtotal</span>
        <span className="font-mono text-xl font-bold tabular-nums text-white">
          {pesos(precio * Math.max(1, tope))}
        </span>
      </div>

      <button
        type="button"
        onClick={alAgregar}
        disabled={margen <= 0}
        className="portal-action portal-action-primary w-full disabled:opacity-60"
      >
        {confirmado ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <ShoppingCart className="h-4 w-4" aria-hidden="true" />
        )}
        {confirmado ? "Agregado al carrito" : "Agregar al carrito"}
        <span className="sr-only"> — {nombre}</span>
      </button>

      <p aria-live="polite" className="min-h-[1.25rem] text-center text-xs text-slate-400">
        {margen <= 0
          ? limitadoPor.length > 0
            ? `No podés sumar más: lo que hay de ${limitadoPor.join(" y ")} ya está tomado por el resto de tu carrito.`
            : `Ya tenés las ${maximo} unidad(es) disponibles en el carrito.`
          : enCarrito > 0
            ? `Tenés ${enCarrito} en el carrito. Podés sumar hasta ${margen} más.`
            : ""}
      </p>
    </div>
  );
}
