"use client";

import { UserCheck, Unlink, UserPlus } from "lucide-react";
import Card from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { cuentas, distintivoDecision, pesos } from "@/lib/padron/presentacion";
import type { CasoPadron, DecisionFueraDelExport, HuerfanoVista } from "@/lib/padron/vista";
import { BotonDeshacer } from "./BotonDeshacer";
import { Distintivo } from "./Distintivo";

/**
 * Lo que ya se resolvió, aparte de la cola.
 *
 * Se muestra con QUIÉN lo decidió y CUÁNDO. Sin eso, dentro de tres meses nadie
 * puede distinguir un vínculo que puso una persona mirando la ficha de uno que
 * salió de un parecido de nombre — y son cosas de peso muy distinto a la hora
 * de dar de baja a un cliente.
 */
export function DecisionesTomadas({
  casos,
  huerfanos,
  fueraDelExport,
  periodoLargo,
  onVerLineas,
}: {
  casos: CasoPadron[];
  huerfanos: HuerfanoVista[];
  fueraDelExport: DecisionFueraDelExport[];
  periodoLargo: string;
  onVerLineas: (caso: CasoPadron) => void;
}) {
  // "Falta darlo de alta" no es un caso cerrado: Treinta ya le factura y en el
  // portal el cliente no existe. Archivado entre los resueltos —que dicen que
  // "no vuelven a preguntar"— el alta pendiente se pierde de vista, así que se
  // reclama arriba de la tabla y no sólo con un distintivo ámbar entre otros
  // veinte verdes.
  const altas = [
    ...casos.filter((c) => c.decision?.estado === "SIN_CLIENTE").map((c) => c.contacto),
    ...fueraDelExport.filter((d) => d.estado === "SIN_CLIENTE").map((d) => d.contacto),
  ];

  const columnas: Column<CasoPadron>[] = [
    {
      id: "contacto",
      header: "Contacto en Treinta",
      cell: (caso) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{caso.contacto}</p>
          <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
            Le factura {cuentas(caso.cuentasEnTreinta)} · {pesos(caso.importeEnTreinta)}
          </p>
          <button
            type="button"
            onClick={() => onVerLineas(caso)}
            className="mt-1 min-h-[44px] text-xs font-semibold text-orange-400 underline-offset-2 transition-colors hover:text-orange-300 hover:underline"
          >
            Ver las {caso.filas.length} líneas del export
          </button>
        </div>
      ),
    },
    {
      id: "decision",
      header: "Qué se decidió",
      cell: (caso) => (
        <div className="min-w-0 space-y-1">
          {caso.decision && <Distintivo datos={distintivoDecision(caso.decision.estado)} />}
          {caso.elegido && <p className="text-sm text-slate-200">{caso.elegido.nombre}</p>}
          {caso.decision?.notas && <p className="text-xs text-slate-400">“{caso.decision.notas}”</p>}
        </div>
      ),
    },
    {
      id: "quien",
      header: "Quién y cuándo",
      cell: (caso) => (
        <div className="min-w-0 text-xs text-slate-400">
          <p className="text-slate-200">{caso.decision?.por ?? "—"}</p>
          <p className="tabular-nums">{caso.decision?.cuando ?? ""}</p>
        </div>
      ),
    },
    {
      id: "deshacer",
      header: "Deshacer",
      srOnlyHeader: true,
      align: "right",
      cell: (caso) =>
        caso.decision ? <BotonDeshacer vinculoId={caso.decision.vinculoId} contacto={caso.contacto} /> : null,
    },
  ];

  return (
    <section aria-labelledby="decisiones-tomadas" className="space-y-3">
      <div>
        <h2 id="decisiones-tomadas" className="text-lg font-bold text-white">
          Ya resueltos
          <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
            {casos.length}
          </span>
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          Estos contactos no vuelven a preguntar. Si alguno quedó mal, deshacelo y vuelve a la cola.
        </p>
      </div>

      {altas.length > 0 && (
        <Card className="border-amber-700/60 bg-amber-950/25 p-4">
          <div className="flex gap-3">
            <UserPlus className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold text-amber-100">
                {altas.length} contacto(s) esperan que los des de alta en el portal
              </p>
              <p className="text-sm text-amber-200/90">
                Los cerraste como «Falta darlo de alta»: Treinta ya les factura y en el portal no existen. La
                decisión está tomada, pero el alta sigue pendiente — {altas.join(", ")}.
              </p>
            </div>
          </div>
        </Card>
      )}

      {huerfanos.length > 0 && (
        <Card className="border-amber-700/60 bg-amber-950/25 p-4">
          <div className="flex gap-3">
            <Unlink className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
            <div className="min-w-0 space-y-2">
              <p className="text-sm font-semibold text-amber-100">
                {huerfanos.length} decisión(es) apuntan a un cliente que ya no está en el padrón
              </p>
              <p className="text-sm text-amber-200/90">
                El cliente se quedó sin cuentas activas, dejó de ser cliente o se borró. La decisión sigue
                guardada pero no se puede aplicar, así que esos contactos volvieron a la cola. Deshacelas para
                sacarlas del medio.
              </p>
              <ul role="list" className="space-y-2">
                {huerfanos.map((h) => (
                  <li key={h.vinculoId} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 text-sm text-amber-100">
                      {h.contacto}
                      <span className="text-amber-200/80"> → {h.titular ?? "cliente borrado"}</span>
                    </span>
                    <BotonDeshacer vinculoId={h.vinculoId} contacto={h.contacto} />
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Card>
      )}

      <DataTable
        columns={columnas}
        rows={casos}
        keyExtractor={(caso) => caso.contacto}
        caption={`Contactos de Treinta ya resueltos para ${periodoLargo}`}
        emptyState={
          <EmptyState
            icon={UserCheck}
            title="Todavía no resolviste ninguno"
            description="Cuando guardes decisiones en la cola de arriba, van a aparecer acá con quién las tomó y cuándo."
          />
        }
        renderCard={(caso) => (
          <Card className="space-y-2 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-white">{caso.contacto}</p>
                <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
                  Le factura {cuentas(caso.cuentasEnTreinta)} · {pesos(caso.importeEnTreinta)}
                </p>
              </div>
              {caso.decision && <Distintivo datos={distintivoDecision(caso.decision.estado)} />}
            </div>
            {caso.elegido && <p className="text-sm text-slate-200">{caso.elegido.nombre}</p>}
            {caso.decision?.notas && <p className="text-xs text-slate-400">“{caso.decision.notas}”</p>}
            <p className="text-xs text-slate-400">
              {caso.decision?.por ?? "—"} · <span className="tabular-nums">{caso.decision?.cuando ?? ""}</span>
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {caso.decision && <BotonDeshacer vinculoId={caso.decision.vinculoId} contacto={caso.contacto} />}
              <button
                type="button"
                onClick={() => onVerLineas(caso)}
                className="min-h-[44px] text-xs font-semibold text-orange-400 transition-colors hover:text-orange-300"
              >
                Ver las {caso.filas.length} líneas
              </button>
            </div>
          </Card>
        )}
      />

      {fueraDelExport.length > 0 && (
        <Card muted className="space-y-3 p-4">
          <div>
            <h3 className="text-sm font-semibold text-white">
              {fueraDelExport.length} decisión(es) sobre contactos que no vienen en esta planilla
            </h3>
            <p className="mt-1 text-sm text-slate-400">
              La planilla es de deudas: el que pagó el mes no figura. Estas decisiones siguen guardadas y van a
              mandar sobre el matcheo cuando el contacto vuelva a aparecer. Si alguna quedó mal, este es el
              único lugar donde se puede deshacer.
            </p>
          </div>
          <ul role="list" className="space-y-2">
            {fueraDelExport.map((decision) => (
              <li
                key={decision.vinculoId}
                className="flex flex-wrap items-start justify-between gap-2 border-t border-slate-700/60 pt-2 first:border-0 first:pt-0"
              >
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium text-white">{decision.contacto}</p>
                  <Distintivo datos={distintivoDecision(decision.estado)} />
                  {decision.titular && <p className="text-sm text-slate-200">{decision.titular}</p>}
                  {decision.notas && <p className="text-xs text-slate-400">“{decision.notas}”</p>}
                  <p className="text-xs text-slate-400">
                    {decision.por ?? "—"} · <span className="tabular-nums">{decision.cuando ?? ""}</span>
                  </p>
                </div>
                <BotonDeshacer vinculoId={decision.vinculoId} contacto={decision.contacto} />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}

export default DecisionesTomadas;
