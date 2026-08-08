/**
 * Agregación de deuda de un cliente/cuentas — función PURA (sin React ni Prisma).
 *
 * Centraliza el cálculo de {deuda total, meses adeudados, próximo vencimiento, días de
 * mora} que hoy está duplicado inline en el cron (`lib/cron/cierre-mensual.ts`) y en
 * `app/admin/morosidad/page.tsx`. Reutiliza la regla de vencimiento de `calcDPD`
 * (último día del mes del impago más antiguo) para no divergir.
 */

import { calcDPD } from "./billing-state";

const ESTADOS_IMPAGOS = new Set(["PENDIENTE", "VENCIDO"]);

export interface PagoParaDeuda {
  mes: number;
  anio: number;
  importe: number;
  estado: string;
}

export interface MesAdeudado {
  mes: number;
  anio: number;
  /** Suma de lo adeudado en ese período por TODAS las cuentas del universo recibido. */
  importe: number;
}

export interface ResumenDeuda {
  deudaTotal: number;
  /**
   * PERÍODOS distintos adeudados, del más antiguo al más reciente. Si dos
   * cuentas del titular deben el mismo mes, el mes aparece UNA vez con la suma
   * de las dos. Que sean distintos importa: `mesesAdeudados.length` es lo que
   * compara el umbral de mora del hub de mensajería, y contar filas en vez de
   * períodos hacía que un titular con 3 cuentas que deben UN solo mes
   * disparara el aviso de "posible interrupción del servicio".
   */
  mesesAdeudados: MesAdeudado[];
  proximoVtoISO: string | null;  // último día del mes del impago más antiguo (o null si no debe)
  diasMora: number;              // 0 si está al día
}

/**
 * Resume la deuda a partir de los pagos de una o varias cuentas (los PENDIENTE/VENCIDO).
 */
export function resumenDeudaCuentas(pagos: PagoParaDeuda[]): ResumenDeuda {
  const impagos = pagos.filter((p) => ESTADOS_IMPAGOS.has(p.estado));

  const deudaTotal = impagos.reduce((sum, p) => sum + p.importe, 0);

  // Agrupado por período: dentro de una cuenta el unique (cuenta, mes, anio)
  // ya garantiza uno solo, así que esto solo colapsa el caso multi-cuenta.
  const porPeriodo = new Map<string, MesAdeudado>();
  for (const p of impagos) {
    const clave = `${p.anio}-${p.mes}`;
    const acumulado = porPeriodo.get(clave);
    if (acumulado) acumulado.importe += p.importe;
    else porPeriodo.set(clave, { mes: p.mes, anio: p.anio, importe: p.importe });
  }

  const mesesAdeudados = [...porPeriodo.values()].sort(
    (a, b) => a.anio - b.anio || a.mes - b.mes,
  );

  const masAntiguo = mesesAdeudados[0] ?? null;
  // Date.UTC(anio, mes, 0): último día del mes (mes 1-indexed) en UTC — explícito para que
  // el ISO no dependa de la TZ del server (en local podría desfasar un día).
  const proximoVtoISO = masAntiguo
    ? new Date(Date.UTC(masAntiguo.anio, masAntiguo.mes, 0)).toISOString()
    : null;

  return {
    deudaTotal,
    mesesAdeudados,
    proximoVtoISO,
    diasMora: calcDPD(impagos),
  };
}
