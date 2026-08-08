/**
 * POST /api/cron/softguard
 *
 * Ejecuta los tres jobs de sincronización SoftGuard → portal en secuencia,
 * todos por el ACL de la API web (:8080):
 *   1. syncCuentasWebApi  — dirección + proyección sg_* del panel en Cuenta,
 *      más el recorrido inverso (cuentas que la central dejó de listar)
 *   2. syncEventosWebApi  — importa eventos de alarma nuevos
 *   3. syncEstadoOTWebApi — cierra OTs que la central marcó como cerradas
 *
 * Autenticación: Bearer <CRON_SECRET>
 *
 * Frecuencia recomendada (configurar en cron-job.org o Vercel Cron): cada 5 min.
 * Es seguro: los jobs corren en secuencia para no martillar la suite web.
 */

import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { syncCuentasWebApi, syncEventosWebApi, syncEstadoOTWebApi } from "@/lib/softguard/sync";
import { softguardWebApiConfigured } from "@/lib/softguard/api";
import { conRegistroCronRun } from "@/lib/cron-run";
import { intentarTomarCorrida, liberarCorrida, msDesdeInicioCorrida } from "@/lib/cron-lock";

/** Nombre del cron — el mismo que lee el panel de salud (CRONS_CONOCIDOS). */
const CRON = "softguard-sync";

/**
 * Ventana de la guarda de solapamiento: 3 períodos del cron.
 *
 * Con la cola de alarmas acumulada (un fin de semana sin operador procesando),
 * una corrida puede pasarse de los 5 minutos: el proveedor dispara igual la
 * siguiente y las dos upsertean los mismos eventos y compiten por el pool de
 * Prisma. La corrida que llega mientras hay otra viva no corre: se saltea y lo
 * dice. Pasada la ventana la marca vence, así que una corrida colgada no puede
 * dejar el cron apagado para siempre.
 */
const VENTANA_CORRIDA_MS = 15 * 60_000;

export async function POST(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const auth     = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${cronSecret}`;
  const authBuf  = Buffer.from(auth,     "utf8");
  const expBuf   = Buffer.from(expected, "utf8");
  const valido   =
    authBuf.length === expBuf.length &&
    crypto.timingSafeEqual(authBuf, expBuf);

  if (!valido) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const t0 = Date.now();

  if (!softguardWebApiConfigured()) {
    return NextResponse.json(
      { ok: false, error: "SoftGuard API web sin configurar (SOFTGUARD_API_*)" },
      { status: 503 },
    );
  }

  // Una corrida por vez: dos corridas encabalgadas escriben los mismos
  // EventoAlarma y se pelean el pool de Prisma, y las dos quedan registradas
  // como OK (el cron se ve sano justo cuando está sufriendo).
  if (!intentarTomarCorrida(CRON, VENTANA_CORRIDA_MS)) {
    const hace = msDesdeInicioCorrida(CRON) ?? 0;
    console.warn(
      `[cron/softguard] corrida SALTEADA: ya hay una en curso desde hace ${Math.round(hace / 1000)}s.`,
    );
    return NextResponse.json({
      ok: false,
      saltada: true,
      motivo: "ya hay una corrida en curso",
      en_curso_hace_ms: hace,
    });
  }

  let cuentas, eventos, ots;
  try {
    // En secuencia para no martillar la suite web con requests concurrentes.
    ({ cuentas, eventos, ots } = await conRegistroCronRun(CRON, async () => {
      const cuentas = await syncCuentasWebApi();
      const eventos = await syncEventosWebApi();
      const ots     = await syncEstadoOTWebApi();
      return { cuentas, eventos, ots };
    }));
  } finally {
    liberarCorrida(CRON);
  }

  const duracion_ms = Date.now() - t0;

  // Las listas incompletas se loguean aparte y SIEMPRE que aparezcan: son
  // datos que la central declara tener y el portal no pudo traer (cuentas sin
  // proyectar, alarmas sin importar, OTs sin cerrar). Van también en el JSON
  // de la respuesta, que `conRegistroCronRun` guarda en `CronRun.resumen`.
  const incompletas = [
    cuentas.listaIncompleta ? "cuentas" : null,
    eventos.listaIncompleta ? "eventos-pendientes" : null,
    ots.listaIncompleta ? "ordenes-servicio" : null,
  ].filter(Boolean);

  console.log(
    `[cron/softguard] fuente=webapi ` +
    `cuentas.actualizadas=${cuentas.actualizadas} cuentas.sinMatch=${cuentas.sinMatch} ` +
    `cuentas.solicitudesAuto=${cuentas.solicitudesCreadas} ` +
    `cuentas.ausentesNuevas=${cuentas.ausentesNuevas} cuentas.reaparecidas=${cuentas.reaparecidas} ` +
    (cuentas.motivoAbortoAusencias ? `cuentas.ausenciasOmitidas="${cuentas.motivoAbortoAusencias}" ` : "") +
    `eventos.synced=${eventos.synced} eventos.nuevos=${eventos.nuevos} ` +
    `ots.revisadas=${ots.revisadas} ots.completadas=${ots.completadas} ` +
    (incompletas.length > 0 ? `listasIncompletas="${incompletas.join(",")}" ` : "") +
    `duracion=${duracion_ms}ms`
  );

  return NextResponse.json({
    ok:         true,
    duracion_ms,
    fuente:     "webapi",
    // Explícito para quien lea la respuesta del cron (el proveedor guarda el
    // body): qué listas vinieron cortadas, sin tener que bucear los booleanos.
    listasIncompletas: incompletas,
    cuentas,
    eventos,
    ots,
  });
}
