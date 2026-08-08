"use client";

import { useActionState, useEffect, useState } from "react";
import { CheckCheck, ListChecks, ShieldAlert } from "lucide-react";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/ui/cn";
import { conSigno, cuentas, distintivoConfianza, pesos } from "@/lib/padron/presentacion";
import type { EstadoAccionPadron } from "@/lib/padron/tipos";
import type { CasoPadron } from "@/lib/padron/vista";
import { decidirVinculos } from "@/app/admin/padron/actions";
import { Distintivo } from "./Distintivo";

/**
 * La cola de decisiones: una fila por contacto de Treinta que todavía no se
 * resolvió.
 *
 * TODO EL FORMULARIO ES ESTADO DE REACT, no campos del DOM. Dos razones, las
 * dos importantes:
 *
 *   · React 19 resetea el formulario en cada envío. Con inputs no controlados,
 *     un error del servidor borraría las 30 decisiones recién tildadas y habría
 *     que rehacerlas a mano. Con estado propio, un envío fallido no pierde nada.
 *   · Los filtros sacan filas del DOM. Si los controles visibles fueran los
 *     campos del formulario, tildar diez contactos y después filtrar mandaría
 *     sólo los que quedaron a la vista, en silencio. Los campos que se envían
 *     se generan aparte, a partir del estado, y no dependen de qué se ve.
 */

const OPCIONES_CONFIANZA: { valor: string; texto: string }[] = [
  { valor: "TODAS", texto: "Toda la cola" },
  { valor: "ALTA", texto: "Seguro" },
  { valor: "MEDIA_CONFIRMADA", texto: "Casi seguro" },
  { valor: "MEDIA", texto: "Hay que mirarlo" },
  { valor: "BAJA", texto: "Parecido flojo" },
];

/** Las dos salidas que no son "es este titular", más el descarte de la lista. */
const OPCIONES_SIN_TITULAR: { valor: string; texto: string }[] = [
  // `descartar` es la memoria negativa: "revisé la lista y no era ninguno".
  // Sin una opción en pantalla el estado existiría en la base y sería
  // inalcanzable, y el contacto volvería a ofrecer los mismos candidatos
  // rechazados en cada importación.
  { valor: "descartar", texto: "Ninguno de estos — descartar los candidatos" },
  { valor: "sin_cliente", texto: "Ninguno — hay que darlo de alta" },
  { valor: "ignorar", texto: "Ninguno — no es cliente de abono" },
];

function accionPorDefecto(caso: CasoPadron): string {
  return caso.firme && caso.elegido ? `vincular:${caso.elegido.perfil_id}` : "";
}

function estadoInicial(casos: CasoPadron[]) {
  const acciones: Record<string, string> = {};
  const seleccion = new Set<string>();
  for (const caso of casos) {
    acciones[caso.contacto] = accionPorDefecto(caso);
    // Sólo lo que el sistema ya da por firme llega tildado. Tildar lo ambiguo
    // convertiría "revisar" en "apretar guardar", que es justo lo que esta
    // pantalla viene a evitar.
    if (caso.firme) seleccion.add(caso.contacto);
  }
  return { acciones, seleccion };
}

export function ColaDecisiones({
  casos,
  periodoLargo,
  onVerLineas,
}: {
  casos: CasoPadron[];
  periodoLargo: string;
  onVerLineas: (caso: CasoPadron) => void;
}) {
  // Se calcula UNA vez por montaje. Cuando el servidor manda una cola distinta
  // —se guardó un lote, se importó otra planilla— el componente se remonta
  // entero: la pantalla lo monta con una `key` derivada de qué contactos hay.
  // Es la forma que React recomienda para resetear estado ante props nuevas, y
  // acá además es la correcta por dominio: los contactos que ya se decidieron
  // salieron de esta lista y arrastrar su selección no significaría nada.
  const [inicial] = useState(() => estadoInicial(casos));
  const [acciones, setAcciones] = useState(inicial.acciones);
  const [seleccion, setSeleccion] = useState(inicial.seleccion);
  const [notas, setNotas] = useState<Record<string, string>>({});
  const [filtroConfianza, setFiltroConfianza] = useState("TODAS");
  const [soloConDiferencia, setSoloConDiferencia] = useState(false);

  const [estado, enviar, guardando] = useActionState<EstadoAccionPadron | null, FormData>(
    decidirVinculos,
    null,
  );
  const toast = useToast();

  useEffect(() => {
    if (estado?.ok) toast({ title: "Decisiones guardadas", description: estado.ok });
  }, [estado, toast]);

  const visibles = casos.filter((caso) => {
    if (filtroConfianza !== "TODAS" && caso.confianza !== filtroConfianza) return false;
    // Se filtra por la diferencia de la PROPUESTA, no por la del titular que se
    // esté eligiendo en ese momento: si no, la fila desaparecería de abajo del
    // cursor justo mientras se la resuelve.
    if (soloConDiferencia && (caso.diferencia === null || caso.diferencia === 0)) return false;
    return true;
  });

  const tildadas = casos.filter((c) => seleccion.has(c.contacto));
  const sinElegir = tildadas.filter((c) => !acciones[c.contacto]);
  const hayFiltro = filtroConfianza !== "TODAS" || soloConDiferencia;

  function alternar(contacto: string) {
    setSeleccion((previa) => {
      const proxima = new Set(previa);
      if (proxima.has(contacto)) proxima.delete(contacto);
      else proxima.add(contacto);
      return proxima;
    });
  }

  function alternarVisibles() {
    const todasTildadas = visibles.every((c) => seleccion.has(c.contacto));
    setSeleccion((previa) => {
      const proxima = new Set(previa);
      for (const caso of visibles) {
        if (todasTildadas) proxima.delete(caso.contacto);
        else proxima.add(caso.contacto);
      }
      return proxima;
    });
  }

  /** Cuentas del titular que está elegido AHORA en el desplegable de esa fila. */
  function cuentasElegidas(caso: CasoPadron): number | null {
    const valor = acciones[caso.contacto] ?? "";
    if (!valor.startsWith("vincular:")) return null;
    const perfilId = valor.slice("vincular:".length);
    return caso.candidatos.find((c) => c.perfil_id === perfilId)?.cuentasEnPortal ?? null;
  }

  const columnas: Column<CasoPadron>[] = [
    {
      id: "seleccion",
      header: "Incluir en el lote",
      srOnlyHeader: true,
      className: "w-12",
      cell: (caso) => (
        <label className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center">
          <input
            type="checkbox"
            checked={seleccion.has(caso.contacto)}
            onChange={() => alternar(caso.contacto)}
            className="h-5 w-5 cursor-pointer accent-tactical-500"
          />
          <span className="sr-only">Incluir «{caso.contacto}» en el lote a guardar</span>
        </label>
      ),
    },
    {
      id: "contacto",
      header: "Contacto en Treinta",
      cell: (caso) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{caso.contacto}</p>
          <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
            Le factura {cuentas(caso.cuentasEnTreinta)} · {pesos(caso.importeEnTreinta)}
          </p>
          {caso.conflictoTitular && (
            <p className="mt-1 inline-flex items-center gap-1 text-xs text-amber-300">
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              Los códigos de este contacto caen en titulares distintos
            </p>
          )}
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
      header: "Qué hacemos",
      className: "min-w-[19rem]",
      cell: (caso) => (
        <div className="space-y-2">
          <Select
            aria-label={`Qué hacemos con ${caso.contacto}`}
            value={acciones[caso.contacto] ?? ""}
            onChange={(e) => setAcciones((previas) => ({ ...previas, [caso.contacto]: e.target.value }))}
            className="text-sm"
          >
            <option value="">Elegí qué hacer…</option>
            {caso.candidatos.map((candidato) => (
              <option key={candidato.perfil_id} value={`vincular:${candidato.perfil_id}`}>
                {candidato.etiqueta}
              </option>
            ))}
            {OPCIONES_SIN_TITULAR.map((opcion) => (
              <option key={opcion.valor} value={opcion.valor}>
                {opcion.texto}
              </option>
            ))}
          </Select>

          {seleccion.has(caso.contacto) && (
            <Input
              type="text"
              maxLength={500}
              placeholder="Nota (opcional): por qué lo resolviste así"
              value={notas[caso.contacto] ?? ""}
              onChange={(e) => setNotas((previas) => ({ ...previas, [caso.contacto]: e.target.value }))}
              aria-label={`Nota sobre ${caso.contacto}`}
              className="!py-2 text-xs"
            />
          )}
        </div>
      ),
    },
    {
      id: "portal",
      header: "Cuentas en el portal",
      align: "right",
      cell: (caso) => {
        const enPortal = cuentasElegidas(caso);
        return (
          <span className="tabular-nums text-slate-200">{enPortal === null ? "—" : enPortal}</span>
        );
      },
    },
    {
      id: "delta",
      header: "Δ",
      align: "right",
      cell: (caso) => {
        const enPortal = cuentasElegidas(caso);
        if (enPortal === null) return <span className="text-slate-400">—</span>;
        const delta = caso.cuentasEnTreinta - enPortal;
        return (
          <span
            className={cn(
              "tabular-nums font-semibold",
              delta === 0 ? "text-emerald-300" : "text-amber-300",
            )}
            title={
              delta === 0
                ? "Coinciden las cuentas de los dos sistemas"
                : "Las cuentas no coinciden: revisá cuáles sobran o cuáles ya se pagaron"
            }
          >
            {conSigno(delta)}
          </span>
        );
      },
    },
    {
      id: "confianza",
      header: "Confianza",
      align: "right",
      cell: (caso) => <Distintivo datos={distintivoConfianza(caso.confianza)} />,
    },
  ];

  return (
    <section aria-labelledby="cola-decisiones" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="cola-decisiones" className="text-lg font-bold text-white">
            Para decidir
            <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
              {casos.length}
            </span>
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Cada fila es un contacto al que Treinta le factura {periodoLargo}. Decidí a qué cliente del portal
            corresponde, o cerralo sin cliente.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="filtro-confianza" className="text-xs font-semibold text-slate-400">
              Confianza
            </label>
            <Select
              id="filtro-confianza"
              value={filtroConfianza}
              onChange={(e) => setFiltroConfianza(e.target.value)}
              className="!w-auto !py-2 text-sm"
            >
              {OPCIONES_CONFIANZA.map((o) => (
                <option key={o.valor} value={o.valor}>
                  {o.texto}
                </option>
              ))}
            </Select>
          </div>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={soloConDiferencia}
              onChange={(e) => setSoloConDiferencia(e.target.checked)}
              className="h-5 w-5 cursor-pointer accent-tactical-500"
            />
            Sólo los que no cuadran en cuentas
          </label>
        </div>
      </div>

      <form action={enviar} className="space-y-3">
        <DataTable
          columns={columnas}
          rows={visibles}
          keyExtractor={(caso) => caso.contacto}
          caption={`Contactos de Treinta pendientes de decisión para ${periodoLargo}`}
          emptyState={
            hayFiltro ? (
              <EmptyState
                icon={ListChecks}
                title="Ningún contacto entra en ese filtro"
                description="Probá con otra confianza o sacá el filtro de diferencias."
                action={{
                  label: "Ver toda la cola",
                  onClick: () => {
                    setFiltroConfianza("TODAS");
                    setSoloConDiferencia(false);
                  },
                }}
              />
            ) : (
              <EmptyState
                icon={CheckCheck}
                tone="success"
                eyebrow="Todo conciliado"
                title="No queda ningún contacto por decidir"
                description="Todos los contactos de esta planilla tienen su vínculo resuelto."
              />
            )
          }
          renderCard={(caso) => (
            <Card className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-white">{caso.contacto}</p>
                  <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
                    Le factura {cuentas(caso.cuentasEnTreinta)} · {pesos(caso.importeEnTreinta)}
                  </p>
                </div>
                <Distintivo datos={distintivoConfianza(caso.confianza)} />
              </div>

              <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={seleccion.has(caso.contacto)}
                  onChange={() => alternar(caso.contacto)}
                  className="h-5 w-5 cursor-pointer accent-tactical-500"
                />
                Incluir en el lote a guardar
              </label>

              <Select
                aria-label={`Qué hacemos con ${caso.contacto}`}
                value={acciones[caso.contacto] ?? ""}
                onChange={(e) => setAcciones((previas) => ({ ...previas, [caso.contacto]: e.target.value }))}
                className="text-sm"
              >
                <option value="">Elegí qué hacer…</option>
                {caso.candidatos.map((candidato) => (
                  <option key={candidato.perfil_id} value={`vincular:${candidato.perfil_id}`}>
                    {candidato.etiqueta}
                  </option>
                ))}
                {OPCIONES_SIN_TITULAR.map((opcion) => (
                  <option key={opcion.valor} value={opcion.valor}>
                    {opcion.texto}
                  </option>
                ))}
              </Select>

              {seleccion.has(caso.contacto) && (
                <Input
                  type="text"
                  maxLength={500}
                  placeholder="Nota (opcional)"
                  value={notas[caso.contacto] ?? ""}
                  onChange={(e) => setNotas((previas) => ({ ...previas, [caso.contacto]: e.target.value }))}
                  aria-label={`Nota sobre ${caso.contacto}`}
                  className="!py-2 text-xs"
                />
              )}

              <button
                type="button"
                onClick={() => onVerLineas(caso)}
                className="min-h-[44px] text-xs font-semibold text-orange-400 transition-colors hover:text-orange-300"
              >
                Ver las {caso.filas.length} líneas del export
              </button>
            </Card>
          )}
        />

        {/*
          Lo que realmente se envía. Se genera desde el estado y no desde los
          controles visibles: así una fila tildada viaja aunque un filtro la
          haya sacado de la pantalla.
        */}
        {casos.map((caso, indice) =>
          seleccion.has(caso.contacto) ? (
            <div key={caso.contacto} hidden>
              <input type="hidden" name="fila" value={indice} />
              <input type="hidden" name={`contacto-${indice}`} value={caso.contacto} />
              <input type="hidden" name={`accion-${indice}`} value={acciones[caso.contacto] ?? ""} />
              <input type="hidden" name={`notas-${indice}`} value={notas[caso.contacto] ?? ""} />
            </div>
          ) : null,
        )}

        {estado?.error && (
          <p role="alert" className="rounded-lg border border-red-800/60 bg-red-950/30 px-4 py-3 text-sm text-red-200">
            {estado.error}
          </p>
        )}

        {sinElegir.length > 0 && (
          <p role="status" className="text-sm text-amber-200">
            Falta elegir qué hacer con {sinElegir.length} contacto(s) tildado(s):{" "}
            {sinElegir.map((c) => c.contacto).join(", ")}.
          </p>
        )}

        <Card muted className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
            <span className="font-semibold tabular-nums">{tildadas.length} tildado(s)</span>
            <button
              type="button"
              onClick={alternarVisibles}
              disabled={visibles.length === 0}
              className="min-h-[44px] text-xs font-semibold text-orange-400 transition-colors hover:text-orange-300 disabled:cursor-not-allowed disabled:text-slate-400"
            >
              {visibles.length > 0 && visibles.every((c) => seleccion.has(c.contacto))
                ? `Destildar los ${visibles.length} que se ven`
                : `Tildar los ${visibles.length} que se ven`}
            </button>
          </div>

          <div className="w-full sm:w-auto">
            <Button
              type="submit"
              isLoading={guardando}
              loadingText="Guardando..."
              disabled={tildadas.length === 0 || sinElegir.length > 0}
            >
              Guardar {tildadas.length} decisión(es)
            </Button>
          </div>
        </Card>
      </form>
    </section>
  );
}

export default ColaDecisiones;
