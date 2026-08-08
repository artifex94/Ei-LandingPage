"use client";

import React, { useState } from "react";
import { PenLine, Scale, UploadCloud, UserPen } from "lucide-react";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { cn } from "@/lib/ui/cn";
import {
  conSigno,
  cuentas,
  distintivoFaltante,
  explicacionCandidatas,
  explicacionDiferencia,
  faltanCuentas,
  motivoFaltanteDudoso,
} from "@/lib/padron/presentacion";
import {
  propuestasVigentes,
  renombreSugerido,
  resumirDiferencias,
  type AnalisisSoftguard,
  type CuentaSoftguard,
  type PropuestaCuenta,
} from "@/lib/padron/faltantes";
import type { DiferenciaVista } from "@/lib/padron/vista";
import { AltaCuentaFaltanteModal, type AltaPendiente } from "./AltaCuentaFaltanteModal";
import { CuentasDelPortalModal } from "./CuentasDelPortalModal";
import { Distintivo } from "./Distintivo";
import { RenombrarTitularModal, type RenombrePendiente } from "./RenombrarTitularModal";
import { SubirCuentasSoftguardModal } from "./SubirCuentasSoftguardModal";

/**
 * Los titulares a los que no les cuadra la cantidad de cuentas entre los dos
 * sistemas, y qué se puede hacer con cada uno.
 *
 * LA IDEA QUE ORDENA TODA LA SECCIÓN: Treinta dice CUÁNTAS cuentas tiene cada
 * cliente; SoftGuard dice CUÁLES son y con qué código. Con las dos mitades, dar
 * de alta una cuenta faltante deja de ser un tipeo a ciegas y pasa a ser una
 * confirmación. Sin el reporte de SoftGuard la sección igual muestra las
 * diferencias —saber que faltan ya es la mitad del trabajo—, avisando que no se
 * puede saber cuáles son.
 *
 * LOS DOS LADOS DE LA DIFERENCIA NO SE TRATAN IGUAL, y no es una omisión:
 *   · faltan cuentas (Treinta factura más) → hay algo concreto que dar de alta;
 *   · sobran cuentas (el portal tiene más) → hay TRES lecturas posibles y
 *     ninguna se decide desde una pantalla de conciliación. Se explica y listo.
 */

/** El botón chico que repiten las filas: 44px de alto, subrayado al pasar. */
function AccionFila({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-[44px] items-center gap-1.5 text-left text-xs font-semibold text-orange-400 underline-offset-2 transition-colors hover:text-orange-300 hover:underline"
    >
      {children}
    </button>
  );
}

/** Una cuenta de SoftGuard tal como se lee en la propuesta. */
function LineaCandidata({ cuenta }: { cuenta: CuentaSoftguard }) {
  const direccion = [cuenta.calle, cuenta.localidad].filter(Boolean).join(", ");
  return (
    <>
      <span className="font-mono font-semibold text-white">{cuenta.ref}</span>
      <span className="text-slate-300"> · {cuenta.nombre}</span>
      {direccion && <span className="text-slate-400"> · {direccion}</span>}
    </>
  );
}

/**
 * Los dos nombres del mismo cliente, uno arriba del otro.
 *
 * Cuando no significan lo mismo se ofrece renombrar: es lo que hace que el mes
 * que viene el cruce se resuelva solo por nombre idéntico, en vez de depender de
 * nuevo de una decisión guardada a mano.
 */
function Cliente({
  diferencia,
  onRenombrar,
}: {
  diferencia: DiferenciaVista;
  onRenombrar: (renombre: RenombrePendiente) => void;
}) {
  const sugerido = renombreSugerido(diferencia.titular, diferencia.contactos);

  return (
    <div className="min-w-0">
      <p className="font-medium text-white">{diferencia.titular}</p>
      <p className="mt-0.5 text-xs text-slate-400">En Treinta: {diferencia.contactos.join(" · ")}</p>
      {sugerido && (
        <AccionFila
          onClick={() =>
            onRenombrar({
              perfil_id: diferencia.perfil_id,
              actual: diferencia.titular,
              propuesto: sugerido,
            })
          }
        >
          <UserPen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Usar «{sugerido}» también en el portal
            <span className="sr-only"> en lugar de «{diferencia.titular}»</span>
          </span>
        </AccionFila>
      )}
    </div>
  );
}

/** Qué propone el sistema para un titular al que le FALTAN cuentas. */
function Faltantes({
  diferencia,
  propuesta,
  hayReporte,
  onAlta,
}: {
  diferencia: DiferenciaVista;
  /** La propuesta del reporte de SoftGuard, o null si todavía no se subió. */
  propuesta: PropuestaCuenta | null;
  hayReporte: boolean;
  onAlta: (diferencia: DiferenciaVista, candidata: CuentaSoftguard | null) => void;
}) {
  const cargarAMano = (
    <AccionFila onClick={() => onAlta(diferencia, null)}>
      <PenLine className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        Cargarla a mano
        <span className="sr-only"> para {diferencia.titular}</span>
      </span>
    </AccionFila>
  );

  if (!hayReporte) {
    return (
      <div className="space-y-1">
        <p className="text-xs text-slate-300">
          Al portal le {faltanCuentas(diferencia.diferencia)}. Para saber CUÁLES son hace falta el reporte de
          cuentas de SoftGuard.
        </p>
        {cargarAMano}
      </div>
    );
  }

  // Sin propuesta con el reporte cargado es lo mismo que sin candidatas: la
  // cuenta que falta no está en SoftGuard y el código lo tiene que traer alguien.
  if (!propuesta || propuesta.candidatas.length === 0) {
    return (
      <div className="space-y-1.5">
        <Distintivo datos={distintivoFaltante("SIN_CANDIDATA")} />
        <p className="text-xs text-slate-300">
          En SoftGuard no hay ninguna cuenta de este cliente sin importar. Falta el dato que ninguno de los dos
          archivos trae: el <strong className="text-slate-200">código de abonado</strong> (por ejemplo
          ESI-0190). Buscalo en SoftGuard y cargalo a mano.
        </p>
        {cargarAMano}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <Distintivo datos={distintivoFaltante(propuesta.confianza)} />
      {propuesta.motivoDudoso && (
        <p className="text-xs text-amber-200">{motivoFaltanteDudoso(propuesta.motivoDudoso)}</p>
      )}
      {propuesta.confianza === "MEDIA" && (
        <p className="text-xs text-slate-400">
          {explicacionCandidatas(propuesta.candidatas.length, propuesta.faltan)}
        </p>
      )}
      <ul className="space-y-1">
        {propuesta.candidatas.map((candidata) => (
          <li key={candidata.ref} className="text-xs">
            <LineaCandidata cuenta={candidata} />
            <div>
              <AccionFila onClick={() => onAlta(diferencia, candidata)}>
                <span>
                  Dar de alta {candidata.ref}
                  <span className="sr-only"> para {diferencia.titular}</span>
                </span>
              </AccionFila>
            </div>
          </li>
        ))}
      </ul>
      {/*
        El camino manual sigue abierto salvo cuando la propuesta cubre TODO lo
        que falta y nada la pone en duda. Con menos candidatas que faltantes
        —SoftGuard tiene una de las dos— o con el parecido flojo, esconderlo
        dejaba la fila sin ninguna salida.
      */}
      {propuesta.confianza !== "ALTA" && cargarAMano}
    </div>
  );
}

/** Qué se dice de un titular al que le SOBRAN cuentas en el portal. */
function Sobrantes({
  diferencia,
  periodoLargo,
  onVerCuentas,
}: {
  diferencia: DiferenciaVista;
  periodoLargo: string;
  onVerCuentas: (diferencia: DiferenciaVista) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-slate-300">
        El portal le cobra {cuentas(-diferencia.diferencia)} que Treinta no factura de {periodoLargo}. No hay
        nada que dar de alta: hay tres explicaciones posibles y ninguna se decide desde acá.
      </p>
      <AccionFila onClick={() => onVerCuentas(diferencia)}>
        <span>
          Ver sus {diferencia.cuentasEnPortal} cuentas y las 3 explicaciones
          <span className="sr-only"> de {diferencia.titular}</span>
        </span>
      </AccionFila>
    </div>
  );
}

export function SeccionDiferencias({
  diferencias,
  periodoLargo,
  tarifaEstandar,
}: {
  diferencias: DiferenciaVista[];
  periodoLargo: string;
  /** Abono vigente: con eso viene pre-cargada el alta de una cuenta nueva. */
  tarifaEstandar: number;
}) {
  const [analisis, setAnalisis] = useState<AnalisisSoftguard | null>(null);
  const [subiendo, setSubiendo] = useState(false);
  const [alta, setAlta] = useState<AltaPendiente | null>(null);
  const [renombre, setRenombre] = useState<RenombrePendiente | null>(null);
  const [sobrantes, setSobrantes] = useState<DiferenciaVista | null>(null);

  // El reporte de SoftGuard vive en el estado de esta pantalla y las diferencias
  // las recalcula el servidor en cada alta (`router.refresh()` refresca los RSC
  // pero NO desmonta este componente, así que `analisis` sobrevive). Las dos
  // mitades se releen juntas en cada render: una propuesta que ya se ejecutó
  // —la cuenta existe, o al titular no le falta nada— deja de contar y deja de
  // ofrecerse.
  const propuestas = propuestasVigentes(
    analisis?.propuestas ?? [],
    diferencias.map((d) => ({
      perfil_id: d.perfil_id,
      faltan: d.diferencia,
      refsEnPortal: d.cuentasPortal.map((c) => c.ref),
    })),
  );
  const propuestaPorTitular = new Map<string, PropuestaCuenta>(propuestas.map((p) => [p.perfil_id, p]));
  const resumen = resumirDiferencias(diferencias, propuestas);

  function abrirAlta(diferencia: DiferenciaVista, candidata: CuentaSoftguard | null) {
    setAlta({ perfil_id: diferencia.perfil_id, titular: diferencia.titular, candidata });
  }

  /** La celda que cambia según de qué lado esté la diferencia. */
  function propuestaDe(d: DiferenciaVista) {
    return d.diferencia > 0 ? (
      <Faltantes
        diferencia={d}
        propuesta={propuestaPorTitular.get(d.perfil_id) ?? null}
        hayReporte={analisis !== null}
        onAlta={abrirAlta}
      />
    ) : (
      <Sobrantes diferencia={d} periodoLargo={periodoLargo} onVerCuentas={setSobrantes} />
    );
  }

  const columnas: Column<DiferenciaVista>[] = [
    {
      id: "cliente",
      header: "Cliente",
      cell: (d) => <Cliente diferencia={d} onRenombrar={setRenombre} />,
    },
    {
      id: "treinta",
      header: "Cuentas que factura Treinta",
      align: "right",
      cell: (d) => <span className="tabular-nums text-slate-200">{d.cuentasEnTreinta}</span>,
    },
    {
      id: "portal",
      header: "Cuentas en el portal",
      align: "right",
      cell: (d) => <span className="tabular-nums text-slate-200">{d.cuentasEnPortal}</span>,
    },
    {
      id: "diferencia",
      header: "Diferencia",
      cell: (d) => (
        <div className="min-w-0">
          <p
            className={cn(
              "text-sm font-bold tabular-nums",
              d.diferencia > 0 ? "text-amber-300" : "text-sky-300",
            )}
          >
            {conSigno(d.diferencia)}
          </p>
          <p className="mt-0.5 text-xs text-slate-400">{explicacionDiferencia(d.diferencia)}</p>
        </div>
      ),
    },
    {
      id: "propuesta",
      header: "Qué propone el sistema",
      className: "min-w-[20rem]",
      cell: propuestaDe,
    },
  ];

  const tarjetas = [
    {
      t: "Le faltan al portal",
      v: resumen.cuentasFaltantes,
      d: `cuentas de ${resumen.titularesConFaltantes} cliente(s) que Treinta factura y el portal no tiene`,
    },
    {
      t: "Cobra el portal de más",
      v: resumen.cuentasSobrantes,
      d: `cuentas de ${resumen.titularesConSobrantes} cliente(s) que Treinta no factura este mes`,
    },
    {
      t: "Listas para dar de alta",
      v: resumen.cuentasConCandidata,
      d: analisis
        ? "SoftGuard ya dice qué código y qué dirección tienen"
        : "hace falta el reporte de SoftGuard para saberlo",
    },
    {
      t: "Sin código de abonado",
      v: analisis ? resumen.cuentasSinCandidata : 0,
      d: analisis
        ? "no están en el reporte de SoftGuard: el código lo tenés que traer vos"
        : "se sabe recién con el reporte de SoftGuard cargado",
      alerta: analisis !== null && resumen.cuentasSinCandidata > 0,
    },
  ];

  return (
    <section aria-labelledby="diferencias-cuentas" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-3xl">
          <h2 id="diferencias-cuentas" className="text-lg font-bold text-white">
            Diferencias de cuentas
            <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
              {diferencias.length}
            </span>
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Clientes que ya sabés quiénes son, pero a los que no les cuadra la CANTIDAD de cuentas entre lo que
            Treinta les factura de {periodoLargo} y lo que tienen en el portal.
          </p>
          <p className="mt-1 text-sm text-slate-400">
            <strong className="text-slate-300">Treinta dice cuántas, SoftGuard dice cuáles.</strong> La
            planilla de Treinta no trae el código de abonado ni la dirección, así que sin el reporte de
            SoftGuard se sabe que faltan cuentas pero no cuáles son.
          </p>
        </div>

        <div className="w-full sm:w-auto">
          <Button type="button" variant="secondary" onClick={() => setSubiendo(true)}>
            <UploadCloud className="h-4 w-4" aria-hidden="true" />
            {analisis ? "Cambiar el reporte de SoftGuard" : "Subir el reporte de SoftGuard"}
          </Button>
        </div>
      </div>

      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tarjetas.map((item) => (
          <Card
            key={item.t}
            muted
            className={cn("px-4 py-3", item.alerta && "border-amber-700/60 bg-amber-950/25")}
          >
            <dt
              className={cn(
                "text-xs font-semibold uppercase tracking-wide",
                item.alerta ? "text-amber-200" : "text-slate-400",
              )}
            >
              {item.t}
            </dt>
            <dd
              className={cn(
                "mt-0.5 text-xl font-bold tabular-nums",
                item.alerta ? "text-amber-100" : "text-white",
              )}
            >
              {item.v}
            </dd>
            <dd className={cn("mt-0.5 text-xs", item.alerta ? "text-amber-200/90" : "text-slate-400")}>
              {item.d}
            </dd>
          </Card>
        ))}
      </dl>

      {analisis ? (
        <p className="text-xs text-slate-400">
          Cruzado contra <span className="font-medium text-slate-300">{analisis.archivo}</span>:{" "}
          {analisis.cuentasEnReporte} cuentas en SoftGuard, {analisis.cuentasNoImportadas} que el portal no
          tiene. El reporte no queda guardado: al recargar la página hay que volver a subirlo.
        </p>
      ) : (
        <p className="text-xs text-slate-400">
          Todavía no subiste el reporte de cuentas de SoftGuard, así que se sabe CUÁNTAS cuentas faltan pero no
          CUÁLES. Igual podés darlas de alta a mano si tenés el código de abonado.
        </p>
      )}

      <DataTable
        columns={columnas}
        rows={diferencias}
        keyExtractor={(d) => d.perfil_id}
        caption={`Clientes cuya cantidad de cuentas no coincide entre Treinta y el portal para ${periodoLargo}`}
        emptyState={
          <EmptyState
            icon={Scale}
            tone="success"
            eyebrow="Todo cuadra"
            title="A ningún cliente le sobran ni le faltan cuentas"
            description={`De los clientes que ya tienen su vínculo resuelto, todos tienen en el portal exactamente las cuentas que Treinta les factura de ${periodoLargo}.`}
          />
        }
        renderCard={(d) => (
          <Card className="space-y-3 p-4">
            <Cliente diferencia={d} onRenombrar={setRenombre} />

            <p className="text-xs tabular-nums text-slate-400">
              Treinta: <span className="text-slate-200">{d.cuentasEnTreinta}</span> · Portal:{" "}
              <span className="text-slate-200">{d.cuentasEnPortal}</span> ·{" "}
              <span className={cn("font-bold", d.diferencia > 0 ? "text-amber-300" : "text-sky-300")}>
                {conSigno(d.diferencia)}
              </span>
            </p>
            <p className="text-xs text-slate-400">{explicacionDiferencia(d.diferencia)}</p>

            {propuestaDe(d)}
          </Card>
        )}
      />

      <SubirCuentasSoftguardModal open={subiendo} onClose={() => setSubiendo(false)} onAnalisis={setAnalisis} />

      {alta && (
        <AltaCuentaFaltanteModal
          key={`${alta.perfil_id}-${alta.candidata?.ref ?? "manual"}`}
          alta={alta}
          tarifaEstandar={tarifaEstandar}
          onClose={() => setAlta(null)}
        />
      )}

      {renombre && (
        <RenombrarTitularModal key={renombre.perfil_id} renombre={renombre} onClose={() => setRenombre(null)} />
      )}

      {sobrantes && (
        <CuentasDelPortalModal
          diferencia={sobrantes}
          periodoLargo={periodoLargo}
          onClose={() => setSobrantes(null)}
        />
      )}
    </section>
  );
}

export default SeccionDiferencias;
