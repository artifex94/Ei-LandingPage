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
import {
  conSigno,
  cuentas,
  distintivoConfianza,
  explicacionDiferencia,
  pesos,
} from "@/lib/padron/presentacion";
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

/** Cuántos nombres entran en un aviso antes de que deje de leerse. */
const MAX_NOMBRES_EN_AVISO = 5;

/** "A, B, C y 12 más": la cola puede traer 98 filas y el aviso, no. */
function listaCorta(casos: CasoPadron[]): string {
  const nombres = casos.map((c) => c.contacto);
  if (nombres.length <= MAX_NOMBRES_EN_AVISO) return nombres.join(", ");
  return `${nombres.slice(0, MAX_NOMBRES_EN_AVISO).join(", ")} y ${nombres.length - MAX_NOMBRES_EN_AVISO} más`;
}

function accionPorDefecto(caso: CasoPadron): string {
  return caso.firme && caso.elegido ? `vincular:${caso.elegido.perfil_id}` : "";
}

function estadoInicial(casos: CasoPadron[]) {
  const acciones: Record<string, string> = {};
  const notas: Record<string, string> = {};
  const seleccion = new Set<string>();
  for (const caso of casos) {
    acciones[caso.contacto] = accionPorDefecto(caso);
    // La nota que ya estaba guardada arranca cargada. Si no viajara de vuelta,
    // guardar la fila la pisaría con null: el formulario manda el estado
    // COMPLETO de la fila, no una edición parcial de lo que se tocó.
    if (caso.notaGuardada) notas[caso.contacto] = caso.notaGuardada;
    // Sólo lo que el sistema ya da por firme llega tildado. Tildar lo ambiguo
    // convertiría "revisar" en "apretar guardar", que es justo lo que esta
    // pantalla viene a evitar.
    if (caso.firme) seleccion.add(caso.contacto);
  }
  return { acciones, notas, seleccion };
}

/**
 * La diferencia de cuentas entre los dos sistemas, con lo que significa escrito.
 *
 * El número va con su explicación al lado y no escondida en un `title`: la
 * pantalla se usa desde el celular y la tablet, donde no hay hover, y es la
 * columna sobre la que se decide si el contacto es o no ese cliente.
 */
function Diferencia({ caso, enPortal }: { caso: CasoPadron; enPortal: number | null }) {
  if (enPortal === null) {
    return (
      <span className="text-slate-400">
        —<span className="sr-only"> sin titular elegido todavía</span>
      </span>
    );
  }

  const delta = caso.cuentasEnTreinta - enPortal;
  return (
    <span
      className={cn("tabular-nums font-semibold", delta === 0 ? "text-emerald-300" : "text-amber-300")}
      title={explicacionDiferencia(delta)}
    >
      {conSigno(delta)}
      <span className="sr-only">: {explicacionDiferencia(delta)}</span>
    </span>
  );
}

/** La nota que quedó de una decisión que se deshizo: se ve y vuelve a viajar. */
function NotaGuardada({ texto }: { texto: string }) {
  return (
    <p className="text-xs text-slate-400">
      <span className="font-semibold text-slate-300">Nota guardada:</span> “{texto}”
    </p>
  );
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
  const [notas, setNotas] = useState<Record<string, string>>(inicial.notas);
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
  // El caso inverso: hay una decisión elegida pero la fila quedó destildada a
  // mano. No se manda —destildar es una intención explícita— pero se avisa, que
  // es lo que faltaba cuando el trabajo manual se descartaba en silencio.
  const elegidosSinTildar = casos.filter((c) => !seleccion.has(c.contacto) && acciones[c.contacto]);
  const hayFiltro = filtroConfianza !== "TODAS" || soloConDiferencia;

  function alternar(contacto: string) {
    setSeleccion((previa) => {
      const proxima = new Set(previa);
      if (proxima.has(contacto)) proxima.delete(contacto);
      else proxima.add(contacto);
      return proxima;
    });
  }

  /**
   * Elegir qué hacer con un contacto lo mete en el lote.
   *
   * Sin esto, resolver a mano las 32 filas ambiguas —que es el trabajo caro de
   * la pantalla, y el que la cola pone PRIMERO— no cambiaba nada: al guardar
   * viajaban sólo las que venían tildadas de fábrica y lo elegido se descartaba
   * sin un solo mensaje. Elegir un titular ES decir "quiero guardar esto"; el
   * tilde queda para poder sacarlo del lote a propósito.
   */
  function elegirAccion(contacto: string, valor: string) {
    setAcciones((previas) => ({ ...previas, [contacto]: valor }));
    setSeleccion((previa) => {
      if (previa.has(contacto) === Boolean(valor)) return previa;
      const proxima = new Set(previa);
      if (valor) proxima.add(contacto);
      else proxima.delete(contacto);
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
            onChange={(e) => elegirAccion(caso.contacto, e.target.value)}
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

          {seleccion.has(caso.contacto) ? (
            <Input
              type="text"
              maxLength={500}
              placeholder="Nota (opcional): por qué lo resolviste así"
              value={notas[caso.contacto] ?? ""}
              onChange={(e) => setNotas((previas) => ({ ...previas, [caso.contacto]: e.target.value }))}
              aria-label={`Nota sobre ${caso.contacto}`}
              className="!py-2 text-xs"
            />
          ) : (
            caso.notaGuardada && <NotaGuardada texto={caso.notaGuardada} />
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
      header: "Diferencia en cuentas",
      align: "right",
      cell: (caso) => <Diferencia caso={caso} enPortal={cuentasElegidas(caso)} />,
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
            corresponde, o cerralo sin cliente. En cuanto elegís, la fila entra en el lote a guardar.
          </p>
          <p className="mt-1 text-sm text-slate-400">
            «Diferencia en cuentas» es cuántas cuentas le factura Treinta de más (+) o de menos (−) que las que
            el cliente tiene en el portal.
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
          /*
            La tarjeta tiene que traer TODO lo que trae la fila. Es la única de
            las cuatro tablas de esta pantalla sobre la que se decide algo, y en
            el celular se decidía a ciegas: sin las cuentas del portal, sin la
            diferencia y sin el aviso de conflicto de titular, confirmar el
            cliente equivocado no tenía ninguna señal en contra.
          */
          renderCard={(caso) => {
            const enPortal = cuentasElegidas(caso);
            return (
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

                {caso.conflictoTitular && (
                  <p className="inline-flex items-start gap-1 text-xs text-amber-300">
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    Los códigos de este contacto caen en titulares distintos
                  </p>
                )}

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
                  onChange={(e) => elegirAccion(caso.contacto, e.target.value)}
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

                <p className="text-xs text-slate-400 tabular-nums">
                  Cuentas en el portal: <span className="text-slate-200">{enPortal ?? "—"}</span>
                  {enPortal !== null && (
                    <>
                      {" · "}
                      <span
                        className={cn(
                          "font-semibold",
                          caso.cuentasEnTreinta - enPortal === 0 ? "text-emerald-300" : "text-amber-300",
                        )}
                      >
                        {conSigno(caso.cuentasEnTreinta - enPortal)}
                      </span>{" "}
                      <span className="text-slate-400">
                        {explicacionDiferencia(caso.cuentasEnTreinta - enPortal)}
                      </span>
                    </>
                  )}
                </p>

                {seleccion.has(caso.contacto) ? (
                  <Input
                    type="text"
                    maxLength={500}
                    placeholder="Nota (opcional)"
                    value={notas[caso.contacto] ?? ""}
                    onChange={(e) => setNotas((previas) => ({ ...previas, [caso.contacto]: e.target.value }))}
                    aria-label={`Nota sobre ${caso.contacto}`}
                    className="!py-2 text-xs"
                  />
                ) : (
                  caso.notaGuardada && <NotaGuardada texto={caso.notaGuardada} />
                )}

                <button
                  type="button"
                  onClick={() => onVerLineas(caso)}
                  className="min-h-[44px] text-xs font-semibold text-orange-400 transition-colors hover:text-orange-300"
                >
                  Ver las {caso.filas.length} líneas del export
                </button>
              </Card>
            );
          }}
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
            Falta elegir qué hacer con {sinElegir.length} contacto(s) tildado(s): {listaCorta(sinElegir)}.
          </p>
        )}

        {elegidosSinTildar.length > 0 && (
          <p role="status" className="text-sm text-amber-200">
            {elegidosSinTildar.length} contacto(s) tienen una decisión elegida pero están destildados, así que
            NO se van a guardar: {listaCorta(elegidosSinTildar)}.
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
