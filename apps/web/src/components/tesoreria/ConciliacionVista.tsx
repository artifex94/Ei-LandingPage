import Link from "next/link";
import { prisma } from "@/lib/prisma/client";
import {
  proponerMatchesCobros,
  type CobroConciliable,
  type MovimientoConciliable,
} from "@/lib/conciliacion-bancaria";
import { ImportarExtractoForm } from "@/components/admin/ImportarExtractoForm";
import { ConciliacionMovimientosTable, type MovimientoRow } from "@/components/admin/ConciliacionMovimientosTable";
import { configDe, type AudienciaTesoreria } from "./audiencia";

/**
 * Vista de CONCILIACIÓN BANCARIA compartida por `/admin/conciliacion` y
 * `/cobros/conciliacion`.
 *
 * Antes existía solo bajo /cobros: un ADMIN no tenía forma de llegar a la
 * conciliación desde su panel. La lógica de matcheo es la misma
 * (`proponerMatchesCobros`), solo se parametrizó el link de vuelta al módulo.
 *
 * Un crédito puede corresponder a una CUOTA del abono o a una VENTA de la
 * tienda: el cliente avisa las dos con el mismo código EI- y el extracto del
 * banco no las distingue. Por eso los dos universos entran al mismo matcher y
 * cada candidato viaja con su tipo.
 */

const MESES = ["", "Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

export async function ConciliacionVista({ audiencia }: { audiencia: AudienciaTesoreria }) {
  const cfg = configDe(audiencia);

  const [movimientosSinConciliar, pagosPendientes, pedidosPendientes] = await Promise.all([
    prisma.movimientoBancario.findMany({
      where: { conciliado_en: null },
      orderBy: { fecha: "desc" },
      take: 200,
    }),
    // Candidatos: además de los avisados (PROCESANDO) y los del período
    // corriente (PENDIENTE), entran los VENCIDO — el barrido diario puede
    // haber revertido un aviso no confirmado conservando su ref EI-, y la
    // transferencia tardía tiene que poder matchearse contra ese pago
    // (`conciliarMovimientos` ya acepta VENCIDO; el filtro era el único bloqueo).
    //
    // Select fino: el `include` anidado traía la fila completa de Pago MÁS la de
    // Cuenta (proyección sg_*, notas, overrides) por 500 filas, para usar ocho
    // campos.
    prisma.pago.findMany({
      where: { estado: { in: ["PROCESANDO", "PENDIENTE", "VENCIDO"] } },
      select: {
        id: true,
        importe: true,
        ref_externa: true,
        updated_at: true,
        mes: true,
        anio: true,
        cuenta: { select: { descripcion: true, perfil: { select: { nombre: true } } } },
      },
      take: 500,
    }),
    // Ventas de la tienda esperando pago. No se filtra por método: un cliente
    // puede haber empezado por Mercado Pago, arrepentirse y transferir igual.
    prisma.pedido.findMany({
      where: { estado: "PENDIENTE_PAGO" },
      select: {
        id: true,
        numero: true,
        total: true,
        ref_externa: true,
        updated_at: true,
        perfil: { select: { nombre: true } },
      },
      take: 200,
    }),
  ]);

  const etiquetas = new Map<string, string>();

  const cobrosCandidatos: CobroConciliable[] = [
    ...pagosPendientes.map((p) => {
      etiquetas.set(
        `CUOTA:${p.id}`,
        `${p.cuenta.perfil.nombre} — ${p.cuenta.descripcion} — $${Number(p.importe).toLocaleString("es-AR")} (${MESES[p.mes]}/${p.anio})`,
      );
      return {
        tipo: "CUOTA" as const,
        id: p.id,
        importe: Number(p.importe),
        ref_externa: p.ref_externa,
        fecha: p.updated_at,
      };
    }),
    ...pedidosPendientes.map((p) => {
      etiquetas.set(
        `PEDIDO:${p.id}`,
        `${p.perfil.nombre} — Tienda, pedido #${p.numero} — $${Number(p.total).toLocaleString("es-AR")}`,
      );
      return {
        tipo: "PEDIDO" as const,
        id: p.id,
        importe: Number(p.total),
        ref_externa: p.ref_externa,
        fecha: p.updated_at,
      };
    }),
  ];

  const movimientosConciliables: MovimientoConciliable[] = movimientosSinConciliar.map((m) => ({
    id: m.id,
    fecha: m.fecha,
    importe: Number(m.importe),
    descripcion: m.descripcion,
  }));

  const propuestas = proponerMatchesCobros(movimientosConciliables, cobrosCandidatos);
  const propuestaPorId = new Map(propuestas.map((p) => [p.movimiento_id, p]));

  const filas: MovimientoRow[] = movimientosSinConciliar.map((m) => {
    const propuesta = propuestaPorId.get(m.id);
    return {
      id: m.id,
      fechaLabel: new Date(m.fecha).toLocaleDateString("es-AR", { timeZone: "UTC" }),
      importe: Number(m.importe),
      descripcion: m.descripcion,
      clasificacion: propuesta?.clasificacion ?? "sin_match",
      cobroPropuesto: propuesta?.cobro
        ? { tipo: propuesta.cobro.tipo, id: propuesta.cobro.id }
        : null,
      candidatos: (propuesta?.candidatos ?? []).map((c) => ({
        tipo: c.tipo,
        id: c.id,
        label: etiquetas.get(`${c.tipo}:${c.id}`) ?? c.id,
      })),
    };
  });

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-white">Conciliación bancaria</h1>
          <p className="text-sm text-slate-400 mt-1">
            Importá el extracto del homebanking y conciliá las transferencias avisadas sin buscarlas
            una por una.
          </p>
        </div>
        <Link
          href={cfg.pagosHref}
          className="text-sm font-semibold text-orange-400 hover:text-orange-300 transition-colors px-2 py-2 min-h-[44px] flex items-center shrink-0"
        >
          Ver pagos →
        </Link>
      </div>

      <ImportarExtractoForm />

      <ConciliacionMovimientosTable movimientos={filas} />
    </div>
  );
}

export default ConciliacionVista;
