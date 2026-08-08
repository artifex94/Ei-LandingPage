"use client";

import { AlertTriangle, FileSpreadsheet, Upload } from "lucide-react";
import Card from "@/components/ui/Card";
import type { ImportacionVista } from "@/lib/padron/vista";

/**
 * De dónde sale lo que se está mirando, y la advertencia que cambia cómo se
 * lee TODO lo demás.
 *
 * El aviso de que la planilla es de DEUDAS no es una nota al pie: sin él,
 * "este cliente no está en Treinta" se lee como "este cliente no existe" y el
 * final del camino es dar de baja a alguien que paga puntual. Por eso va
 * arriba, con el mismo peso visual que el título, y no escondido en un tooltip.
 */
export function EncabezadoPadron({
  importacion,
  onSubir,
}: {
  importacion: ImportacionVista | null;
  onSubir: () => void;
}) {
  return (
    <header className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-white">Conciliación del padrón</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Cruza lo que Treinta factura contra los clientes del portal, y te deja decidir quién es quién. Tus
            decisiones quedan guardadas: el sistema no vuelve a preguntar lo mismo el mes que viene.
          </p>
        </div>

        <button
          type="button"
          onClick={onSubir}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-tactical-600/70 bg-tactical-500 px-4 py-2 text-sm font-bold text-slate-900 transition-colors hover:bg-tactical-400"
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          Subir planilla de Treinta
        </button>
      </div>

      <div
        role="note"
        className="flex gap-3 rounded-xl border border-amber-700/60 bg-amber-950/30 px-4 py-3"
      >
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
        <div className="min-w-0 text-sm text-amber-100">
          <p className="font-semibold">Esta planilla es de DEUDAS, no de facturación.</p>
          <p className="mt-1 text-amber-200/90">
            El cliente que ya pagó el mes NO figura en el archivo. Que un titular del portal no aparezca en
            Treinta no prueba que no se le facture: lo más probable es que haya pagado.{" "}
            <strong className="text-amber-100">No des de baja a nadie por no encontrarlo acá.</strong>
          </p>
        </div>
      </div>

      {importacion && (
        <Card muted className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <span className="inline-flex min-w-0 items-center gap-2 text-slate-300">
              <FileSpreadsheet className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span className="truncate font-medium" title={importacion.archivo}>
                {importacion.archivo}
              </span>
            </span>
            <span className="text-slate-400">
              Mes auditado: <span className="font-semibold text-slate-200">{importacion.periodoLargo}</span>
            </span>
            <span className="text-slate-400">
              {importacion.filas} líneas leídas
            </span>
            <span className="text-slate-400">
              Subida por <span className="text-slate-200">{importacion.importadoPor}</span> el{" "}
              <span className="tabular-nums text-slate-200">{importacion.importadoEl}</span>
            </span>
          </div>
        </Card>
      )}
    </header>
  );
}

export default EncabezadoPadron;
