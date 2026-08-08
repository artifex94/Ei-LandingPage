/**
 * Panel de liquidez/aging del tesorero — funciones PURAS (sin React ni Prisma).
 *
 * Cero data nueva: todo se calcula sobre `Pago` existente. La regla de
 * vencimiento (aging) replica exactamente la de `calcDPD` en `billing-state.ts`
 * (último día del mes del período, ver comentario ahí) pero recibe `ahora`
 * como parámetro en vez de leer `new Date()` internamente — así queda pura y
 * testeable de forma determinística. No se reinventa el criterio, solo se
 * parametriza el reloj.
 */

import { resumenDeudaCuentas, type PagoParaDeuda } from "./billing-deuda";

const ESTADOS_IMPAGOS = new Set(["PENDIENTE", "VENCIDO", "PROCESANDO"]);

export interface PagoParaLiquidez {
  estado: string;
  importe: number;
  mes: number;
  anio: number;
  acreditado_en: Date | string | null;
}

export interface Liquidez {
  cobradoSemana: number;
  cobradoMes: number;
  pendienteMes: number;
  /** cobradoMes + pendienteMes × tasa de cobranza del trimestre calendario previo. */
  proyeccionMes: number;
}

export interface PagoParaTasa {
  estado: string;
  importe: number;
}

export interface MesTasaCobranza {
  mes: number;
  anio: number;
  pagos: PagoParaTasa[];
}

export interface TasaCobranzaMes {
  mes: number;
  anio: number;
  generado: number;
  pagado: number;
  /** 0-100. 0 si ese mes no generó pagos (evita división por cero, no NaN). */
  tasaPct: number;
}

export interface PagoImpagoParaAging {
  mes: number;
  anio: number;
  importe: number;
}

export interface BucketAging {
  monto: number;
  cantidad: number;
}

export interface Aging {
  hasta30: BucketAging;
  de31a60: BucketAging;
  de61a90: BucketAging;
  mas90: BucketAging;
}

/**
 * Ventanas "esta semana" y "este mes" en componentes UTC. Ver el comentario de
 * `calcularLiquidez` para por qué UTC y no la zona local del proceso.
 */
function ventanasUTC(ahora: Date) {
  const anioActual = ahora.getUTCFullYear();
  const mesAhora0 = ahora.getUTCMonth(); // 0-indexado, para Date.UTC
  const diaAhora = ahora.getUTCDate();

  return {
    finHoyMs: Date.UTC(anioActual, mesAhora0, diaAhora, 23, 59, 59, 999),
    inicioSemanaMs: Date.UTC(anioActual, mesAhora0, diaAhora - 7, 0, 0, 0, 0),
    mesActual: mesAhora0 + 1,
    anioActual,
  };
}

function enLaSemana(
  fecha: Date | string | null,
  inicioSemanaMs: number,
  finHoyMs: number
): boolean {
  if (!fecha) return false;
  const ms = new Date(fecha).getTime();
  return ms >= inicioSemanaMs && ms <= finHoyMs;
}

function enElMes(fecha: Date | string | null, mes: number, anio: number): boolean {
  if (!fecha) return false;
  const f = new Date(fecha);
  return f.getUTCMonth() + 1 === mes && f.getUTCFullYear() === anio;
}

/** (mes, anio) 1-indexado de los `cantidad` meses calendario anteriores a (mes, anio), orden desc (el más reciente primero). */
function mesesPrevios(
  mes: number,
  anio: number,
  cantidad: number
): { mes: number; anio: number }[] {
  const out: { mes: number; anio: number }[] = [];
  let m = mes;
  let y = anio;
  for (let i = 0; i < cantidad; i++) {
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    out.push({ mes: m, anio: y });
  }
  return out;
}

/**
 * % pagado sobre generado por mes (últimos N meses que el caller decida pasar).
 * `pagosPorMes` ya viene agrupado por el caller (server component) — esta función
 * no conoce "hoy", solo agrega. Un mes sin pagos generados da tasaPct = 0, nunca NaN.
 */
export function calcularTasaCobranza(
  pagosPorMes: MesTasaCobranza[]
): TasaCobranzaMes[] {
  return pagosPorMes.map(({ mes, anio, pagos }) => {
    const generado = pagos.reduce((s, p) => s + p.importe, 0);
    const pagado = pagos
      .filter((p) => p.estado === "PAGADO")
      .reduce((s, p) => s + p.importe, 0);
    const tasaPct = generado > 0 ? Math.round((pagado / generado) * 1000) / 10 : 0;
    return { mes, anio, generado, pagado, tasaPct };
  });
}

/**
 * Liquidez del tesorero: cuánto entró, cuánto falta y una proyección conservadora.
 *
 * - `cobradoSemana`/`cobradoMes` miran `acreditado_en` (cuándo entró la plata),
 *   no el período (`mes`/`anio`) que el pago salda.
 * - `pendienteMes` es lo que falta cobrar del período corriente (PENDIENTE/
 *   VENCIDO/PROCESANDO con `mes`/`anio` = mes actual).
 * - `proyeccionMes` = cobradoMes + pendienteMes × tasa de cobranza del
 *   trimestre calendario previo. Si el trimestre previo no generó pagos,
 *   la tasa es 0 (conservador: no se proyecta cobranza sin historial).
 *
 * Bucketing por componentes UTC (no locales): `acreditado_en` mezcla dos
 * fuentes — timestamps reales (webhooks MP/Talo, hora AR real) y columnas
 * `@db.Date` guardadas a medianoche UTC (transferencias conciliadas, ver
 * `parsearFecha`/`construirFechaUTC` en `conciliacion-bancaria.ts`). Usar
 * `getMonth`/`getFullYear` (locales) hacía que el resultado dependiera de la
 * TZ del PROCESO que corre esta función — no determinístico entre dev/CI/
 * prod. Los componentes UTC son estables sin importar `process.env.TZ`:
 * coinciden exactamente con el día calendario para los `@db.Date`, y
 * desvían como mucho 3h para los timestamps AR reales (offset AR = UTC-3;
 * el server de prod corre en UTC de todos modos).
 */
export function calcularLiquidez(
  pagos: PagoParaLiquidez[],
  ahora: Date = new Date()
): Liquidez {
  const { finHoyMs, inicioSemanaMs, mesActual, anioActual } = ventanasUTC(ahora);

  const pagados = pagos.filter((p) => p.estado === "PAGADO" && p.acreditado_en);

  const cobradoSemana = pagados
    .filter((p) => enLaSemana(p.acreditado_en, inicioSemanaMs, finHoyMs))
    .reduce((s, p) => s + p.importe, 0);

  const cobradoMes = pagados
    .filter((p) => enElMes(p.acreditado_en, mesActual, anioActual))
    .reduce((s, p) => s + p.importe, 0);

  const pendienteMes = pagos
    .filter(
      (p) => ESTADOS_IMPAGOS.has(p.estado) && p.mes === mesActual && p.anio === anioActual
    )
    .reduce((s, p) => s + p.importe, 0);

  const trimestrePrevio = mesesPrevios(mesActual, anioActual, 3);
  const pagosTrimestre = pagos.filter((p) =>
    trimestrePrevio.some((t) => t.mes === p.mes && t.anio === p.anio)
  );
  const [{ tasaPct }] = calcularTasaCobranza([
    { mes: 0, anio: 0, pagos: pagosTrimestre },
  ]);
  const tasaTrimestre = tasaPct / 100;

  const proyeccionMes = cobradoMes + pendienteMes * tasaTrimestre;

  return { cobradoSemana, cobradoMes, pendienteMes, proyeccionMes };
}

/** Misma regla de vencimiento que `calcDPD` (billing-state.ts): último día del mes del período. */
function diasVencido(mes: number, anio: number, ahora: Date): number {
  const vencimiento = new Date(anio, mes, 0);
  const hoy = new Date(ahora);
  hoy.setHours(0, 0, 0, 0);
  const diffMs = hoy.getTime() - vencimiento.getTime();
  return Math.max(0, Math.floor(diffMs / 86_400_000));
}

/**
 * Aging de la deuda impaga en buckets de 30/60/90 días, según días vencidos
 * desde el último día del mes del período (mismo criterio que `calcDPD`).
 * Bordes inclusivos hacia abajo: 30 → hasta30, 31 → de31a60, etc.
 */
export function calcularAging(
  pagosImpagos: PagoImpagoParaAging[],
  ahora: Date = new Date()
): Aging {
  const aging: Aging = {
    hasta30: { monto: 0, cantidad: 0 },
    de31a60: { monto: 0, cantidad: 0 },
    de61a90: { monto: 0, cantidad: 0 },
    mas90: { monto: 0, cantidad: 0 },
  };

  for (const p of pagosImpagos) {
    const dias = diasVencido(p.mes, p.anio, ahora);
    const bucket =
      dias <= 30
        ? aging.hasta30
        : dias <= 60
          ? aging.de31a60
          : dias <= 90
            ? aging.de61a90
            : aging.mas90;
    bucket.monto += p.importe;
    bucket.cantidad += 1;
  }

  return aging;
}

// ── Ranking de deudores ───────────────────────────────────────────────────────

/** Cuenta de un titular, con sus pagos ya proyectados a números. */
export interface CuentaParaRanking {
  pagos: PagoParaDeuda[];
}

/** Titular con sus cuentas — insumo de `rankingDeudores`. */
export interface PerfilParaRanking {
  id: string;
  nombre: string;
  telefono: string | null;
  cuentas: CuentaParaRanking[];
}

export interface FilaDeudor {
  perfil_id: string;
  nombre: string;
  telefono: string | null;
  /** Suma de la deuda de TODAS las cuentas del titular. */
  deudaTotal: number;
  /** Períodos DISTINTOS adeudados: si dos cuentas deben el mismo mes, cuenta una vez. */
  mesesAdeudados: number;
  /** Días de atraso del período impago más antiguo (regla de `calcDPD`). */
  dpd: number;
  /** Cuántas de sus cuentas tienen deuda. */
  cuentas: number;
}

export interface RankingDeudores {
  /** Titulares del universo recibido que no adeudan nada. */
  alDia: number;
  /** Deudores ordenados por deuda desc, truncados a `limite`. */
  deudores: FilaDeudor[];
  /** Deuda de TODOS los deudores, no solo de los que entran en `limite`. */
  totalAdeudado: number;
}

/**
 * Separa un universo de titulares en "al día" vs "adeudan" y arma el ranking de
 * los que más deben — función PURA (sin React ni Prisma).
 *
 * No reimplementa la regla de mora: delega en `resumenDeudaCuentas`
 * (`billing-deuda.ts`), que a su vez usa `calcDPD` (`billing-state.ts`). Por lo
 * tanto el criterio de "adeuda" acá es el de billing-deuda —
 * **PENDIENTE/VENCIDO, sin PROCESANDO** — y NO el `ESTADOS_IMPAGOS` local de
 * este módulo (que sí incluye PROCESANDO para la liquidez). Es deliberado: un
 * pago en verificación no es una deuda que se reclame por WhatsApp, pero sí es
 * plata que todavía no entró y por eso pesa en `pendienteMes`.
 *
 * Qué pagos entran es decisión del caller: la vista pasa solo los períodos ya
 * vencidos (mismo filtro que la página de morosidad), así el contador "al día"
 * de este panel y el listado de morosidad no pueden desincronizarse.
 *
 * Orden: deuda desc → DPD desc → nombre asc (el último desempate mantiene el
 * resultado estable ante dos deudores idénticos en monto y atraso).
 */
export function rankingDeudores(
  perfiles: PerfilParaRanking[],
  limite = 10
): RankingDeudores {
  let alDia = 0;
  const deudores: FilaDeudor[] = [];

  for (const perfil of perfiles) {
    const resumen = resumenDeudaCuentas(perfil.cuentas.flatMap((c) => c.pagos));

    if (resumen.deudaTotal <= 0) {
      alDia += 1;
      continue;
    }

    const periodos = new Set(resumen.mesesAdeudados.map((m) => `${m.anio}-${m.mes}`));
    const cuentasConDeuda = perfil.cuentas.filter(
      (c) => resumenDeudaCuentas(c.pagos).deudaTotal > 0
    ).length;

    deudores.push({
      perfil_id: perfil.id,
      nombre: perfil.nombre,
      telefono: perfil.telefono,
      deudaTotal: resumen.deudaTotal,
      mesesAdeudados: periodos.size,
      dpd: resumen.diasMora,
      cuentas: cuentasConDeuda,
    });
  }

  const totalAdeudado = deudores.reduce((s, d) => s + d.deudaTotal, 0);

  deudores.sort(
    (a, b) =>
      b.deudaTotal - a.deudaTotal ||
      b.dpd - a.dpd ||
      a.nombre.localeCompare(b.nombre)
  );

  return {
    alDia,
    deudores: limite >= 0 ? deudores.slice(0, limite) : deudores,
    totalAdeudado,
  };
}

// ── Ingresos por origen: abono vs. tienda ────────────────────────────────────

/** Pedido de la tienda, con el `Decimal` ya proyectado a número. */
export interface PedidoParaIngresos {
  estado: string;
  total: number;
  /** Cuándo se acreditó el pago del pedido. */
  pagado_en: Date | string | null;
}

export interface IngresosPorOrigen {
  cuotasSemana: number;
  ventasSemana: number;
  totalSemana: number;
  cuotasMes: number;
  ventasMes: number;
  totalMes: number;
  /** Cantidad de pedidos cobrados en el mes (el ticket promedio sale de acá). */
  ventasCantidadMes: number;
  /** Ticket promedio de las ventas del mes; 0 si no hubo ninguna (nunca NaN). */
  ticketPromedioMes: number;
  /** Qué porcentaje de lo que entró este mes vino de la tienda (0-100). */
  participacionVentasPct: number;
}

/**
 * Separa lo que entró por ABONO (cuotas del monitoreo) de lo que entró por
 * VENTAS de la tienda — función PURA, con el reloj por parámetro.
 *
 * Por qué hace falta una función aparte y no alcanza con `calcularLiquidez`: los
 * pagos de pedido NO viven en `Pago`, viven en `Pedido` (decisión del PR de la
 * tienda). Eso es deliberado, porque una venta no genera mora ni entra en el
 * aging ni en el DPD del cliente: si un sensor comprado y no pagado sumara a la
 * deuda, el titular aparecería como moroso del servicio de monitoreo. Pero SÍ es
 * plata que entró, así que la liquidez del mes queda incompleta sin ella — este
 * bloque es el que cierra esa brecha, y por eso muestra los dos números por
 * separado en vez de sumarlos en silencio.
 *
 * Las ventanas ("esta semana", "este mes") son exactamente las de
 * `calcularLiquidez`: componentes UTC, para que el resultado no dependa de la
 * zona horaria del proceso.
 */
export function calcularIngresosPorOrigen(
  pagos: PagoParaLiquidez[],
  pedidos: PedidoParaIngresos[],
  ahora: Date = new Date()
): IngresosPorOrigen {
  const { finHoyMs, inicioSemanaMs, mesActual, anioActual } = ventanasUTC(ahora);

  const cuotasCobradas = pagos.filter((p) => p.estado === "PAGADO" && p.acreditado_en);
  // Un pedido cancelado después de pagarse conserva `pagado_en` (es el registro
  // de que la plata entró), pero ya no es un ingreso vigente: se excluye para
  // que el número no contradiga a la caja.
  const ventasCobradas = pedidos.filter(
    (p) => p.pagado_en && p.estado !== "PENDIENTE_PAGO" && p.estado !== "CANCELADO"
  );

  const cuotasSemana = cuotasCobradas
    .filter((p) => enLaSemana(p.acreditado_en, inicioSemanaMs, finHoyMs))
    .reduce((s, p) => s + p.importe, 0);

  const ventasSemana = ventasCobradas
    .filter((p) => enLaSemana(p.pagado_en, inicioSemanaMs, finHoyMs))
    .reduce((s, p) => s + p.total, 0);

  const cuotasMes = cuotasCobradas
    .filter((p) => enElMes(p.acreditado_en, mesActual, anioActual))
    .reduce((s, p) => s + p.importe, 0);

  const ventasDelMes = ventasCobradas.filter((p) =>
    enElMes(p.pagado_en, mesActual, anioActual)
  );
  const ventasMes = ventasDelMes.reduce((s, p) => s + p.total, 0);
  const ventasCantidadMes = ventasDelMes.length;

  const totalMes = cuotasMes + ventasMes;

  return {
    cuotasSemana,
    ventasSemana,
    totalSemana: cuotasSemana + ventasSemana,
    cuotasMes,
    ventasMes,
    totalMes,
    ventasCantidadMes,
    // Redondeos explícitos: sin ellos el ticket arrastra centavos binarios y el
    // porcentaje muestra doce decimales en pantalla.
    ticketPromedioMes:
      ventasCantidadMes > 0 ? Math.round((ventasMes / ventasCantidadMes) * 100) / 100 : 0,
    participacionVentasPct: totalMes > 0 ? Math.round((ventasMes / totalMes) * 1000) / 10 : 0,
  };
}
