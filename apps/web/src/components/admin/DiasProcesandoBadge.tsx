import { Clock, AlertTriangle, type LucideIcon } from "lucide-react";

/**
 * Cuántos días lleva un pago PROCESANDO en la bandeja "transferencias a
 * verificar" (H2). Triple canal (color + icono + texto) — mismo patrón que
 * PROGRESO_OT en portal/solicitudes: superado el límite de verificación
 * (DIAS_VENCE_AVISO_TRANSFERENCIA) el badge escala a alerta, anticipando que
 * el barrido diario lo va a revertir.
 */

const NIVEL_PROCESANDO: Record<"en_plazo" | "excedido", { icon: LucideIcon; cls: string }> = {
  en_plazo: { icon: Clock, cls: "text-sky-300 bg-sky-900/40 border-sky-700/50" },
  excedido: { icon: AlertTriangle, cls: "text-red-300 bg-red-900/40 border-red-700/50" },
};

interface Props {
  /** Días en verificación, calculados en el server (ver diasEnProcesando). */
  dias: number;
  /** Días de verificación permitidos (DIAS_VENCE_AVISO_TRANSFERENCIA). */
  limite: number;
}

export function DiasProcesandoBadge({ dias, limite }: Props) {
  const excedido = dias >= limite;
  const cfg = NIVEL_PROCESANDO[excedido ? "excedido" : "en_plazo"];
  const Icon = cfg.icon;

  const etiqueta =
    dias === 0 ? "Avisada hoy" : dias === 1 ? "Hace 1 día" : `Hace ${dias} días`;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${cfg.cls}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {excedido ? `${etiqueta} — venció el plazo de ${limite} días` : etiqueta}
    </span>
  );
}
