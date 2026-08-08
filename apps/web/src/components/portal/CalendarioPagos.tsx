"use client";

import { useState } from "react";
import type { EstadoPago } from "@/generated/prisma/client";
import { Badge, type BadgeVariant } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { PagoModal } from "./PagoModal";
import { DesglosePago, type ItemPagoPlano } from "./DesglosePago";

// ── Tipos ──────────────────────────────────────────────────────────────────────

export interface PagoPlano {
  id: string;
  cuenta_id: string;
  mes: number;
  anio: number;
  importe: number;
  estado: EstadoPago;
  metodo: string | null;
  ref_externa: string | null;
  acreditado_en: Date | string | null;
  registrado_por: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  /**
   * Desglose congelado del importe. Opcional a propósito: los pagos previos al
   * catálogo no tienen ítems y se siguen mostrando como siempre, con el importe
   * solo. Quien construya un `PagoPlano` sin desglose no rompe nada.
   */
  items?: ItemPagoPlano[];
}

interface Props {
  pagos: PagoPlano[];
  anio: number;
  cuentaId: string;
}

// ── Constantes ─────────────────────────────────────────────────────────────────

const MESES = [
  "Enero","Febrero","Marzo","Abril","Mayo","Junio",
  "Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre",
];

const ESTADO_CONFIG: Record<EstadoPago | "SIN_DATOS", {
  variant: BadgeVariant; icono: string; etiqueta: string; esAccionable: boolean;
}> = {
  VENCIDO:    { variant: "danger",  icono: "⚠", etiqueta: "DEUDA",      esAccionable: true  },
  PENDIENTE:  { variant: "warning", icono: "○", etiqueta: "PENDIENTE",  esAccionable: true  },
  PROCESANDO: { variant: "info",    icono: "↻", etiqueta: "PROCESANDO", esAccionable: false },
  PAGADO:     { variant: "success", icono: "✓", etiqueta: "ABONADO",    esAccionable: false },
  SIN_DATOS:  { variant: "neutral", icono: "",  etiqueta: "—",          esAccionable: false },
};

// ── Componente principal ───────────────────────────────────────────────────────

export function CalendarioPagos({ pagos, anio, cuentaId }: Props) {
  const [pagoSeleccionado, setPagoSeleccionado] = useState<{
    mes: number; pago: PagoPlano | null;
  } | null>(null);
  const [detalle, setDetalle] = useState<{ mes: number; pago: PagoPlano } | null>(null);

  const pagosPorMes = new Map(pagos.map((p) => [p.mes, p]));

  return (
    <>
      {/* ── Grilla de meses ── */}
      <div
        className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4"
        role="list"
        aria-label={`Calendario de pagos del año ${anio}`}
      >
        {MESES.map((nombreMes, idx) => {
          const numMes  = idx + 1;
          const pago    = pagosPorMes.get(numMes);
          const estado  = (pago?.estado ?? "SIN_DATOS") as EstadoPago | "SIN_DATOS";
          const cfg     = ESTADO_CONFIG[estado];
          const importeStr = pago?.importe
            ? `$${Number(pago.importe).toLocaleString("es-AR")}`
            : "";

          const ariaCard = [`${nombreMes} ${anio}: ${cfg.etiqueta}`, importeStr]
            .filter(Boolean)
            .join(". ");

          // ── Tarjeta de mes ──
          return (
            <div
              key={numMes}
              role="listitem"
              aria-label={ariaCard}
              className="portal-panel flex flex-col overflow-hidden"
            >
              <div className="flex items-center justify-between px-3 pt-2.5 pb-1 gap-1">
                <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-slate-400">
                  {nombreMes.slice(0, 3)}
                </span>
                <Badge variant={cfg.variant}>
                  {cfg.icono && (
                    <span
                      className={`leading-none mr-0.5${estado === "PROCESANDO" ? " inline-block animate-spin" : ""}`}
                      aria-hidden="true"
                    >
                      {cfg.icono}
                    </span>
                  )}
                  {cfg.etiqueta}
                </Badge>
              </div>

              {/* Importe */}
              <span className="text-sm font-mono tabular-nums text-slate-300 px-3 pb-3 leading-none min-h-[14px]">
                {importeStr || " "}
              </span>

              {/* Botón de pago (solo meses accionables) */}
              {cfg.esAccionable && pago && (
                <button
                  onClick={() => setPagoSeleccionado({ mes: numMes, pago })}
                  className="mt-auto w-full border-t border-tactical-600/60 bg-tactical-500 py-2.5 text-center text-sm font-semibold text-slate-950 transition-colors hover:bg-tactical-400"
                  aria-label={`Pagar ${nombreMes} — ${importeStr}`}
                >
                  Pagar
                </button>
              )}

              {/* Desglose de los meses que ya no se pueden pagar (abonados o en
                  proceso): el modal de pago no está para ellos, pero el detalle
                  de qué compone el importe sí tiene que estar. */}
              {!cfg.esAccionable && pago && (pago.items?.length ?? 0) > 0 && (
                <button
                  onClick={() => setDetalle({ mes: numMes, pago })}
                  className="mt-auto min-h-[44px] w-full border-t border-white/10 px-3 text-center text-xs font-semibold text-slate-300 transition-colors hover:bg-white/[0.06] hover:text-white"
                  aria-label={`Ver el detalle de ${nombreMes} — ${importeStr}`}
                >
                  Ver detalle
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Modal de pago */}
      {pagoSeleccionado?.pago && (
        <PagoModal
          pago={pagoSeleccionado.pago}
          cuentaId={cuentaId}
          nombreMes={MESES[pagoSeleccionado.mes - 1]}
          onClose={() => setPagoSeleccionado(null)}
        />
      )}

      {/* Detalle de un mes ya cerrado */}
      {detalle && (
        <Modal
          open
          onClose={() => setDetalle(null)}
          size="md"
          title={`${MESES[detalle.mes - 1]} ${anio}`}
          description="Detalle de lo que se cobró en este período."
        >
          <DesglosePago items={detalle.pago.items ?? []} importe={Number(detalle.pago.importe)} />
        </Modal>
      )}
    </>
  );
}
