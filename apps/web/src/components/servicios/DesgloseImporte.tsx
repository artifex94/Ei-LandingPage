import { Badge } from "@/components/ui/Badge";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { SUFIJO_A_COTIZAR, SUFIJO_INCLUIDO } from "@/lib/tarifario";
import { pesos } from "@/lib/constants/servicios";
import type { LineaResumen } from "@/lib/servicios/resumen";

/**
 * Desglose del importe mensual: una fila por concepto, más el total.
 *
 * Sin "use client" a propósito: lo usan tanto el back office (dentro de
 * componentes cliente) como las páginas del portal (Server Components).
 *
 * Las descripciones ya vienen con su sufijo del tarifario ("(incluido)",
 * "(a cotizar)"), así que ese texto NO se repite en el badge: el badge agrega
 * el color y el icono que la descripción sola no tiene, y el significado
 * completo sigue estando en el texto para quien no ve el color.
 */

export type LineaDesglose = Pick<
  LineaResumen,
  | "servicio_codigo"
  | "descripcion"
  | "cantidad"
  | "precio_unit"
  | "subtotal"
  | "aCotizar"
  | "incluido"
  | "cuentaId"
  | "cuentaDescripcion"
>;

function EtiquetaLinea({ linea }: { linea: LineaDesglose }) {
  if (linea.aCotizar) {
    return (
      <Badge variant="warning" className="gap-1">
        <span aria-hidden="true">◷</span>
        Falta cotizar
      </Badge>
    );
  }
  if (linea.incluido) {
    return (
      <Badge variant="info" className="gap-1">
        <span aria-hidden="true">✓</span>
        Sin cargo
      </Badge>
    );
  }
  return null;
}

/** Nombre sin el sufijo del tarifario: en la UI el matiz lo lleva el badge. */
function nombreLimpio(descripcion: string): string {
  return descripcion.replace(SUFIJO_INCLUIDO, "").replace(SUFIJO_A_COTIZAR, "");
}

export function DesgloseImporte({
  lineas,
  total,
  caption,
  etiquetaTotal = "Total mensual",
}: {
  lineas: LineaDesglose[];
  total: number;
  caption: string;
  etiquetaTotal?: string;
}) {
  // El abono de cada instalación produce una línea IDÉNTICA en descripción y en
  // código (`conceptoLegacy` no tiene servicio y el ABONO_BASE migrado tiene
  // siempre el mismo nombre del catálogo). Cuando el desglose junta líneas de
  // varias cuentas —el total de /portal/servicios— hay que decir de cuál es
  // cada una: si no, un titular con 9 instalaciones lee nueve filas iguales.
  const variasInstalaciones = new Set(lineas.map((l) => l.cuentaId)).size > 1;

  const columnas: Column<LineaDesglose>[] = [
    {
      id: "concepto",
      header: "Concepto",
      cell: (l) => (
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-slate-200">{nombreLimpio(l.descripcion)}</span>
            <EtiquetaLinea linea={l} />
          </div>
          {variasInstalaciones && (
            <span className="block text-xs text-slate-500">{l.cuentaDescripcion}</span>
          )}
        </div>
      ),
    },
    {
      id: "cantidad",
      header: "Cant.",
      align: "right",
      cell: (l) => <span className="font-mono tabular-nums text-slate-400">{l.cantidad}</span>,
    },
    {
      id: "unitario",
      header: "Precio unitario",
      align: "right",
      cell: (l) => (
        <span className="font-mono tabular-nums text-slate-400">{pesos(l.precio_unit)}</span>
      ),
    },
    {
      id: "subtotal",
      header: "Subtotal",
      align: "right",
      cell: (l) => (
        <span className="font-mono tabular-nums font-semibold text-white">{pesos(l.subtotal)}</span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <DataTable
        columns={columnas}
        rows={lineas}
        keyExtractor={(l) => `${l.cuentaId}-${l.servicio_codigo ?? "abono"}-${l.descripcion}`}
        caption={caption}
        renderCard={(l) => (
          <div className="rounded-xl border border-slate-700 bg-slate-900/60 p-3">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-200">{nombreLimpio(l.descripcion)}</span>
              <EtiquetaLinea linea={l} />
            </div>
            {variasInstalaciones && (
              <p className="mb-1 text-xs text-slate-500">{l.cuentaDescripcion}</p>
            )}
            <p className="font-mono text-sm tabular-nums text-slate-400">
              {l.cantidad} × {pesos(l.precio_unit)} ={" "}
              <span className="font-semibold text-white">{pesos(l.subtotal)}</span>
            </p>
          </div>
        )}
      />

      <div className="flex items-baseline justify-between gap-4 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-3">
        <span className="text-sm font-semibold text-slate-300">{etiquetaTotal}</span>
        <span className="font-mono text-xl font-bold tabular-nums text-white">{pesos(total)}</span>
      </div>
    </div>
  );
}
