import type { Metadata } from "next";
import Link from "next/link";
import { softguardWebApiConfigured } from "@/lib/softguard/api";
import { SoftGuardModulosPanel } from "@/components/admin/SoftGuardModulosPanel";
import { SaludCronsPanel } from "@/components/admin/SaludCronsPanel";
import { prisma } from "@/lib/prisma/client";
import { obtenerSaludCrons, obtenerUltimasCorridasCron, obtenerUltimoResumenCron } from "@/lib/cron-salud";
import {
  motivoAbortoAusenciasDeResumen,
  listasIncompletasDeResumen,
  LISTAS_DEL_SYNC,
} from "@/lib/softguard/resumen-cron";
import { TutorialContextual } from "@/components/admin/TutorialContextual";

const TUTORIAL_SOFTGUARD = [
  {
    titulo: "Cómo se conecta",
    descripcion: "El portal habla con la suite web de SoftGuard (API REST, puerto 8080) con un usuario dedicado, siempre en modo solo lectura.",
  },
  {
    titulo: "Salud de módulos",
    descripcion: "El panel de abajo sondea cada módulo de la suite (monitoreo, CRM, servicio técnico) y muestra la latencia. Si algo falla, verificá la red local y que la central esté en línea.",
  },
  {
    titulo: "Sincronización automática",
    descripcion: "Un cron sincroniza cuentas, eventos y órdenes de servicio cada pocos minutos. Los eventos sin procesar aparecen arriba.",
  },
  {
    titulo: "Salud de crons",
    descripcion: "Los 3 crons del portal (cierre mensual, sync SoftGuard, auto-turnos) quedan registrados acá. Naranja \"Atrasado\" significa que el cron dejó de correr — revisá el proveedor del cron (Vercel/cron-job.org).",
  },
  {
    titulo: "Cuentas que la central dejó de listar",
    descripcion: "Si SoftGuard deja de listar una cuenta durante más de un día seguido, el portal lo anota con la fecha (un hueco de minutos no cuenta). Es una señal para revisar, NO una baja: el estado de la cuenta solo lo cambia una persona.",
  },
];

/** Días enteros transcurridos desde una fecha. */
function diasDesde(fecha: Date, ahora: Date = new Date()): number {
  return Math.floor((ahora.getTime() - fecha.getTime()) / 86_400_000);
}

export const metadata: Metadata = {
  title: "SoftGuard",
};

export default async function SyncSoftGuardPage() {
  const [eventosNuevos, saludCrons, corridasCron, resumenSync, ausentes, ausentesTotal] = await Promise.all([
    prisma.eventoAlarma.count({ where: { estado: "NUEVO" } }),
    obtenerSaludCrons(),
    obtenerUltimasCorridasCron(10),
    // El motivo por el que la última corrida NO evaluó ausencias vive dentro
    // del JSON de `CronRun.resumen`, más allá del truncado del panel de crons.
    obtenerUltimoResumenCron("softguard-sync"),
    // Recorrido inverso del sync: las cuentas que la central dejó de listar.
    // Las más viejas primero — la antigüedad es justamente el dato que decide.
    prisma.cuenta.findMany({
      where:   { sg_ausente_desde: { not: null }, estado: { not: "BAJA_DEFINITIVA" } },
      select:  { id: true, softguard_ref: true, descripcion: true, sg_ausente_desde: true },
      orderBy: { sg_ausente_desde: "asc" },
      take:    5,
    }),
    prisma.cuenta.count({
      where: { sg_ausente_desde: { not: null }, estado: { not: "BAJA_DEFINITIVA" } },
    }),
  ]);

  const motivoAbortoAusencias = motivoAbortoAusenciasDeResumen(resumenSync);
  // Listas que la central declaró más grandes de lo que entregó en la última
  // corrida. Vivían enterradas en el JSON del resumen (el panel de crons lo
  // trunca a 60 caracteres) y en un console.error del servidor: para el admin
  // no existían.
  const listasIncompletas = listasIncompletasDeResumen(resumenSync);

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Integración SoftGuard</h1>
        <p className="text-sm text-slate-400 mt-1">
          Estado de la integración con la suite web de SoftGuard (API REST :8080).
          Solo lectura contra la central.
        </p>
      </div>

      {!softguardWebApiConfigured() && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3"
        >
          <span className="mt-0.5 text-amber-400" aria-hidden="true">⚠</span>
          <p className="text-sm text-amber-300">
            <strong className="font-semibold">API web sin configurar.</strong> El portal no
            puede hablar con la central. Configurar <code>SOFTGUARD_API_BASE</code>,{" "}
            <code>SOFTGUARD_API_USER</code> y <code>SOFTGUARD_API_PASS</code> en{" "}
            <code>.env.local</code> y reiniciar.
          </p>
        </div>
      )}

      {/* Eventos sin procesar */}
      <Link
        href={`/admin/eventos?estado=NUEVO`}
        className={`flex items-center justify-between rounded-lg border px-4 py-3 transition-colors ${
          eventosNuevos > 0
            ? "border-red-500/40 bg-red-500/10 hover:bg-red-500/15"
            : "border-slate-700 bg-slate-800/50 hover:bg-slate-800"
        }`}
        aria-label={`${eventosNuevos} evento${eventosNuevos !== 1 ? "s" : ""} sin procesar`}
      >
        <div className="flex items-center gap-3">
          <span
            className={`text-lg leading-none ${eventosNuevos > 0 ? "text-red-400" : "text-slate-500"}`}
            aria-hidden="true"
          >
            {eventosNuevos > 0 ? "🔴" : "✓"}
          </span>
          <div>
            <p className={`text-sm font-semibold ${eventosNuevos > 0 ? "text-red-300" : "text-slate-300"}`}>
              Eventos sin procesar
            </p>
            <p className="text-xs text-slate-500">
              Estado <span className="font-mono">NUEVO</span> · requieren atención operativa
            </p>
          </div>
        </div>
        {eventosNuevos > 0 ? (
          <span
            className="bg-red-500 text-white text-xs font-bold px-2.5 py-1 rounded-full min-w-[28px] text-center"
            role="status"
            aria-live="polite"
          >
            {eventosNuevos}
          </span>
        ) : (
          <span className="text-emerald-400 text-sm font-medium">Al día</span>
        )}
      </Link>

      {/* Listas que la última corrida NO pudo traer enteras. Es lo más grave
          que puede pasar en esta integración (alarmas sin atender que el portal
          no importó) y hasta acá no se veía en ninguna pantalla. */}
      {listasIncompletas.length > 0 && (
        <section
          role="status"
          aria-labelledby="sg-incompletas-heading"
          className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-5 space-y-2"
        >
          <h2 id="sg-incompletas-heading" className="text-sm font-semibold text-amber-300">
            La última sincronización trajo listas cortadas
          </h2>
          <p className="text-xs text-slate-400">
            La central declara más filas de las que entregó, así que el portal está viendo{" "}
            <strong className="text-slate-300">menos de lo que hay</strong> en:
          </p>
          <ul className="space-y-1 text-sm text-amber-300">
            {listasIncompletas.map((lista) => (
              <li key={lista}>· {LISTAS_DEL_SYNC[lista]}</li>
            ))}
          </ul>
          <p className="text-xs text-slate-400">
            Suele ser la central sobrecargada o una lista que se mueve mientras se la
            recorre: la corrida siguiente puede traerla entera. Si se repite, revisá la
            suite con el proveedor antes de confiar en estos números.
          </p>
        </section>
      )}

      {/* Cuentas que la central dejó de listar — señal de baja, no baja.
          Se renderiza SIEMPRE: un recorrido inverso apagado (guarda abortada)
          y uno funcionando sin ausencias tienen que verse distinto. */}
      <section
        aria-labelledby="sg-ausentes-heading"
        className={`rounded-lg border p-5 space-y-3 ${
          ausentesTotal > 0 || motivoAbortoAusencias
            ? "border-amber-500/40 bg-amber-500/5"
            : "border-slate-700 bg-slate-800/50"
        }`}
      >
        <div>
          <h2
            id="sg-ausentes-heading"
            className={`text-sm font-semibold ${ausentesTotal > 0 ? "text-amber-300" : "text-slate-200"}`}
          >
            {ausentesTotal > 0
              ? `${ausentesTotal} cuenta${ausentesTotal !== 1 ? "s" : ""} que la central dejó de listar`
              : "Cuentas que la central dejó de listar"}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {ausentesTotal > 0 ? (
              <>
                SoftGuard ya no las devuelve en la grilla del CRM. Es la señal más fuerte de que
                están de baja, pero el portal <strong className="text-slate-300">no cambia el
                estado solo</strong>: revisá con la central y decidí vos.
              </>
            ) : (
              "Ninguna por ahora: la central sigue listando todas las cuentas del portal."
            )}
          </p>
        </div>

        {motivoAbortoAusencias && (
          <p
            role="status"
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
          >
            <strong className="font-semibold">La última corrida no evaluó ausencias.</strong>{" "}
            {motivoAbortoAusencias}. Mientras esto siga así, el portal{" "}
            <strong className="font-semibold">no detecta</strong> cuentas que la central deje de
            listar: la lista de abajo puede estar incompleta.
          </p>
        )}

        {ausentes.length > 0 && (
          <ul className="space-y-1.5">
            {ausentes.map((c) => (
              <li key={c.id} className="flex items-baseline justify-between gap-3 text-sm">
                <Link
                  href={`/admin/cuentas/${c.id}`}
                  className="text-slate-300 hover:text-white truncate"
                >
                  <span className="font-mono text-xs text-slate-500">{c.softguard_ref}</span>{" "}
                  {c.descripcion}
                </Link>
                <span className="shrink-0 text-xs text-amber-400 tabular-nums">
                  hace {diasDesde(c.sg_ausente_desde!)} d
                </span>
              </li>
            ))}
          </ul>
        )}
        {ausentesTotal > ausentes.length && ausentes.length > 0 && (
          <p className="text-xs text-slate-500">
            y {ausentesTotal - ausentes.length} más.
          </p>
        )}
      </section>

      <SaludCronsPanel crons={saludCrons} corridas={corridasCron} />

      <SoftGuardModulosPanel />

      <section aria-labelledby="sg-info-heading" className="rounded-lg border border-slate-700 bg-slate-800 p-5 space-y-3">
        <h2 id="sg-info-heading" className="text-sm font-semibold text-slate-200 uppercase tracking-wider">
          Configuración (.env.local)
        </h2>
        <dl className="grid grid-cols-[auto_auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {[
            ["SOFTGUARD_API_BASE", "URL de la suite web (http://<host>:8080)", false],
            ["SOFTGUARD_API_USER", "Usuario de la suite (con línea y módulos asignados)", false],
            ["SOFTGUARD_API_PASS", "Clave del usuario", false],
            ["SOFTGUARD_API_CLIENT_ID", "GUID del cliente OAuth (campo oculto del login)", true],
            ["SOFTGUARD_API_TIMEOUT_MS", "Timeout por request (default 15000)", true],
          ].map(([key, desc, opcional]) => {
            const seteada = Boolean(process.env[key as string]);
            return (
              <div key={key as string} className="contents">
                <dt>
                  <code className="text-xs bg-slate-700 text-slate-200 px-1.5 py-0.5 rounded">
                    {key}
                  </code>
                </dt>
                <dd>
                  {seteada ? (
                    <span className="text-xs font-semibold text-emerald-400">✓ Configurada</span>
                  ) : opcional ? (
                    <span className="text-xs text-slate-500">— Opcional</span>
                  ) : (
                    <span className="text-xs font-semibold text-amber-400">✗ Falta</span>
                  )}
                </dd>
                <dd className="text-slate-400">{desc as string}</dd>
              </div>
            );
          })}
        </dl>
        <p className="text-xs text-slate-500 pt-1">
          Ver{" "}
          <code className="text-slate-400">docs/integracion-softguard.md</code>{" "}
          §&quot;Camino activo&quot; para la arquitectura del ACL y la receta para
          integrar módulos nuevos de la suite.
        </p>
      </section>

      <TutorialContextual
        section="sync-softguard"
        titulo="Guía rápida — SoftGuard"
        steps={TUTORIAL_SOFTGUARD}
      />
    </div>
  );
}
