import { prisma } from "@/lib/prisma/client";
import { PagoManualBulkForm } from "@/components/admin/PagoManualBulkForm";
import { ConfirmarTransferenciaForm } from "@/components/admin/ConfirmarTransferenciaForm";
import { EditarPagoDialog } from "@/components/admin/EditarPagoDialog";
import { DiasProcesandoBadge } from "@/components/admin/DiasProcesandoBadge";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { METODO_LABEL as METODO_LABELS } from "@/lib/constants/payment";
import { TARIFA_FALLBACK_PESOS, DIAS_VENCE_AVISO_TRANSFERENCIA } from "@/lib/constants/billing";
import { diasEnProcesando } from "@/lib/pagos/reversion-procesando";
import { getParam } from "@/lib/parametros";
import { configDe, type AudienciaTesoreria } from "./audiencia";

/**
 * Vista de PAGOS compartida por `/admin/pagos` y `/cobros/pagos`.
 *
 * Las dos rutas siguen existiendo (audiencias reales distintas, ver
 * `audiencia.ts`) pero renderizan esta única vista: antes eran dos archivos
 * casi idénticos que se desincronizaban de a poco (export a Excel y guía
 * contextual solo en admin, empty-state incompleto en cobros).
 *
 * Sobre las queries: se conserva de cada lado la mejor versión — select fino en
 * `Pago` y en `Cuenta` (el `include` de cobros arrastraba la fila completa con
 * la proyección sg_*, notas y overrides), y las cinco lecturas en un solo hop.
 */

const TUTORIAL_PAGOS = [
  {
    titulo: "Navegar por mes",
    descripcion: "Usá el selector de mes/año arriba a la derecha para ver los pagos de cualquier período.",
  },
  {
    titulo: "Registrar pago manual",
    descripcion: 'En la sección "Sin pago registrado" aparecen las cuentas que aún no tienen pago este mes. El botón "Registrar" lo carga directamente.',
  },
  {
    titulo: "Confirmar transferencias",
    descripcion: "Si un cliente pagó por transferencia bancaria, aparece en la sección de transferencias pendientes para que la confirmes.",
  },
  {
    titulo: "Pagos de Mercado Pago",
    descripcion: "Los pagos por Mercado Pago se confirman automáticamente. Solo aparecen en la lista, no requieren acción manual.",
  },
];

const MESES = ["", "Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

const ESTADO_CONFIG: Record<string, { bg: string; label: string }> = {
  PAGADO:     { bg: "bg-green-900/40 text-green-400",  label: "Pagado" },
  PENDIENTE:  { bg: "bg-amber-900/40 text-amber-400",  label: "Pendiente" },
  VENCIDO:    { bg: "bg-red-900/40 text-red-400",      label: "Vencido" },
  PROCESANDO: { bg: "bg-blue-900/40 text-blue-400",    label: "Procesando" },
};

const ESTADO_FALLBACK = { bg: "bg-industrial-700 text-slate-400", label: "" };

function estadoConfig(estado: string) {
  return ESTADO_CONFIG[estado] ?? { ...ESTADO_FALLBACK, label: estado };
}

export async function PagosVista({
  mes,
  anio,
  audiencia,
}: {
  mes: number;
  anio: number;
  audiencia: AudienciaTesoreria;
}) {
  const cfg = configDe(audiencia);
  const ahora = new Date();

  // Clamp: evita que un valor fuera de rango (o NaN de un searchParam vacío)
  // llegue al WHERE de Prisma. Mismo criterio que la validación de
  // /api/admin/export.
  const mesElegido = Math.min(12, Math.max(1, mes || ahora.getMonth() + 1));
  const anioElegido = Math.min(2100, Math.max(2020, anio || ahora.getFullYear()));

  const selectPago = {
    id: true, mes: true, anio: true, importe: true, estado: true, metodo: true,
    acreditado_en: true, updated_at: true, ref_externa: true, procesando_desde: true,
    cuenta: { select: { descripcion: true, perfil: { select: { nombre: true } } } },
  } as const;

  const [transferenciasPendientes, pagos, cuentasSinPago, tarifaRow, diasLimiteProcesando] = await Promise.all([
    // A verificar por un humano — siempre visibles, sin filtrar por mes. Además
    // de las transferencias bancarias avisadas, entran los pagos que un webhook
    // dejó PROCESANDO por discrepancia de monto (metodo MERCADOPAGO o null). Se
    // excluye TALO_CVU: son intenciones de pago abiertas, no confirmables a mano.
    prisma.pago.findMany({
      where: {
        estado: "PROCESANDO",
        OR: [{ metodo: null }, { metodo: { not: "TALO_CVU" } }],
      },
      select: selectPago,
      orderBy: { updated_at: "desc" },
      take: 100,
    }),
    prisma.pago.findMany({
      where: { mes: mesElegido, anio: anioElegido },
      select: selectPago,
      orderBy: [{ estado: "asc" }, { cuenta: { descripcion: "asc" } }],
      take: 500,
    }),
    // Cuentas activas que todavía no tienen pago cargado este mes → registro
    // manual. El filtro `pagos: { none: ... }` resuelve en SQL lo que antes se
    // computaba en JS con el resultado de la query anterior (y sin el borde del
    // take: 500 truncando el set de exclusión).
    prisma.cuenta.findMany({
      where: {
        estado: { in: ["ACTIVA", "SUSPENDIDA_PAGO"] },
        pagos: { none: { mes: mesElegido, anio: anioElegido } },
      },
      select: {
        id: true, descripcion: true, estado: true, costo_mensual: true,
        perfil: { select: { nombre: true } },
      },
      orderBy: { descripcion: "asc" },
      take: 500,
    }),
    // Tarifa vigente: fallback de importe para cuentas sin costo_mensual propio
    // (mismo criterio que el cierre mensual al crear los pagos del mes).
    prisma.tarifaHistorico.findFirst({ orderBy: { vigente_desde: "desc" } }),
    getParam("DIAS_VENCE_AVISO_TRANSFERENCIA", DIAS_VENCE_AVISO_TRANSFERENCIA),
  ]);

  const tarifaVigente = Number(tarifaRow?.monto ?? TARIFA_FALLBACK_PESOS);

  const totalCobrado = pagos
    .filter((p) => p.estado === "PAGADO")
    .reduce((s, p) => s + Number(p.importe), 0);

  const totalPendiente = pagos
    .filter((p) => p.estado !== "PAGADO")
    .reduce((s, p) => s + Number(p.importe), 0);

  type PagoRow = (typeof pagos)[number];

  const editarPagoProps = (p: PagoRow) => ({
    id: p.id,
    mes: p.mes,
    anio: p.anio,
    importe: Number(p.importe),
    estado: p.estado,
    metodo: p.metodo ?? null,
    cuentaNombre: p.cuenta.perfil.nombre,
    cuentaDesc: p.cuenta.descripcion,
  });

  const pagosColumns: Column<PagoRow>[] = [
    {
      id: "cliente",
      header: "Cliente",
      cell: (p) => <span className="font-medium text-white">{p.cuenta.perfil.nombre}</span>,
    },
    {
      id: "servicio",
      header: "Servicio",
      cell: (p) => (
        <span className="block text-slate-300 max-w-[160px] truncate">{p.cuenta.descripcion}</span>
      ),
    },
    {
      id: "importe",
      header: "Importe",
      cell: (p) => <span className="text-white">${Number(p.importe).toLocaleString("es-AR")}</span>,
    },
    {
      id: "estado",
      header: "Estado",
      cell: (p) => {
        const estado = estadoConfig(p.estado);
        return (
          <span className={`text-xs font-semibold px-2 py-1 rounded-full ${estado.bg}`}>
            {estado.label}
          </span>
        );
      },
    },
    {
      id: "metodo",
      header: "Método",
      cell: (p) => (
        <span className="text-slate-300">{p.metodo ? METODO_LABELS[p.metodo] ?? p.metodo : "—"}</span>
      ),
    },
    {
      id: "acreditado",
      header: "Acreditado",
      cell: (p) => (
        <span className="text-slate-400 text-xs">
          {p.acreditado_en ? new Date(p.acreditado_en).toLocaleDateString("es-AR") : "—"}
        </span>
      ),
    },
    {
      id: "acciones",
      header: "Acciones",
      srOnlyHeader: true,
      cell: (p) => <EditarPagoDialog pago={editarPagoProps(p)} />,
    },
  ];

  const renderPagoCard = (p: PagoRow) => {
    const estado = estadoConfig(p.estado);
    return (
      <div className="bg-industrial-800 border border-industrial-700 rounded-xl px-4 py-3">
        <div className="flex items-start justify-between gap-3 mb-2">
          <div className="min-w-0">
            <p className="font-semibold text-white truncate">{p.cuenta.perfil.nombre}</p>
            <p className="text-sm text-slate-400 truncate">{p.cuenta.descripcion}</p>
          </div>
          <span className={`shrink-0 text-xs font-semibold px-2 py-1 rounded-full ${estado.bg}`}>
            {estado.label}
          </span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-white font-bold">${Number(p.importe).toLocaleString("es-AR")}</span>
          <div className="flex items-center gap-3">
            <span className="text-slate-400 text-xs">
              {p.metodo ? METODO_LABELS[p.metodo] ?? p.metodo : "—"}
              {p.acreditado_en && ` · ${new Date(p.acreditado_en).toLocaleDateString("es-AR")}`}
            </span>
            <EditarPagoDialog pago={editarPagoProps(p)} />
          </div>
        </div>
      </div>
    );
  };

  const sinDatos =
    pagos.length === 0 &&
    cuentasSinPago.length === 0 &&
    transferenciasPendientes.length === 0;

  return (
    <section aria-labelledby="pagos-heading" className="space-y-8">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <h1 id="pagos-heading" className="text-2xl font-bold text-white">
          Pagos — {MESES[mesElegido]}/{anioElegido}
        </h1>

        {/* Selector de mes/año + export */}
        <form method="GET" className="flex items-center gap-2 flex-wrap">
          <label htmlFor="select-mes" className="sr-only">Mes</label>
          <select
            id="select-mes"
            name="mes"
            defaultValue={mesElegido}
            aria-label="Mes"
            className="bg-industrial-700 border border-industrial-600 text-white rounded-lg px-3 py-2 text-sm min-h-[44px]"
          >
            {MESES.slice(1).map((m, i) => (
              <option key={i + 1} value={i + 1}>{m}</option>
            ))}
          </select>
          <label htmlFor="select-anio" className="sr-only">Año</label>
          <select
            id="select-anio"
            name="anio"
            defaultValue={anioElegido}
            aria-label="Año"
            className="bg-industrial-700 border border-industrial-600 text-white rounded-lg px-3 py-2 text-sm min-h-[44px]"
          >
            {Array.from({ length: 4 }, (_, i) => ahora.getFullYear() - 1 + i).map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
          <button
            type="submit"
            aria-label="Ver pagos del mes seleccionado"
            className="bg-industrial-700 hover:bg-industrial-600 border border-industrial-600 text-white px-4 py-2 rounded-lg text-sm min-h-[44px] transition-colors"
          >
            Ver
          </button>
          {/* El export ya no es exclusivo del panel admin: el agente de cobranza
              también necesita bajarse la planilla (ver gate de /api/admin/export). */}
          <a
            href={`/api/admin/export?tipo=pagos&mes=${mesElegido}&anio=${anioElegido}`}
            aria-label={`Exportar pagos de ${MESES[mesElegido]}/${anioElegido} a Excel`}
            className="bg-industrial-700 hover:bg-industrial-600 text-slate-300 font-medium px-3 py-2 rounded-lg min-h-[44px] flex items-center text-sm transition-colors"
          >
            ↓ Excel
          </a>
        </form>
      </div>

      {/* ── Transferencias bancarias a verificar ─────────────────────────────── */}
      {transferenciasPendientes.length > 0 && (
        <div>
          <div className="flex items-center gap-3 mb-3">
            <h2 className="text-lg font-semibold text-white">Transferencias a verificar</h2>
            <span className="bg-orange-500 text-slate-900 text-xs font-bold px-2 py-0.5 rounded-full">
              {transferenciasPendientes.length}
            </span>
          </div>

          <div className="bg-amber-900/20 border border-amber-700 rounded-xl p-4 mb-3 text-sm text-amber-300">
            <strong>¿Qué hacer?</strong> Abrí el homebanking o la app del banco y
            buscá la transferencia con el código que figura acá. Si la encontrás,
            hacé clic en &laquo;Confirmar pago&raquo;. Si todavía no aparece, esperá unos
            minutos — a veces las transferencias demoran.
          </div>

          <div className="space-y-3">
            {transferenciasPendientes.map((p) => (
              <div
                key={p.id}
                className="bg-industrial-800 border border-amber-700/50 rounded-xl px-5 py-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <p className="font-semibold text-white truncate">{p.cuenta.perfil.nombre}</p>
                    <p className="text-sm text-slate-400 truncate">{p.cuenta.descripcion}</p>
                    <div className="flex flex-wrap items-center gap-3 mt-2">
                      <span className="text-white font-bold">
                        ${Number(p.importe).toLocaleString("es-AR")}
                      </span>
                      <span className="text-xs text-slate-400">
                        {new Intl.DateTimeFormat("es-AR", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        }).format(new Date(p.updated_at))}
                      </span>
                      <DiasProcesandoBadge
                        dias={diasEnProcesando(p.procesando_desde ?? p.updated_at, ahora)}
                        limite={diasLimiteProcesando}
                      />
                    </div>
                    {p.ref_externa && (
                      <div className="mt-2">
                        <span className="text-xs text-slate-400">
                          Buscá en el banco el concepto:{" "}
                        </span>
                        <span className="font-mono font-bold text-orange-400 text-sm">
                          {p.ref_externa}
                        </span>
                      </div>
                    )}
                  </div>
                  <ConfirmarTransferenciaForm pagoId={p.id} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Resumen del mes ──────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-4">
        <div className="bg-green-900/30 border border-green-800 rounded-xl p-4">
          <p className="text-2xl font-bold text-green-300">
            ${totalCobrado.toLocaleString("es-AR")}
          </p>
          <p className="text-sm text-green-400 mt-1">Cobrado</p>
        </div>
        <div className="bg-amber-900/30 border border-amber-800 rounded-xl p-4">
          <p className="text-2xl font-bold text-amber-300">
            ${totalPendiente.toLocaleString("es-AR")}
          </p>
          <p className="text-sm text-amber-400 mt-1">Pendiente / Vencido</p>
        </div>
      </div>

      {/* ── Pagos del mes ────────────────────────────────────────────────────── */}
      {pagos.length > 0 && (
        <div>
          <h2 className="text-lg font-semibold text-white mb-3">
            Pagos registrados ({pagos.length})
          </h2>

          <DataTable
            columns={pagosColumns}
            rows={pagos}
            keyExtractor={(p) => p.id}
            caption="Pagos registrados del mes"
            renderCard={renderPagoCard}
          />
        </div>
      )}

      {/* ── Cuentas sin pago — registro manual ──────────────────────────────── */}
      {cuentasSinPago.length > 0 && (
        <div>
          <h2 className="text-lg font-semibold text-white mb-3">
            Sin pago registrado ({cuentasSinPago.length})
          </h2>
          <div className="space-y-3">
            {cuentasSinPago.map((c) => (
              <div
                key={c.id}
                className={`bg-industrial-800 rounded-xl border px-5 py-4 flex items-center justify-between gap-4 ${
                  c.estado === "SUSPENDIDA_PAGO" ? "border-amber-700/50" : "border-industrial-700"
                }`}
              >
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-medium text-white">{c.descripcion}</p>
                    {c.estado === "SUSPENDIDA_PAGO" && (
                      <span className="text-xs font-bold text-amber-400 bg-amber-900/40 border border-amber-700/50 px-1.5 py-0.5 rounded">
                        SUSPENDIDA
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-400">{c.perfil.nombre}</p>
                </div>
                {/* H3: costo_mensual null significa "usa la tarifa estándar" —
                    sin el fallback, Number(null) === 0 registraba pagos de $0. */}
                <PagoManualBulkForm
                  cuentaId={c.id}
                  mes={mesElegido}
                  anio={anioElegido}
                  importe={Number(c.costo_mensual ?? tarifaVigente)}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* El empty-state contempla las tres secciones: con transferencias
          pendientes y sin pagos del mes, antes se veía la bandeja Y el cartel
          de "no hay datos" al mismo tiempo. */}
      {sinDatos && <p className="text-slate-400">No hay datos para este período.</p>}

      {cfg.mostrarTutorial && (
        <TutorialContextual
          section="pagos"
          titulo="Guía rápida — Pagos"
          steps={TUTORIAL_PAGOS}
          sobreNavInferior={cfg.navInferiorMobile}
        />
      )}
    </section>
  );
}

export default PagosVista;
