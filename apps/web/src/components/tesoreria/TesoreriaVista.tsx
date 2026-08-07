import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { CheckCircle2, Clock, AlertTriangle, OctagonAlert } from "lucide-react";
import { prisma } from "@/lib/prisma/client";
import { getSesionReal } from "@/lib/auth/session";
import { getParam } from "@/lib/parametros";
import { BotonEnviarWhatsApp } from "@/components/admin/BotonEnviarWhatsApp";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  calcularLiquidez,
  calcularAging,
  calcularIngresosPorOrigen,
  calcularTasaCobranza,
  rankingDeudores,
  type PagoParaLiquidez,
  type PagoImpagoParaAging,
  type MesTasaCobranza,
  type PerfilParaRanking,
} from "@/lib/metricas-financieras";
import { motivosDeCobranza, agruparPagosPorCuenta, UMBRAL_MORA } from "@/lib/mensajeria-motivos";
import { configDe, type AudienciaTesoreria } from "./audiencia";

/**
 * Hub de TESORERÍA compartido por `/admin/tesoreria` y `/cobros/tesoreria`.
 *
 * Es la vista que responde la pregunta del dueño: cuánta plata entró, cuánta
 * falta, QUIÉN paga y QUIÉN adeuda. Orden de lectura, de lo inmediato a lo
 * estructural:
 *   1. Liquidez del mes (¿cuánta plata hay?)
 *   2. Quién paga y quién adeuda (¿a quién llamo hoy?)
 *   3. Antigüedad de la deuda (¿qué tan vieja es?)
 *   4. Tasa de cobranza (¿vamos mejor o peor que antes?)
 *
 * Todo se calcula sobre `Pago` y `Cuenta` existentes — cero data nueva.
 */

const MESES_ABREV = ["", "Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

/** Cuántos deudores entran en el bloque "Adeudan" antes del link al listado completo. */
const TOP_DEUDORES = 8;

/** Monto en pesos con separador de miles es-AR: 30000 → "$30.000" (mismo criterio que whatsapp-templates.ts). */
function pesos(n: number): string {
  return `$${Math.round(n).toLocaleString("es-AR")}`;
}

/** (mes, anio) de los últimos 6 meses calendario incluyendo el actual, orden cronológico ascendente. */
function ultimosSeisMeses(mesActual: number, anioActual: number): { mes: number; anio: number }[] {
  const out: { mes: number; anio: number }[] = [];
  let m = mesActual;
  let y = anioActual;
  for (let i = 0; i < 6; i++) {
    out.unshift({ mes: m, anio: y });
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

const AGING_CONFIG = [
  { key: "hasta30" as const, label: "0-30 días", bar: "bg-orange-300", swatch: "bg-orange-300 rounded-full" },
  { key: "de31a60" as const, label: "31-60 días", bar: "bg-orange-500", swatch: "bg-orange-500" },
  { key: "de61a90" as const, label: "61-90 días", bar: "bg-orange-700", swatch: "bg-orange-700 rotate-45" },
  { key: "mas90" as const, label: "+90 días", bar: "bg-orange-950 border border-orange-700", swatch: "bg-orange-950 border border-orange-500" },
];

/**
 * Severidad de la mora de un deudor — triple canal (color + ícono + texto), sin
 * depender del color para transmitir el estado. Naranja/ámbar siempre, nunca
 * rojo: deber plata no es un error del sistema, es una situación a gestionar.
 * Los cortes replican los buckets de antigüedad de la deuda (30/90 días).
 */
type SeveridadMora = "RECIENTE" | "SOSTENIDA" | "CRITICA";

const SEVERIDAD_MORA: Record<SeveridadMora, { label: string; icon: LucideIcon; cls: string; ledCls: string }> = {
  RECIENTE:  { label: "Mora reciente",  icon: Clock,         cls: "bg-amber-900/40 border-amber-700/50 text-amber-300",   ledCls: "bg-amber-400" },
  SOSTENIDA: { label: "Mora sostenida", icon: AlertTriangle, cls: "bg-orange-900/40 border-orange-700/50 text-orange-300", ledCls: "bg-orange-400" },
  CRITICA:   { label: "Mora crítica",   icon: OctagonAlert,  cls: "bg-orange-950/70 border-orange-500 text-orange-200",    ledCls: "bg-orange-600" },
};

function severidadMora(dpd: number): SeveridadMora {
  if (dpd > 90) return "CRITICA";
  if (dpd > 30) return "SOSTENIDA";
  return "RECIENTE";
}

export async function TesoreriaVista({ audiencia }: { audiencia: AudienciaTesoreria }) {
  const cfg = configDe(audiencia);
  const ahora = new Date();
  const mesActual = ahora.getMonth() + 1;
  const anioActual = ahora.getFullYear();

  // Mismo criterio de "vencido" que la vista de morosidad: VENCIDO, o PENDIENTE
  // de un período ya cerrado. Compartirlo es lo que garantiza que el contador
  // "al día" de acá y el listado de morosidad no puedan contradecirse.
  const filtroPagoVencido = {
    OR: [
      { estado: "VENCIDO" as const },
      {
        estado: "PENDIENTE" as const,
        OR: [
          { anio: { lt: anioActual } },
          { anio: anioActual, mes: { lt: mesActual } },
        ],
      },
    ],
  };

  const [sesion, umbralMora, pagosAnio, impagosHistoricos, titulares, pedidosAnio] = await Promise.all([
    getSesionReal(),
    getParam("UMBRAL_MORA", UMBRAL_MORA),
    prisma.pago.findMany({
      where: { anio: anioActual },
      select: { estado: true, importe: true, mes: true, anio: true, acreditado_en: true },
    }),
    // Mismo universo que el bloque "Adeudan" de más abajo: solo períodos ya
    // cerrados y cuentas vivas. Sin esto el aging contaría la cuota del mes en
    // curso (que todavía no venció) y la deuda de ex-clientes, y los dos
    // totales de esta misma pantalla se contradirían.
    prisma.pago.findMany({
      where: {
        ...filtroPagoVencido,
        cuenta: { estado: { not: "BAJA_DEFINITIVA" } },
      },
      select: { mes: true, anio: true, importe: true },
    }),
    // Universo de titulares con al menos una cuenta viva, con su deuda vencida
    // embebida: UNA query agrupada, sin N+1 (el ranking y los mensajes de
    // WhatsApp salen de este mismo resultado).
    prisma.perfil.findMany({
      where: { cuentas: { some: { estado: { not: "BAJA_DEFINITIVA" } } } },
      select: {
        id: true,
        nombre: true,
        telefono: true,
        cuentas: {
          where: { estado: { not: "BAJA_DEFINITIVA" } },
          select: {
            descripcion: true,
            calle: true,
            softguard_ref: true,
            pagos: {
              where: filtroPagoVencido,
              orderBy: [{ anio: "asc" as const }, { mes: "asc" as const }],
              select: { mes: true, anio: true, importe: true, estado: true },
            },
          },
        },
      },
      orderBy: { nombre: "asc" },
    }),
    // Ventas de la tienda cobradas este año. NO viven en `Pago` (decisión del PR
    // de la tienda: una venta no genera mora ni entra en el aging ni en el DPD),
    // así que sin esta query la liquidez del mes estaría incompleta.
    prisma.pedido.findMany({
      where: { pagado_en: { gte: new Date(anioActual, 0, 1) } },
      select: { estado: true, total: true, pagado_en: true },
    }),
  ]);

  const esAdmin = sesion?.perfil.rol === "ADMIN";

  const pagosParaLiquidez: PagoParaLiquidez[] = pagosAnio.map((p) => ({
    estado: p.estado,
    importe: Number(p.importe),
    mes: p.mes,
    anio: p.anio,
    acreditado_en: p.acreditado_en,
  }));

  const impagosParaAging: PagoImpagoParaAging[] = impagosHistoricos.map((p) => ({
    mes: p.mes,
    anio: p.anio,
    importe: Number(p.importe),
  }));

  const liquidez = calcularLiquidez(pagosParaLiquidez, ahora);
  const aging = calcularAging(impagosParaAging, ahora);

  const ingresos = calcularIngresosPorOrigen(
    pagosParaLiquidez,
    pedidosAnio.map((p) => ({
      estado: p.estado,
      total: Number(p.total),
      pagado_en: p.pagado_en,
    })),
    ahora,
  );

  // ── Quién paga y quién adeuda ───────────────────────────────────────────────
  const perfilesParaRanking: PerfilParaRanking[] = titulares.map((t) => ({
    id: t.id,
    nombre: t.nombre,
    telefono: t.telefono,
    cuentas: t.cuentas.map((c) => ({
      pagos: c.pagos.map((p) => ({
        mes: p.mes,
        anio: p.anio,
        importe: Number(p.importe),
        estado: p.estado,
      })),
    })),
  }));

  const { alDia, deudores, totalAdeudado } = rankingDeudores(perfilesParaRanking, TOP_DEUDORES);
  const titularesPorId = new Map(titulares.map((t) => [t.id, t]));
  const totalDeudores = perfilesParaRanking.length - alDia;

  // Nota: el pool de pagos es "año en curso" (ver query arriba), así que si el mes
  // actual es enero/febrero/marzo, los meses de este gráfico que caen en el año
  // anterior no van a tener datos (generado=0 → barra en 0%, no rompe nada).
  const gruposMeses: MesTasaCobranza[] = ultimosSeisMeses(mesActual, anioActual).map(({ mes, anio }) => ({
    mes,
    anio,
    pagos: pagosParaLiquidez.filter((p) => p.mes === mes && p.anio === anio),
  }));
  const tasaCobranza = calcularTasaCobranza(gruposMeses);

  const totalAging = AGING_CONFIG.reduce((s, c) => s + aging[c.key].monto, 0);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-white">Tesorería</h1>
        <p className="text-sm text-slate-400 mt-1">
          Liquidez, quién paga y quién adeuda, antigüedad de la deuda y tasa de cobranza — todo
          calculado sobre los pagos existentes, sin datos nuevos.
        </p>
      </div>

      {/* ── 1. Liquidez ──────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-green-900/30 border border-green-800 rounded-xl p-4">
          <p className="text-2xl font-bold text-green-300">{pesos(liquidez.cobradoSemana)}</p>
          <p className="text-sm text-green-400 mt-1">Entró esta semana</p>
          <p className="text-xs text-slate-500 mt-1">Últimos 7 días, por fecha de acreditación.</p>
        </div>
        <div className="bg-green-900/30 border border-green-800 rounded-xl p-4">
          <p className="text-2xl font-bold text-green-300">{pesos(liquidez.cobradoMes)}</p>
          <p className="text-sm text-green-400 mt-1">Entró este mes</p>
          <p className="text-xs text-slate-500 mt-1">Acreditado en {MESES_ABREV[mesActual]} {anioActual}.</p>
        </div>
        <div className="bg-amber-900/30 border border-amber-800 rounded-xl p-4">
          <p className="text-2xl font-bold text-amber-300">{pesos(liquidez.pendienteMes)}</p>
          <p className="text-sm text-amber-400 mt-1">Pendiente del mes</p>
          <p className="text-xs text-slate-500 mt-1">Pendiente/vencido/procesando del período actual.</p>
        </div>
        <div className="bg-industrial-800/50 border border-industrial-700 rounded-xl p-4">
          <p className="text-2xl font-bold text-white">{pesos(liquidez.proyeccionMes)}</p>
          <p className="text-sm text-slate-300 mt-1">Proyección del mes</p>
          <p className="text-xs text-slate-500 mt-1">
            Entrado + pendiente × tasa de cobranza del trimestre previo.
          </p>
        </div>
      </div>

      {/* ── 1b. De dónde vino la plata: abono vs. tienda ─────────────────────── */}
      {/*
        Los pedidos NO entran en el aging ni en el DPD (una venta no genera mora
        del servicio de monitoreo), pero SÍ son plata que entró. Este bloque es el
        que cierra esa brecha, mostrando los dos orígenes por separado en vez de
        sumarlos en silencio: si el mes cerró bien por una venta grande y no por
        cobranza, el dueño tiene que poder verlo.
      */}
      <section aria-labelledby="origen-titulo" className="space-y-3">
        <div>
          <h2 id="origen-titulo" className="text-lg font-semibold text-white">
            De dónde vino la plata este mes
          </h2>
          <p className="text-sm text-slate-400">
            El abono mensual y las ventas de la tienda, por separado. Las ventas no suman a la mora
            ni a la antigüedad de la deuda: son cobros de una sola vez.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-industrial-700 bg-industrial-800/50 p-4">
            <p className="text-2xl font-bold text-white">{pesos(ingresos.cuotasMes)}</p>
            <p className="mt-1 text-sm text-slate-300">Abono</p>
            <p className="mt-1 text-xs text-slate-400">Cuotas acreditadas este mes.</p>
          </div>
          <div className="rounded-xl border border-sky-800 bg-sky-950/30 p-4">
            <p className="text-2xl font-bold text-sky-300">{pesos(ingresos.ventasMes)}</p>
            <p className="mt-1 text-sm text-sky-200">Tienda</p>
            <p className="mt-1 text-xs text-slate-400">
              {ingresos.ventasCantidadMes} venta{ingresos.ventasCantidadMes === 1 ? "" : "s"} cobrada
              {ingresos.ventasCantidadMes === 1 ? "" : "s"} este mes.
            </p>
          </div>
          <div className="rounded-xl border border-industrial-700 bg-industrial-800/50 p-4">
            <p className="text-2xl font-bold text-white">{pesos(ingresos.totalMes)}</p>
            <p className="mt-1 text-sm text-slate-300">Total del mes</p>
            <p className="mt-1 text-xs text-slate-400">
              La tienda aportó el {ingresos.participacionVentasPct}%.
            </p>
          </div>
          <div className="rounded-xl border border-industrial-700 bg-industrial-800/50 p-4">
            <p className="text-2xl font-bold text-white">{pesos(ingresos.ticketPromedioMes)}</p>
            <p className="mt-1 text-sm text-slate-300">Ticket promedio</p>
            <p className="mt-1 text-xs text-slate-400">Por venta de la tienda, este mes.</p>
          </div>
        </div>

        {ingresos.ventasSemana > 0 && (
          <p className="text-sm text-slate-400">
            En los últimos 7 días entraron{" "}
            <span className="font-semibold text-sky-300">{pesos(ingresos.ventasSemana)}</span> por
            ventas de la tienda, sobre {pesos(ingresos.totalSemana)} de ingresos totales.
          </p>
        )}

        {esAdmin && (
          <Link
            href="/admin/pedidos"
            className="inline-flex min-h-[44px] items-center text-xs font-semibold text-orange-400 transition-colors hover:text-orange-300"
          >
            Ver los pedidos de la tienda →
          </Link>
        )}
      </section>

      {/* ── 2. Quién paga y quién adeuda ─────────────────────────────────────── */}
      <section aria-labelledby="cartera-titulo" className="space-y-3">
        <div>
          <h2 id="cartera-titulo" className="text-lg font-semibold text-white">
            Quién paga y quién adeuda
          </h2>
          <p className="text-sm text-slate-400">
            Titulares con al menos una cuenta activa, según sus períodos ya vencidos.
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {/* Al día */}
          <div className="bg-emerald-950/20 border border-emerald-800/40 rounded-xl p-5 flex flex-col">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-emerald-300">Al día</h3>
            </div>
            <p className="text-4xl font-bold text-emerald-300 mt-3">{alDia}</p>
            <p className="text-sm text-slate-400 mt-1">
              titular{alDia !== 1 ? "es" : ""} sin deuda vencida
              {perfilesParaRanking.length > 0 && ` de ${perfilesParaRanking.length}`}
            </p>
            {esAdmin && (
              <Link
                href="/admin/clientes"
                className="mt-auto pt-4 text-xs font-semibold text-orange-400 hover:text-orange-300 transition-colors"
              >
                Ver todos los clientes →
              </Link>
            )}
          </div>

          {/* Adeudan */}
          <div className="bg-industrial-800/60 border border-industrial-700 rounded-xl p-5">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div>
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-orange-400 shrink-0" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-orange-300">Adeudan</h3>
                </div>
                <p className="text-sm text-slate-400 mt-1">
                  {totalDeudores} titular{totalDeudores !== 1 ? "es" : ""} ·{" "}
                  <span className="text-orange-300 font-semibold">{pesos(totalAdeudado)}</span> por cobrar
                </p>
              </div>
              <Link
                href={cfg.morosidadHref}
                className="text-xs font-semibold text-orange-400 hover:text-orange-300 transition-colors shrink-0 px-2 py-2 min-h-[44px] flex items-center"
              >
                Ver morosidad →
              </Link>
            </div>

            {deudores.length === 0 ? (
              <EmptyState
                tone="success"
                icon={CheckCircle2}
                eyebrow="Todo al día"
                title="Nadie adeuda"
                description="Ningún titular tiene períodos vencidos sin regularizar."
              />
            ) : (
              <ul className="divide-y divide-industrial-700" role="list">
                {deudores.map((d) => {
                  const sev = SEVERIDAD_MORA[severidadMora(d.dpd)];
                  const SevIcon = sev.icon;
                  const titular = titularesPorId.get(d.perfil_id);
                  // La política de mensajes es la de mensajeria-motivos: acá solo
                  // se le pasa el desglose por cuenta ya proyectado.
                  const motivos = titular
                    ? motivosDeCobranza(
                        d.nombre,
                        titular.cuentas.flatMap((c) => c.pagos).map((p) => ({
                          mes: p.mes,
                          anio: p.anio,
                          importe: Number(p.importe),
                          estado: p.estado,
                        })),
                        agruparPagosPorCuenta(
                          titular.cuentas.map((c) => ({
                            descripcion: c.descripcion,
                            calle: c.calle,
                            softguard_ref: c.softguard_ref,
                            pagos: c.pagos.map((p) => ({
                              mes: p.mes,
                              anio: p.anio,
                              importe: Number(p.importe),
                              estado: p.estado,
                            })),
                          })),
                        ),
                        umbralMora,
                      )
                    : [];

                  return (
                    <li key={d.perfil_id} className="py-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-white text-sm truncate">{d.nombre}</p>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {d.mesesAdeudados} mes{d.mesesAdeudados !== 1 ? "es" : ""} ·{" "}
                          {d.cuentas} cuenta{d.cuentas !== 1 ? "s" : ""} · {d.dpd} días de atraso
                        </p>
                        <p
                          className={`mt-1.5 inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${sev.cls}`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full shrink-0 ${sev.ledCls}`}
                            aria-hidden="true"
                          />
                          <SevIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {sev.label}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <p className="text-orange-300 font-bold text-sm">{pesos(d.deudaTotal)}</p>
                        <BotonEnviarWhatsApp
                          destinatario={{ nombre: d.nombre, telefono: d.telefono }}
                          motivos={motivos}
                          historial={{ perfilId: d.perfil_id }}
                          entidad="perfil"
                          entidadId={d.perfil_id}
                          subtitulo={`Debe ${pesos(d.deudaTotal)}`}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {totalDeudores > deudores.length && (
              <p className="text-xs text-slate-500 mt-3">
                Se muestran los {deudores.length} de mayor deuda.{" "}
                <Link href={cfg.morosidadHref} className="text-orange-400 hover:text-orange-300">
                  Ver los {totalDeudores} →
                </Link>
              </p>
            )}
          </div>
        </div>
      </section>

      {/* ── 3. Antigüedad de la deuda ────────────────────────────────────────── */}
      <section aria-labelledby="aging-titulo" className="space-y-3">
        <div>
          <h2 id="aging-titulo" className="text-lg font-semibold text-white">
            Deuda vencida por antigüedad
          </h2>
          <p className="text-sm text-slate-400">
            {impagosParaAging.length > 0
              ? `${pesos(totalAging)} en ${impagosParaAging.length} pagos impagos.`
              : "No hay deuda impaga registrada."}
          </p>
        </div>

        {totalAging > 0 && (
          <div
            role="group"
            aria-label={`Deuda vencida por antigüedad: ${AGING_CONFIG.map(
              (c) => `${c.label}: ${pesos(aging[c.key].monto)} en ${aging[c.key].cantidad} pagos`
            ).join(". ")}`}
            className="flex h-8 w-full overflow-hidden rounded-lg border border-industrial-700"
          >
            {AGING_CONFIG.map((c) => {
              const bucket = aging[c.key];
              const pct = totalAging > 0 ? (bucket.monto / totalAging) * 100 : 0;
              if (pct <= 0) return null;
              return (
                <Link
                  key={c.key}
                  href={cfg.morosidadHref}
                  aria-label={`${c.label}: ${pesos(bucket.monto)} en ${bucket.cantidad} pagos. Ir a morosidad.`}
                  title={`${c.label}: ${pesos(bucket.monto)} (${bucket.cantidad})`}
                  // El offset negativo dibuja el anillo de foco DENTRO del
                  // segmento: el contenedor recorta (overflow-hidden) y con el
                  // offset positivo global el indicador quedaba invisible.
                  className={`${c.bar} h-full transition-opacity hover:opacity-80 focus-visible:[outline-offset:-4px]`}
                  style={{ width: `${pct}%` }}
                />
              );
            })}
          </div>
        )}

        {/* Leyenda con triple canal: color + texto + forma (swatch), cada bucket linkea a morosidad */}
        <ul className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {AGING_CONFIG.map((c) => {
            const bucket = aging[c.key];
            return (
              <li key={c.key}>
                <Link
                  href={cfg.morosidadHref}
                  className="flex items-center gap-2 rounded-lg border border-industrial-700 bg-industrial-800/60 px-3 py-2 hover:border-orange-600 transition-colors"
                >
                  <span className={`inline-block w-3 h-3 shrink-0 ${c.swatch}`} aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-xs text-slate-400">{c.label}</span>
                    <span className="block text-sm font-semibold text-white truncate">
                      {pesos(bucket.monto)}{" "}
                      <span className="text-xs font-normal text-slate-400">({bucket.cantidad})</span>
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      {/* ── 4. Tasa de cobranza, últimos 6 meses ─────────────────────────────── */}
      <section aria-labelledby="tasa-titulo" className="space-y-3">
        <div>
          <h2 id="tasa-titulo" className="text-lg font-semibold text-white">
            Tasa de cobranza (últimos 6 meses)
          </h2>
          <p className="text-sm text-slate-400">% pagado sobre lo generado, mes a mes.</p>
        </div>

        <div className="flex items-end gap-3 h-40 bg-industrial-800/40 border border-industrial-700 rounded-xl p-4">
          {tasaCobranza.map((t) => (
            <div key={`${t.mes}-${t.anio}`} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
              <span className="text-xs font-semibold text-white">{t.tasaPct}%</span>
              <div
                role="img"
                aria-label={`${MESES_ABREV[t.mes]} ${t.anio}: ${t.tasaPct}% de cobranza, ${pesos(t.pagado)} sobre ${pesos(t.generado)} generado`}
                className="w-full rounded-t-md bg-orange-500 min-h-[2px]"
                style={{ height: `${t.tasaPct > 0 ? Math.max(t.tasaPct, 4) : 0}%` }}
              />
              <span className="text-xs text-slate-400">{MESES_ABREV[t.mes]}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export default TesoreriaVista;
