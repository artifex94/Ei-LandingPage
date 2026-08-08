/**
 * Armado del aviso de morosidad del cierre mensual — lógica PURA (sin Prisma ni
 * Twilio: acá se decide QUÉ decir y A QUIÉN, el cron solo ejecuta).
 *
 * Decide una sola cosa, y la decide en un solo lugar: si a este titular
 * corresponde mandarle un aviso de morosidad y, si corresponde, con qué
 * números y qué líneas. Devuelve `null` cuando NO corresponde — y el cron, ante
 * un `null`, no envía nada ni registra `NotificacionCliente`.
 *
 * El criterio de qué es deuda es el compartido (`deuda-vencida.ts`), el mismo
 * que usan las vistas de tesorería, morosidad y el hub de mensajería: período
 * ya cerrado Y monto > 0. Contra un cliente real, un falso positivo —acusar de
 * moroso a alguien que está al día— cuesta mucho más caro que un falso
 * negativo, así que ante la duda no se notifica.
 *
 * El filtro por monto se aplica PAGO POR PAGO, no sobre el total del titular.
 * Aplicarlo solo al total dejaba pasar el caso mixto: un titular con una cuenta
 * bonificada (cuotas de $0 que vencen todos los meses) más una cuenta que sí
 * debe $15.000 de mayo recibía "$15.000 · enero, febrero, marzo, abril, mayo" —
 * cuatro meses que no adeuda— y una línea "• Depósito bonificado: enero 2026
 * (VENCIDO)". La pantalla de /admin/morosidad, que sí filtra por monto, no
 * listaba nada de eso: el WhatsApp automático y la pantalla se contradecían.
 */

import { soloDeudaCobrable, type Periodo } from "./deuda-vencida";

const MESES_ES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

/** Pago ya proyectado a números planos (el `Decimal` de Prisma se convierte en el caller). */
export interface PagoParaAviso {
  mes: number;
  anio: number;
  estado: string;
  importe: number;
}

export interface CuentaParaAviso {
  descripcion: string;
  pagos: PagoParaAviso[];
}

export interface AvisoMorosidad {
  /** SOLO los pagos realmente vencidos, del más antiguo al más reciente. */
  pagos: PagoParaAviso[];
  /** Suma de los importes vencidos — nunca incluye la cuota del período en curso. */
  totalImporte: number;
  /** Períodos vencidos distintos, en texto ("junio 2026"), en orden cronológico. */
  meses: string[];
  /** Los mismos períodos ya unidos, para la variable de texto del template de Twilio. */
  mesesTexto: string;
  /** Líneas del mensaje de texto plano (fallback cuando no hay template configurado). */
  lineas: string[];
  /** `cuerpo_resumen` de la `NotificacionCliente` que deja el cron. */
  resumen: string;
}

/**
 * Prepara el aviso de morosidad de UN titular a partir de sus cuentas.
 *
 * @param cuentas Cuentas vivas del titular con sus pagos (pueden venir sin filtrar).
 * @param ref     Período de referencia: todo lo anterior a él ya cerró.
 * @returns El aviso listo, o `null` si al titular NO hay que avisarle nada.
 */
export function prepararAvisoMorosidad(
  cuentas: readonly CuentaParaAviso[],
  ref: Periodo,
): AvisoMorosidad | null {
  // `soloDeudaCobrable` aplica las DOS mitades del criterio (período + monto)
  // pago por pago: lo que quede acá es lo único que el mensaje puede nombrar.
  const porCuenta = cuentas
    .map((cuenta) => ({ descripcion: cuenta.descripcion, pagos: soloDeudaCobrable(cuenta.pagos, ref) }))
    .filter((cuenta) => cuenta.pagos.length > 0);

  const pagos = porCuenta
    .flatMap((cuenta) => cuenta.pagos)
    .sort((a, b) => a.anio - b.anio || a.mes - b.mes);
  if (pagos.length === 0) return null;

  const totalImporte = pagos.reduce((suma, pago) => suma + pago.importe, 0);
  // Red de contención: con el filtro por pago esto ya no debería dispararse,
  // pero un total no positivo (importes negativos por una corrección manual)
  // significa que no hay nada que reclamar. Ante la duda, no se notifica.
  if (totalImporte <= 0) return null;

  const meses = [...new Set(pagos.map((pago) => etiquetaPeriodo(pago.mes, pago.anio)))];

  const lineas = porCuenta.flatMap((cuenta) =>
    cuenta.pagos.map(
      (pago) =>
        `• ${cuenta.descripcion}: ${etiquetaPeriodo(pago.mes, pago.anio)}` +
        (pago.estado === "VENCIDO" ? " (VENCIDO)" : ""),
    ),
  );

  return {
    pagos,
    totalImporte,
    meses,
    mesesTexto: meses.join(", "),
    lineas,
    resumen: `Aviso de morosidad: ${pagos.length} pago(s) vencido(s)`,
  };
}

function etiquetaPeriodo(mes: number, anio: number): string {
  return `${MESES_ES[mes - 1]} ${anio}`;
}
