"use client";

import { useSyncExternalStore } from "react";
import { Clock } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { minutosRestantesReserva } from "@/lib/pedidos/reserva";

/**
 * Cuenta regresiva de la reserva de stock de un pedido sin pagar.
 *
 * Existe porque la reserva es una promesa con fecha de vencimiento y el cliente
 * tiene derecho a saberlo ANTES de irse a buscar la tarjeta. Sin este aviso, un
 * pedido que se cae solo parece un error del sistema.
 *
 * El reloj es un STORE EXTERNO (`useSyncExternalStore`) y no un `useState` con
 * un `setState` dentro de un efecto: el tiempo es, literalmente, un sistema
 * externo a React. Además resuelve solo el problema de hidratación — el
 * servidor renderiza con `getServerSnapshot` (que no sabe la hora del cliente) y
 * el navegador toma el reloj real recién después, sin que los dos HTML difieran.
 *
 * El snapshot se REDONDEA al intervalo de refresco porque `useSyncExternalStore`
 * exige que `getSnapshot` devuelva el mismo valor mientras nada cambió: con
 * `Date.now()` crudo, cada render daría un número distinto y React entraría en
 * un bucle.
 *
 * Triple canal: color + ícono + texto. El texto dice siempre cuánto queda, así
 * que quien no distingue el ámbar del gris igual entiende la urgencia.
 */

const REFRESCO_MS = 30_000;

function suscribirReloj(cb: () => void) {
  const id = setInterval(cb, REFRESCO_MS);
  return () => clearInterval(id);
}

function ahoraRedondeado(): number {
  return Math.floor(Date.now() / REFRESCO_MS) * REFRESCO_MS;
}

/** En el servidor no hay cuenta regresiva: no se conoce el reloj de quien mira. */
function sinReloj(): number | null {
  return null;
}

export function ReservaRegresiva({
  reservaExpira,
  className,
}: {
  /** ISO-8601, o null si el pedido ya no reserva nada. */
  reservaExpira: string | null;
  className?: string;
}) {
  const ahoraMs = useSyncExternalStore(suscribirReloj, ahoraRedondeado, sinReloj);

  if (ahoraMs === null) return null;
  const minutos = minutosRestantesReserva(reservaExpira, new Date(ahoraMs));
  if (minutos === null) return null;

  const vencida = minutos <= 0;
  const urgente = !vencida && minutos <= 10;

  const texto = vencida
    ? "La reserva venció: la mercadería volvió a la tienda."
    : minutos < 60
      ? `Te guardamos la mercadería ${minutos} minuto${minutos === 1 ? "" : "s"} más.`
      : `Te guardamos la mercadería ${Math.floor(minutos / 60)} hora${Math.floor(minutos / 60) === 1 ? "" : "s"} más.`;

  return (
    <p
      role="status"
      className={cn(
        "flex items-center gap-2 rounded-lg border px-3 py-2 text-sm",
        vencida
          ? "border-slate-600 bg-slate-800/60 text-slate-200"
          : urgente
            ? "border-amber-600/70 bg-amber-950/40 text-amber-100"
            : "border-slate-700 bg-slate-900/60 text-slate-200",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          vencida ? "bg-slate-400" : urgente ? "bg-amber-400" : "bg-emerald-400",
        )}
      />
      <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{texto}</span>
    </p>
  );
}
