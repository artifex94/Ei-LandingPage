"use client";

import Link from "next/link";
import { Check, CircleDashed, Minus, PhoneCall, TrendingDown } from "lucide-react";
import Card from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { cn } from "@/lib/ui/cn";
import {
  conSigno,
  cuentas as plural,
  detalleGrupoBrecha,
  distintivoEstadoCuenta,
  distintivoFuerza,
  NOMBRE_SENAL,
  pesos,
  tituloGrupoBrecha,
  veredictoSubfacturacion,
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

/**
 * El tri-estado de una señal en UNA fila.
 *
 * Hacen falta las dos condiciones y por motivos distintos: `vale` dice si la
 * señal aporta algo en esta corrida (si no, no se muestra prendida para nadie) y
 * `hayDato` dice si de ESTA cuenta se sabe algo. Con sólo el flag global, una
 * cuenta cuya proyección está vencida se pintaba "No · Caída en la central"
 * —que se lee como "la central confirma que está viva y reportando"— apenas otra
 * cuenta de la lista tuviera la proyección fresca.
 */
function estadoDeSenal(activa: boolean, vale: boolean, hayDato: boolean): EstadoSenal {
  if (!vale || !hayDato) return "SIN_DATO";
  return activa ? "SI" : "NO";
}

function Senales({ candidata, valeSoftguard, valePagos }: { candidata: CandidataBrecha; valeSoftguard: boolean; valePagos: boolean }) {
  return (
    <ul className="space-y-1">
      <Senal estado={candidata.senales.ausenteEnTreinta ? "SI" : "NO"} nombre={NOMBRE_SENAL.ausenteEnTreinta} />
      <Senal
        estado={estadoDeSenal(candidata.senales.softguardInactiva, valeSoftguard, candidata.datos.softguard)}
        nombre={NOMBRE_SENAL.softguardInactiva}
      />
      <Senal
        estado={estadoDeSenal(candidata.senales.sinPagosRecientes, valePagos, candidata.datos.pagos)}
        nombre={NOMBRE_SENAL.sinPagosRecientes}
      />
    </ul>
  );
}

/**
 * El teléfono del titular, listo para marcar.
 *
 * La sección se presenta como "una lista para bajar al teléfono y llamar cliente
 * por cliente" y la única acción que pide es la única que hay que habilitar. El
 * `tel:` va con el número limpio de separadores, igual que en la otra
 * lista-para-llamar del proyecto (`MorosidadVista`).
 */
function Telefono({ candidata }: { candidata: CandidataBrecha }) {
  if (!candidata.telefono) {
    return (
      <Link href={`/admin/clientes/${candidata.perfil_id}`} className="text-xs text-slate-400 underline hover:text-white">
        Sin teléfono cargado — abrir la ficha
      </Link>
    );
  }

  return (
    <div className="min-w-0 space-y-0.5">
      <a href={`tel:${candidata.telefono.replace(/\D/g, "")}`} className="text-sm font-medium text-white hover:underline">
        {candidata.telefono}
      </a>
      <Link href={`/admin/clientes/${candidata.perfil_id}`} className="block text-xs text-slate-400 underline hover:text-white">
        Ver ficha
      </Link>
    </div>
  );
}

/** "Otras 6 cuentas de este mismo cliente": una llamada, no siete. */
function MismoCliente({ cuantas }: { cuantas: number }) {
  if (cuantas <= 1) return null;
  return (
    <p className="mt-1 text-xs text-amber-200/90">
      Este cliente tiene {plural(cuantas)} en esta lista: es UNA llamada.
    </p>
  );
}

/** Un término de la reconciliación: el signo es parte del dato, no decoración. */
function TerminoBrecha({ valor, detalle }: { valor: number; detalle: string }) {
  return (
    <li className="flex gap-3">
      <span className="w-12 shrink-0 text-right font-semibold tabular-nums text-slate-200">{conSigno(valor)}</span>
      <span className="min-w-0 text-slate-400">{detalle}</span>
    </li>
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
  const { senalSoftguard, senalPagos, reconciliacion } = informe;
  const hayCandidatas = informe.candidatas.length > 0;

  const columnas: Column<CandidataBrecha>[] = [
    {
      id: "cliente",
      header: "Cliente y cuenta",
      cell: (c) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{c.titular}</p>
          <p className="mt-0.5 font-mono text-xs text-slate-400">{c.softguard_ref}</p>
          <p className="mt-0.5 text-xs text-slate-400">{c.descripcion}</p>
          <MismoCliente cuantas={c.cuentasDelTitular} />
        </div>
      ),
    },
    {
      id: "telefono",
      header: "Para llamarlo",
      className: "min-w-[10rem]",
      cell: (c) => <Telefono candidata={c} />,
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
          <p className="text-xs text-slate-400">{c.detallePagos}</p>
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
          El portal tiene{" "}
          <strong className="text-slate-200 tabular-nums">{plural(informe.cuentasPortal)}</strong> vivas —cobra{" "}
          <span className="tabular-nums">{plural(informe.cuentasCobradas)}</span> por{" "}
          <span className="tabular-nums">{pesos(informe.importeCobrado)}</span> al mes— y en la planilla de{" "}
          {periodoLargo} figuran{" "}
          <strong className="text-slate-200 tabular-nums">{plural(informe.cuentasTreinta)}</strong>. La diferencia
          es de <strong className="text-tactical-400 tabular-nums">{conSigno(informe.diferencia)} cuentas</strong>.
        </p>
      </div>

      {/*
        La descomposición del delta. La sección se llama "de dónde sale la
        diferencia" y los tres grupos de abajo NO la contestan: parten el lado
        del portal, no el delta. Sin estos cuatro términos, el +37 del tablero no
        se puede rearmar con nada de lo que la pantalla imprime, y quien lee no
        tiene con qué decidir si la lista de abajo sobre-cuenta o si el tablero
        sub-reporta.
      */}
      <Card muted className="p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Cómo se rearma esa diferencia de {conSigno(informe.diferencia)}
        </p>
        <ul className="mt-2 space-y-1 text-sm text-slate-300">
          <TerminoBrecha
            valor={reconciliacion.ajusteFirmes}
            detalle={`cuentas de más en el portal dentro de los ${reconciliacion.titularesVinculados} clientes ya vinculados`}
          />
          <TerminoBrecha
            valor={reconciliacion.cuentasPortalSueltas}
            detalle={`cuentas de ${reconciliacion.titularesSueltos} clientes del portal sin vínculo firme`}
          />
          <TerminoBrecha
            valor={-reconciliacion.cuentasTreintaAResolver}
            detalle={`cuentas de ${reconciliacion.contactosAResolver} contactos de Treinta que faltan resolver en la cola`}
          />
          <TerminoBrecha
            valor={-reconciliacion.cuentasTreintaDecididas}
            detalle={`cuentas de ${reconciliacion.contactosDecididos} contactos ya cerrados sin cliente`}
          />
          <li className="flex gap-3 border-t border-slate-700/60 pt-1 font-semibold text-white">
            <span className="w-12 shrink-0 text-right tabular-nums">{conSigno(informe.diferencia)}</span>
            <span className="min-w-0">la diferencia publicada arriba</span>
          </li>
        </ul>
      </Card>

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
        {/*
          El total del encabezado sale de los MISMOS grupos que hay debajo
          (`cuentasCobradas`), no de `cuentasPortal`. Son dos poblaciones: el
          portal cuenta todas las cuentas vivas —también las suspendidas— y los
          grupos reparten sólo las que el cierre mensual cobra. Hoy coinciden por
          casualidad; con una sola suspensión el encabezado afirmaría un total
          que las tres tarjetas no suman.
        */}
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          Las {informe.cuentasCobradas} cuentas que se cobran, en tres grupos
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
                // El ámbar se condiciona al conteo, igual que `TableroPadron`:
                // el día que no quede ninguna cuenta sin rastro —el estado
                // objetivo de toda la pantalla— la buena noticia no se puede
                // ver como una alarma.
                destacado={grupo.clase === "SIN_RASTRO" && grupo.cuentas > 0}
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
          {/*
            El conteo va en cuentas y el trabajo en clientes: hay titulares con
            siete cuentas seguidas en esta lista y son UNA llamada. Sin la
            segunda cifra, el día se planifica con el número equivocado.
          */}
          {hayCandidatas && (
            <p className="mt-1 text-sm text-slate-400">
              Son{" "}
              <strong className="text-slate-200 tabular-nums">
                {informe.clientesCandidatos} {informe.clientesCandidatos === 1 ? "cliente" : "clientes"}
              </strong>{" "}
              distintos: {plural(informe.candidatas.length)} repartidas entre ellos, ordenadas por plata. El techo
              es de <strong className="text-amber-200 tabular-nums">{pesos(informe.techoMensual)} por mes</strong>{" "}
              que el portal cobra sin que Treinta lo facture.{" "}
              <strong className="text-slate-300">Techo</strong>: cada una de estas puede ser simplemente un cliente
              que pagó.
            </p>
          )}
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
          Con la lista vacía no hay nada que diagnosticar y la tarjeta se va
          entera: "la cumplen las 0 de la tabla" es copy rota arriba de un cartel
          que dice que no hay nada que llamar.
        */}
        {hayCandidatas && (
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
        )}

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
                  <MismoCliente cuantas={c.cuentasDelTitular} />
                </div>
                <span className="shrink-0 font-semibold tabular-nums text-white">{pesos(c.importeMensual)}</span>
              </div>
              <Telefono candidata={c} />
              <Distintivo datos={distintivoFuerza(c.fuerza)} />
              <Senales candidata={c} valeSoftguard={senalSoftguard.vale} valePagos={senalPagos.vale} />
              <p className="text-xs text-slate-400">{c.detalleSoftguard}</p>
              <p className="text-xs text-slate-400">{c.detallePagos}</p>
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
/**
 * Lo que se deja de cobrar por esta cuenta — apagado si no es plata.
 *
 * Una cuenta de prueba impresa en `text-white font-semibold`, exactamente igual
 * que una real, es el número más escaneable de la sección: tres semillas suman
 * $54.200 de pérdida que no existe. `brecha.ts` separa `importeDelPadron` del
 * total justo para no cometer ese error, y la tabla tiene que hacer lo mismo.
 */
/** Qué se puede afirmar de esta cuenta sin cobrar. Un solo texto para las dos vistas. */
function VeredictoTreinta({ cuenta }: { cuenta: CuentaNoCobrada }) {
  const veredicto = veredictoSubfacturacion(cuenta);
  return (
    <div className="min-w-0 space-y-0.5">
      <p className={cn("text-xs font-semibold", veredicto.alerta ? "text-amber-200" : "text-slate-300")}>
        {veredicto.titulo}
      </p>
      <p className="text-xs text-slate-400">{veredicto.detalle}</p>
    </div>
  );
}

function ImporteNoCobrado({ cuenta }: { cuenta: CuentaNoCobrada }) {
  if (!cuenta.delPadron) {
    return (
      <span className="tabular-nums text-slate-500 line-through decoration-slate-600">
        {pesos(cuenta.importeMensual)}
      </span>
    );
  }
  return <span className="font-semibold tabular-nums text-white">{pesos(cuenta.importeMensual)}</span>;
}

export function SeccionSubfacturacion({ informe }: { informe: InformeBrecha }) {
  const { subfacturacion } = informe;
  const dePrueba = subfacturacion.cuentas.length - subfacturacion.cuentasDelPadron;

  const columnas: Column<CuentaNoCobrada>[] = [
    {
      id: "cuenta",
      header: "Cliente y cuenta",
      cell: (c) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{c.titular}</p>
          <p className="mt-0.5 font-mono text-xs text-slate-400">{c.softguard_ref}</p>
          <p className="mt-0.5 text-xs text-slate-400">{c.descripcion}</p>
          {/*
            El aviso de "no es plata" va en la PRIMERA columna y no en la última.
            Como última de cinco era lo primero que se comía el scroll horizontal
            del DataTable, y lo que quedaba a la vista eran tres importes en
            blanco bajo "Se dejan de cobrar" que suman una pérdida inexistente.
          */}
          {!c.delPadron && (
            <p className="mt-1 text-xs font-semibold text-slate-500">Cuenta de prueba: no es plata</p>
          )}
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
      cell: (c) => <ImporteNoCobrado cuenta={c} />,
    },
    {
      id: "treinta",
      header: "¿Treinta le factura?",
      className: "min-w-[16rem]",
      cell: (c) => <VeredictoTreinta cuenta={c} />,
    },
  ];

  return (
    <section aria-labelledby="subfacturacion" className="space-y-3">
      <div className="max-w-3xl">
        {/*
          El contador del encabezado cuenta CLIENTES REALES, no filas. Con el
          total, "El reverso: cuentas que existen y no se cobran · 3" arriba de
          tres importes en blanco es una pérdida de $54.200 que no existe: las
          tres son semillas de prueba. Las de prueba se siguen listando —hay que
          poder verlas— pero fuera del número que se escanea.
        */}
        <h2 id="subfacturacion" className="text-lg font-bold text-white">
          El reverso: cuentas que existen y no se cobran
          <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
            {subfacturacion.cuentasDelPadron}
          </span>
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          El cierre mensual emite cuota sólo para las cuentas <strong className="text-slate-300">activas</strong>
          . Una cuenta suspendida por deuda o parada por mantenimiento sigue en el padrón, se sigue monitoreando
          y no genera un peso. Si Treinta le factura al cliente MÁS cuentas de las que el portal le cobra, la
          plata se está perdiendo al revés.
        </p>
        <p className="mt-1 text-sm text-slate-400">
          Hoy son <strong className="text-slate-200 tabular-nums">{plural(subfacturacion.cuentasDelPadron)}</strong>{" "}
          de clientes reales (<span className="tabular-nums">{pesos(subfacturacion.importeDelPadron)}</span> por
          mes sin emitir)
          {dePrueba > 0 && <> más {plural(dePrueba)} de prueba, que no son plata</>}. De esas,{" "}
          <strong className="text-slate-200 tabular-nums">{subfacturacion.conTreintaDeMas}</strong> están en un
          cliente al que Treinta le factura más cuentas de las que el portal le cobra: son las únicas donde hay
          plata en juego. Igual que la sección de arriba, acá no hay ningún botón: reactivar el cobro de una
          cuenta se hace en su ficha.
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
              <span className="shrink-0">
                <ImporteNoCobrado cuenta={c} />
              </span>
            </div>
            <Distintivo datos={distintivoEstadoCuenta(c.estado)} />
            <p className="text-xs text-slate-400">{c.descripcion}</p>
            <VeredictoTreinta cuenta={c} />
            {!c.delPadron && <p className="text-xs text-slate-500">Cuenta de prueba: no es plata.</p>}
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
