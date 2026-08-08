"use client";

import { Badge } from "@/components/ui/Badge";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { FileSpreadsheet } from "lucide-react";
import { cuentas, pesos } from "@/lib/padron/presentacion";
import type { CasoPadron } from "@/lib/padron/vista";

/**
 * Las líneas del export que sostienen el conteo de un contacto.
 *
 * Es la respuesta a "¿por qué decís que tiene 3 cuentas?", y por eso muestra
 * TAMBIÉN las líneas que no se contaron —deuda de meses anteriores, ventas
 * sueltas— marcadas como tales. Enseñar sólo las tres que suman deja al que
 * mira sin poder verificar que no falta ninguna.
 */
export function DetalleFilas({
  caso,
  periodoLargo,
  onClose,
}: {
  caso: CasoPadron;
  periodoLargo: string;
  onClose: () => void;
}) {
  const columnas: Column<CasoPadron["filas"][number]>[] = [
    { id: "fecha", header: "Fecha", cell: (f) => <span className="tabular-nums">{f.fecha}</span> },
    {
      id: "concepto",
      header: "Concepto",
      cell: (f) => (
        <div className="min-w-0">
          <p className="text-slate-200">{f.producto}</p>
          {f.descripcion && <p className="text-xs text-slate-400 mt-0.5">{f.descripcion}</p>}
        </div>
      ),
    },
    {
      id: "cantidad",
      header: "Cant.",
      align: "right",
      cell: (f) => <span className="tabular-nums text-slate-200">{f.cantidad}</span>,
    },
    {
      id: "importe",
      header: "Importe",
      align: "right",
      cell: (f) => <span className="tabular-nums text-slate-200">{pesos(f.importe)}</span>,
    },
    {
      id: "cuenta",
      header: "¿Suma?",
      align: "right",
      cell: (f) =>
        f.cuentaEnPeriodo ? (
          <Badge variant="success">Suma</Badge>
        ) : (
          <Badge variant="neutral">No suma</Badge>
        ),
    },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={caso.contacto}
      description={
        <>
          Líneas del export de Treinta. Las marcadas <strong className="text-slate-300">Suma</strong> son las que
          cuentan como abono de {periodoLargo}: son {cuentas(caso.cuentasEnTreinta)} por{" "}
          {pesos(caso.importeEnTreinta)}. Las otras son deuda de meses anteriores o ventas sueltas.
        </>
      }
    >
      <DataTable
        columns={columnas}
        rows={caso.filas}
        keyExtractor={(f) => String(f.fila)}
        caption={`Líneas del export de Treinta correspondientes a ${caso.contacto}`}
        emptyState={
          <EmptyState
            icon={FileSpreadsheet}
            title="Sin líneas guardadas"
            description="Este contacto no tiene ninguna línea en la última planilla importada."
          />
        }
        renderCard={(f) => (
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-slate-200">{f.producto}</p>
                <p className="text-xs text-slate-400 tabular-nums mt-0.5">
                  {f.fecha} · {f.cantidad} × {pesos(f.importe)}
                </p>
                {f.descripcion && <p className="text-xs text-slate-400 mt-1">{f.descripcion}</p>}
              </div>
              {f.cuentaEnPeriodo ? <Badge variant="success">Suma</Badge> : <Badge variant="neutral">No suma</Badge>}
            </div>
          </div>
        )}
      />
    </Modal>
  );
}

export default DetalleFilas;
