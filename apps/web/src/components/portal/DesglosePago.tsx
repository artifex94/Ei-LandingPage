import { pesos } from "@/lib/constants/servicios";

/**
 * Desglose de un pago ya emitido.
 *
 * A diferencia de `DesgloseImporte` (que muestra lo que se va a cobrar y sabe
 * si un concepto está incluido o a cotizar), esto renderiza un SNAPSHOT: los
 * `PagoItem` congelan descripción y precio al crear el pago, sufijos incluidos.
 * Por eso el texto se muestra tal cual vino y no se reinterpreta — un cambio de
 * precio posterior no puede reescribir lo que decía la boleta.
 */

export interface ItemPagoPlano {
  id: string;
  descripcion: string;
  cantidad: number;
  precio_unit: number;
  subtotal: number;
}

export function DesglosePago({
  items,
  importe,
  titulo = "Qué incluye este importe",
}: {
  items: ItemPagoPlano[];
  importe: number;
  titulo?: string;
}) {
  if (items.length === 0) return null;

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
      <p className="mb-3 text-xs font-bold uppercase tracking-widest text-slate-400">{titulo}</p>
      <ul className="space-y-2" role="list">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="min-w-0 text-slate-300">
              {item.descripcion}
              {item.cantidad > 1 && (
                <span className="text-slate-500">
                  {" "}
                  · {item.cantidad} × {pesos(item.precio_unit)}
                </span>
              )}
            </span>
            <span className="font-mono tabular-nums text-slate-200">{pesos(item.subtotal)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-white/10 pt-3">
        <span className="text-sm font-semibold text-slate-300">Total</span>
        <span className="font-mono text-base font-bold tabular-nums text-white">{pesos(importe)}</span>
      </div>
    </div>
  );
}
