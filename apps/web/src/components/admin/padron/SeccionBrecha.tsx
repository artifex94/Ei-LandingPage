"use client";

import { Check, CircleDashed, Minus, PhoneCall, TrendingDown } from "lucide-react";
import Card from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { cn } from "@/lib/ui/cn";
import {
  antiguedadPago,
  conSigno,
  cuentas as plural,
  detalleGrupoBrecha,
  distintivoEstadoCuenta,
  distintivoFuerza,
  NOMBRE_SENAL,
  pesos,
  tituloGrupoBrecha,
} from "@/lib/padron/presentacion";
import type { CandidataBrecha, CuentaNoCobrada, InformeBrecha } from "@/lib/padron/brecha";
import { Distintivo } from "./Distintivo";

/**
 * De dónde sale la brecha, y por qué es un TECHO y no una certeza.
 *
 * LA RESTRICCIÓN QUE ORDENA LA SECCIÓN ENTERA: la planilla de Treinta es de
 * DEUDAS. El cliente que ya pagó el mes NO figura. Entonces la ausencia de un
 * titular no prueba que no se le facture — la explicación más probable es que
 * pagó— y toda esta sección es una cota superior de la plata mal cobrada, nunca
 * plata comprobadamente mal cobrada. Eso va escrito arriba de todo y no en una
 * nota al pie: es la diferencia entre una lista de llamados y una lista de bajas.
 *
 * ACÁ NO HAY UN SOLO BOTÓN, Y ES A PROPÓSITO. Cada fila es una conversación con
 * un cliente, no una fila para tildar. Un botón de "dar de baja" al lado de una
 * evidencia que el propio informe declara insuficiente es una trampa: el día que
 * la señal de pagos se rompa —o que el sync de SoftGuard deje de correr— el
 * botón sigue ahí, igual de fácil de apretar.
 */

/** Los tres estados que puede tener una señal en una fila. */
type EstadoSenal = "SI" | "NO" | "SIN_DATO";

/**
 * Una señal dicha por los TRES canales (WCAG 2.2 AA, 1.4.1): el "Sí/No/Sin
 * dato" es el texto, el glifo cambia de FORMA (tilde, guion, círculo punteado) y
 * el color acompaña. Quien no distingue el ámbar del gris lee igual la fila.
 */
function Senal({ estado, nombre }: { estado: EstadoSenal; nombre: string }) {
  const Icono = estado === "SI" ? Check : estado === "NO" ? Minus : CircleDashed;
  const texto = estado === "SI" ? "Sí" : estado === "NO" ? "No" : "Sin dato";

  return (
    <li className={cn("flex items-start gap-1.5 text-xs", estado === "SI" ? "text-amber-200" : "text-slate-400")}>
      <Icono className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
      <span className="min-w-0">
        <span className="font-semibold">{texto}</span> · {nombre}
      </span>
    </li>
  );
}

function Senales({ candidata, valeSoftguard, valePagos }: { candidata: CandidataBrecha; valeSoftguard: boolean; valePagos: boolean }) {
  const estado = (activa: boolean, vale: boolean): EstadoSenal => (!vale ? "SIN_DATO" : activa ? "SI" : "NO");

  return (
    <ul className="space-y-1">
      <Senal estado={candidata.senales.ausenteEnTreinta ? "SI" : "NO"} nombre={NOMBRE_SENAL.ausenteEnTreinta} />
      <Senal estado={estado(candidata.senales.softguardInactiva, valeSoftguard)} nombre={NOMBRE_SENAL.softguardInactiva} />
      <Senal estado={estado(candidata.senales.sinPagosRecientes, valePagos)} nombre={NOMBRE_SENAL.sinPagosRecientes} />
    </ul>
  );
}

/** Una tarjeta de grupo: cuántas cuentas, cuánta plata y qué significa. */
function Grupo({
  titulo,
  detalle,
  titulares,
  cuentas,
  importe,
  destacado,
}: {
  titulo: string;
  detalle: string;
  titulares: number;
  cuentas: number;
  importe: number;
  destacado: boolean;
}) {
  return (
    <Card muted className={cn("h-full p-4", destacado && "border-amber-700/60 bg-amber-950/25")}>
      <p className={cn("text-xs font-semibold uppercase tracking-wide", destacado ? "text-amber-200" : "text-slate-400")}>
        {titulo}
      </p>
      <p className={cn("mt-1 text-2xl font-bold tabular-nums", destacado ? "text-amber-100" : "text-white")}>
        {cuentas}
        <span className="ml-1.5 text-sm font-semibold">{cuentas === 1 ? "cuenta" : "cuentas"}</span>
      </p>
      <p className={cn("text-sm font-semibold tabular-nums", destacado ? "text-amber-200" : "text-slate-300")}>
        {pesos(importe)} por mes · {titulares} {titulares === 1 ? "cliente" : "clientes"}
      </p>
      <p className={cn("mt-2 text-xs", destacado ? "text-amber-200/90" : "text-slate-400")}>{detalle}</p>
    </Card>
  );
}

export function SeccionBrecha({ informe, periodoLargo }: { informe: InformeBrecha; periodoLargo: string }) {
  const { senalSoftguard, senalPagos } = informe;

  const columnas: Column<CandidataBrecha>[] = [
    {
      id: "cliente",
      header: "Cliente y cuenta",
      cell: (c) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{c.titular}</p>
          <p className="mt-0.5 font-mono text-xs text-slate-400">{c.softguard_ref}</p>
          <p className="mt-0.5 text-xs text-slate-400">{c.descripcion}</p>
        </div>
      ),
    },
    {
      id: "importe",
      header: "Se le cobra por mes",
      align: "right",
      cell: (c) => <span className="font-semibold tabular-nums text-white">{pesos(c.importeMensual)}</span>,
    },
    {
      id: "senales",
      header: "Las tres señales",
      className: "min-w-[14rem]",
      cell: (c) => <Senales candidata={c} valeSoftguard={senalSoftguard.vale} valePagos={senalPagos.vale} />,
    },
    {
      id: "evidencia",
      header: "Qué tan firme es",
      className: "min-w-[20rem]",
      cell: (c) => (
        <div className="min-w-0 space-y-1.5">
          <Distintivo datos={distintivoFuerza(c.fuerza)} />
          <p className="text-xs text-slate-400">{c.detalleSoftguard}</p>
          <p className="text-xs text-slate-400">{antiguedadPago(c.mesesSinPagar)}.</p>
        </div>
      ),
    },
  ];

  return (
    <section aria-labelledby="brecha-portal" className="space-y-4">
      <div className="max-w-3xl">
        <h2 id="brecha-portal" className="text-lg font-bold text-white">
          De dónde sale la diferencia
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          El portal cobra{" "}
          <strong className="text-slate-200 tabular-nums">{plural(informe.cuentasPortal)}</strong> (
          <span className="tabular-nums">{pesos(informe.importeCobrado)}</span> por mes) y en la planilla de{" "}
          {periodoLargo} figuran{" "}
          <strong className="text-slate-200 tabular-nums">{plural(informe.cuentasTreinta)}</strong>. La diferencia
          es de <strong className="text-tactical-400 tabular-nums">{conSigno(informe.diferencia)} cuentas</strong>.
        </p>
      </div>

      {/*
        El encuadre va ARRIBA de cualquier número accionable. Abajo de la tabla
        sería una nota al pie, y la nota al pie de una lista de 50 clientes con
        plata al lado no la lee nadie.
      */}
      <Card className="border-sky-800/60 bg-sky-950/25 p-4">
        <p className="text-sm font-semibold text-sky-200">Esto es un techo, no plata mal cobrada.</p>
        <p className="mt-1 max-w-3xl text-sm text-sky-100/85">
          La planilla de Treinta es de <strong>deudas</strong>, no de facturación: el cliente que ya pagó{" "}
          {periodoLargo} <strong>no aparece</strong>. Entonces que un cliente no figure NO prueba que no se le
          facture — lo más probable es que haya pagado. Todo lo que sigue es el máximo posible de la brecha, y la
          brecha real es más chica. Cuánto más chica se sabe con el listado de contactos de Treinta, que no es
          esta planilla.
        </p>
      </Card>

      <div>
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          Las {informe.cuentasPortal} cuentas que se cobran, en tres grupos
        </h3>
        <ul className="mt-2 grid gap-3 lg:grid-cols-3">
          {informe.grupos.map((grupo) => (
            <li key={grupo.clase}>
              <Grupo
                titulo={tituloGrupoBrecha(grupo.clase)}
                detalle={detalleGrupoBrecha(grupo.clase)}
                titulares={grupo.titulares}
                cuentas={grupo.cuentas}
                importe={grupo.importeMensual}
                destacado={grupo.clase === "SIN_RASTRO"}
              />
            </li>
          ))}
        </ul>
        {informe.cuentasQueNoCuadran > 0 && (
          <p className="mt-2 max-w-3xl text-xs text-slate-400">
            Dentro del primer grupo hay {informe.titularesQueNoCuadran} cliente(s) a los que no les cuadra la
            CANTIDAD de cuentas ({plural(informe.cuentasQueNoCuadran)} en juego). Eso no se mira acá: está en
            «Diferencias de cuentas», que es la sección que sabe proponer el alta o explicar el sobrante.
          </p>
        )}
      </div>

      <div className="space-y-3">
        <div className="max-w-3xl">
          <h3 className="text-base font-bold text-white">
            Las cuentas para llamar
            <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
              {informe.candidatas.length}
            </span>
          </h3>
          <p className="mt-1 text-sm text-slate-400">
            Son el tercer grupo, cuenta por cuenta y ordenadas por plata: hasta{" "}
            <strong className="text-amber-200 tabular-nums">{pesos(informe.techoMensual)} por mes</strong> que el
            portal cobra sin que Treinta lo facture. <strong className="text-slate-300">Hasta</strong>: cada una
            de estas puede ser simplemente un cliente que pagó.
          </p>
          <p className="mt-1 text-sm text-slate-400">
            <strong className="text-slate-300">Acá no hay ningún botón, a propósito.</strong> No se da de baja a
            nadie desde esta pantalla: es una lista para bajar al teléfono y llamar cliente por cliente. La baja,
            si corresponde, se hace en la ficha de la cuenta.
          </p>
        </div>

        {/*
          El diagnóstico de las señales va PEGADO a la tabla. Una señal que da
          positiva para todas las filas no es evidencia, es un sesgo: si no se
          dice que hoy no cuenta, las 50 filas se leen como 50 confirmaciones.
        */}
        <Card muted className="space-y-1.5 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Qué señales sirven hoy</p>
          <p className="text-xs text-slate-300">
            <span className="font-semibold text-slate-200">{NOMBRE_SENAL.ausenteEnTreinta}:</span> la cumplen las{" "}
            {informe.candidatas.length} de la tabla — es lo que las trajo acá. Sola no alcanza: la planilla es de
            deudas.
          </p>
          <p className={cn("text-xs", senalSoftguard.vale ? "text-slate-300" : "text-amber-200")}>
            <span className="font-semibold">{NOMBRE_SENAL.softguardInactiva}:</span> {senalSoftguard.motivo}
          </p>
          <p className={cn("text-xs", senalPagos.vale ? "text-slate-300" : "text-amber-200")}>
            <span className="font-semibold">{NOMBRE_SENAL.sinPagosRecientes}:</span> {senalPagos.motivo}
          </p>
        </Card>

        <DataTable
          columns={columnas}
          rows={informe.candidatas}
          keyExtractor={(c) => c.softguard_ref}
          caption={`Cuentas que el portal cobra y que ningún contacto de Treinta reclama en ${periodoLargo}, ordenadas por importe mensual`}
          emptyState={
            <EmptyState
              icon={PhoneCall}
              tone="success"
              eyebrow="Nada que llamar"
              title="Todos los clientes que se cobran tienen rastro en Treinta"
              description={`Cada cliente del portal aparece en la planilla de ${periodoLargo} o lo reclama algún contacto sin resolver.`}
            />
          }
          renderCard={(c) => (
            <Card className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-white">{c.titular}</p>
                  <p className="mt-0.5 font-mono text-xs text-slate-400">{c.softguard_ref}</p>
                  <p className="mt-0.5 text-xs text-slate-400">{c.descripcion}</p>
                </div>
                <span className="shrink-0 font-semibold tabular-nums text-white">{pesos(c.importeMensual)}</span>
              </div>
              <Distintivo datos={distintivoFuerza(c.fuerza)} />
              <Senales candidata={c} valeSoftguard={senalSoftguard.vale} valePagos={senalPagos.vale} />
              <p className="text-xs text-slate-400">{c.detalleSoftguard}</p>
              <p className="text-xs text-slate-400">{antiguedadPago(c.mesesSinPagar)}.</p>
            </Card>
          )}
        />
      </div>
    </section>
  );
}

/**
 * El reverso de la brecha: cuentas que existen y NO se cobran.
 *
 * El cierre mensual sólo emite cuotas de cuentas ACTIVA
 * (`src/lib/cron/cierre-mensual.ts`). Una cuenta suspendida o en mantenimiento
 * se sigue monitoreando y no genera un peso — y si Treinta igual le factura al
 * titular, la plata se pierde del lado contrario al que mira todo el resto de
 * esta pantalla. Va en su propia sección porque la pregunta también es otra: no
 * es "¿este cliente sigue?", es "¿esta cuenta tiene que seguir sin cobrarse?".
 */
export function SeccionSubfacturacion({ informe }: { informe: InformeBrecha }) {
  const { subfacturacion } = informe;

  const columnas: Column<CuentaNoCobrada>[] = [
    {
      id: "cuenta",
      header: "Cliente y cuenta",
      cell: (c) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{c.titular}</p>
          <p className="mt-0.5 font-mono text-xs text-slate-400">{c.softguard_ref}</p>
          <p className="mt-0.5 text-xs text-slate-400">{c.descripcion}</p>
        </div>
      ),
    },
    {
      id: "estado",
      header: "Por qué no se cobra",
      cell: (c) => (
        <div className="min-w-0 space-y-1">
          <Distintivo datos={distintivoEstadoCuenta(c.estado)} />
          <p className="text-xs text-slate-400">{distintivoEstadoCuenta(c.estado).glosa}</p>
        </div>
      ),
    },
    {
      id: "importe",
      header: "Se dejan de cobrar",
      align: "right",
      cell: (c) => (
        <span className="font-semibold tabular-nums text-white">{pesos(c.importeMensual)}</span>
      ),
    },
    {
      id: "treinta",
      header: "¿Treinta le factura?",
      className: "min-w-[16rem]",
      cell: (c) =>
        c.titularFacturadoEnTreinta ? (
          <p className="text-xs text-amber-200">
            Sí: el cliente está identificado en Treinta. Acá la plata se pierde seguro — o se cobra la cuenta, o
            se deja de facturar.
          </p>
        ) : (
          <p className="text-xs text-slate-400">
            No figura en esta planilla, pero es de deudas: puede estar facturándose igual. Confirmalo con el
            listado de contactos de Treinta.
          </p>
        ),
    },
    {
      id: "padron",
      header: "Padrón",
      cell: (c) =>
        c.delPadron ? (
          <span className="text-xs text-slate-300">Cliente real</span>
        ) : (
          <span className="text-xs text-slate-400">Cuenta de prueba: no es plata</span>
        ),
    },
  ];

  return (
    <section aria-labelledby="subfacturacion" className="space-y-3">
      <div className="max-w-3xl">
        <h2 id="subfacturacion" className="text-lg font-bold text-white">
          El reverso: cuentas que existen y no se cobran
          <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
            {subfacturacion.cuentas.length}
          </span>
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          El cierre mensual emite cuota sólo para las cuentas <strong className="text-slate-300">activas</strong>
          . Una cuenta suspendida por deuda o parada por mantenimiento sigue en el padrón, se sigue monitoreando
          y no genera un peso. Si Treinta igual le factura al cliente, la plata se está perdiendo al revés.
        </p>
        <p className="mt-1 text-sm text-slate-400">
          Hoy son <strong className="text-slate-200 tabular-nums">{plural(subfacturacion.cuentasDelPadron)}</strong>{" "}
          de clientes reales (<span className="tabular-nums">{pesos(subfacturacion.importeDelPadron)}</span> por
          mes sin emitir)
          {subfacturacion.cuentas.length > subfacturacion.cuentasDelPadron && (
            <>
              {" "}
              más {plural(subfacturacion.cuentas.length - subfacturacion.cuentasDelPadron)} de prueba, que no son
              plata
            </>
          )}
          . Igual que la sección de arriba, acá no hay ningún botón: reactivar el cobro de una cuenta se hace en
          su ficha.
        </p>
      </div>

      <DataTable
        columns={columnas}
        rows={subfacturacion.cuentas}
        keyExtractor={(c) => c.softguard_ref}
        caption="Cuentas del portal que el cierre mensual no factura por no estar activas"
        emptyState={
          <EmptyState
            icon={TrendingDown}
            tone="success"
            eyebrow="Todo se cobra"
            title="No hay ninguna cuenta viva sin cobrar"
            description="Todas las cuentas que no están dadas de baja están activas, así que el cierre mensual les emite su cuota."
          />
        }
        renderCard={(c) => (
          <Card className="space-y-2 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-white">{c.titular}</p>
                <p className="mt-0.5 font-mono text-xs text-slate-400">{c.softguard_ref}</p>
              </div>
              <span className="shrink-0 font-semibold tabular-nums text-white">{pesos(c.importeMensual)}</span>
            </div>
            <Distintivo datos={distintivoEstadoCuenta(c.estado)} />
            <p className="text-xs text-slate-400">{c.descripcion}</p>
            <p className={cn("text-xs", c.titularFacturadoEnTreinta ? "text-amber-200" : "text-slate-400")}>
              {c.titularFacturadoEnTreinta
                ? "Treinta le factura al cliente: acá la plata se pierde seguro."
                : "No figura en esta planilla, pero es de deudas: puede estar facturándose igual."}
            </p>
            {!c.delPadron && <p className="text-xs text-slate-400">Cuenta de prueba: no es plata.</p>}
          </Card>
        )}
      />

      {/*
        La identidad que cierra la sección. Sin ella, "3 cuentas sin cobrar"
        parece contradecir el "184 cuentas" del tablero de arriba, y el que lee
        no tiene cómo saber cuál de los dos números creer.
      */}
      <p className="max-w-3xl text-xs text-slate-400">
        Estas cuentas NO están en los tres grupos de arriba: los grupos reparten lo que el portal cobra, y estas
        son justamente las que no se cobran. Las cuentas dadas de baja no entran en ninguno de los dos lados.
      </p>
    </section>
  );
}

export default SeccionBrecha;
