/**
 * Jobs de sincronización SoftGuard → portal, sobre el ACL de la API web (:8080).
 *
 * syncCuentasWebApi()  — proyecta dirección + estado del panel (sg_*) en Cuenta
 * syncEventosWebApi()  — persiste la cola de eventos pendientes en EventoAlarma
 * syncEstadoOTWebApi() — cierra OTs que la central marcó como cerradas (SerTec)
 *
 * Disparado por POST /api/cron/softguard (Bearer CRON_SECRET).
 * SOLO LECTURA contra SoftGuard.
 *
 * El pipeline SQL directo (1433, vistas vw_ei_*) fue retirado el 2026-06-11:
 * el puerto está filtrado y el ACL lo reemplazó. Historia en git si se reabre.
 */

import { prisma } from "@/lib/prisma/client";
import { softguardWebApiConfigured, fetchCodigosAlarma, fetchEventosPendientes, fetchCuentasDealer, fetchOrdenesServicio } from "./api";
import { decidirAusencias } from "./ausencias";
import {
  AUTO_PREFIX,
  derivarFalloAcDesde,
  descripcionSolicitudAuto,
  evaluarFallosSostenidos,
  umbralFalloHoras,
  type FalloDetectado,
} from "./fallo-sostenido";

// ── syncCuentasWebApi ──────────────────────────────────────────────────────────
//
// Lee la grilla del CRM de la suite web (CuentaByDealer). Además de
// dirección/localidad, proyecta el estado de comunicación del panel (test
// periódico, fallo de AC, último evento) en los campos sg_* de Cuenta.
//
// Detección → acción (Fase 3): un fallo de TST o AC sostenido más allá del
// umbral (SOFTGUARD_FALLO_SOSTENIDO_HORAS, default 24 h) genera una
// SolicitudMantenimiento automática con prefijo [AUTO], que entra al flujo
// existente: bandeja → asignación → OT → técnico. Dedupe: no se crea si la
// cuenta ya tiene una solicitud abierta o una [AUTO] reciente.
//
// Recorrido inverso: además de recorrer lo que la central devuelve, el sync
// mira las cuentas del portal que la central DEJÓ de listar y les estampa
// `sg_ausente_desde`. La decisión (con sus guardas) vive pura en ausencias.ts.

/** Ventana de silencio tras una [AUTO] (aunque la hayan resuelto) — evita spam si el fallo persiste. */
const COOLDOWN_AUTO_MS = 48 * 3_600_000;

async function crearSolicitudSiCorresponde(
  cuentaId: string,
  softguardRef: string,
  fallos: FalloDetectado[],
  ahora: Date,
  umbralHoras: number,
): Promise<boolean> {
  const bloqueante = await prisma.solicitudMantenimiento.findFirst({
    where: {
      cuenta_id: cuentaId,
      OR: [
        { estado: { not: "RESUELTA" } },
        {
          descripcion: { startsWith: AUTO_PREFIX },
          creada_en: { gte: new Date(ahora.getTime() - COOLDOWN_AUTO_MS) },
        },
      ],
    },
    select: { id: true },
  });
  if (bloqueante) return false;

  await prisma.solicitudMantenimiento.create({
    data: {
      cuenta_id: cuentaId,
      descripcion: descripcionSolicitudAuto(softguardRef, fallos, umbralHoras),
      prioridad: "ALTA",
    },
  });
  return true;
}

export interface ResultadoSyncCuentas {
  actualizadas: number;
  sinMatch: number;
  errors: number;
  solicitudesCreadas: number;
  /** Cuentas que la central dejó de listar en esta corrida. */
  ausentesNuevas: number;
  /** Cuentas marcadas como ausentes que la central volvió a listar. */
  reaparecidas: number;
  /** Por qué NO se evaluaron ausencias nuevas (guardas de ausencias.ts). */
  motivoAbortoAusencias?: string;
  configured: boolean;
}

export async function syncCuentasWebApi(): Promise<ResultadoSyncCuentas> {
  const vacio = { actualizadas: 0, sinMatch: 0, solicitudesCreadas: 0, ausentesNuevas: 0, reaparecidas: 0 };

  if (!softguardWebApiConfigured()) {
    return { ...vacio, errors: 0, configured: false };
  }

  let respuesta;
  try {
    respuesta = await fetchCuentasDealer();
  } catch (err) {
    console.error("[syncCuentasWebApi] Error API web:", err);
    return { ...vacio, errors: 1, configured: true };
  }
  const cuentas = respuesta.cuentas;

  // Estado previo del portal: para derivar el inicio del fallo de AC (la
  // central solo da el booleano actual), para tener el id de cada cuenta y
  // para el recorrido inverso (qué esperaba el portal que la central listara).
  const previas = await prisma.cuenta.findMany({
    select: {
      id: true, softguard_ref: true, descripcion: true, estado: true,
      sg_en_fallo_ac: true, sg_fallo_ac_desde: true,
      sg_synced_at: true, sg_ausente_desde: true,
    },
  });
  const prevPorRef = new Map(previas.map((c) => [c.softguard_ref, c]));

  let actualizadas = 0;
  let sinMatch     = 0;
  let errors       = 0;
  let solicitudesCreadas = 0;
  const ahora = new Date();
  const umbral = umbralFalloHoras();

  for (const sg of cuentas) {
    const prev = prevPorRef.get(sg.softguard_ref);
    if (!prev) {
      sinMatch++; // cuentas de la central sin espejo en el portal (ej. línea _SG)
      continue;
    }
    try {
      const fallo_ac_desde = derivarFalloAcDesde(
        sg.en_fallo_ac, prev.sg_en_fallo_ac, prev.sg_fallo_ac_desde, ahora,
      );

      await prisma.cuenta.update({
        where: { id: prev.id },
        data: {
          // Dirección: solo pisar si SoftGuard trae dato (no blanquear lo cargado a mano).
          calle:         sg.calle         ?? undefined,
          localidad:     sg.localidad     ?? undefined,
          provincia:     sg.provincia     ?? undefined,
          codigo_postal: sg.codigo_postal ?? undefined,
          // Proyección sg_*: siempre, es el espejo de la central.
          sg_situacion:        sg.situacion,
          sg_en_fallo_tst:     sg.en_fallo_tst,
          sg_fallo_tst_desde:  sg.fallo_tst_desde,
          sg_ultimo_tst:       sg.ultimo_tst,
          sg_en_fallo_ac:      sg.en_fallo_ac,
          sg_fallo_ac_desde:   fallo_ac_desde,
          sg_ultimo_evento:    sg.ultimo_evento,
          sg_ultimo_evento_at: sg.ultimo_evento_at,
          sg_synced_at:        ahora,
          // `sg_ausente_desde` NO se toca acá: lo escribe (y lo limpia) el
          // recorrido inverso de más abajo, dueño único de ese campo.
        },
      });
      actualizadas++;

      const fallos = evaluarFallosSostenidos({
        en_fallo_tst: sg.en_fallo_tst,
        fallo_tst_desde: sg.fallo_tst_desde,
        en_fallo_ac: sg.en_fallo_ac,
        fallo_ac_desde,
        ahora,
        umbralHoras: umbral,
      });
      if (fallos.length > 0) {
        const creada = await crearSolicitudSiCorresponde(prev.id, sg.softguard_ref, fallos, ahora, umbral);
        if (creada) solicitudesCreadas++;
      }
    } catch (err) {
      console.error("[syncCuentasWebApi] Error cuenta", sg.softguard_ref, err);
      errors++;
    }
  }

  // ── Recorrido inverso: qué dejó de listar la central ────────────────────────
  //
  // El loop de arriba solo ve lo que la central devuelve; las cuentas del
  // portal que SoftGuard dejó de listar envejecían en silencio. Que la central
  // ya no tenga una cuenta es la señal más fuerte de que está de baja, así que
  // la fechamos en `sg_ausente_desde` para que el informe de brecha pueda decir
  // "hace N días que no aparece".
  //
  // NO cambia `Cuenta.estado`: esto es una SEÑAL, no una decisión. Dar de baja
  // es siempre decisión humana; un timeout de la API no puede suspender a nadie.
  //
  // Tampoco marca por un solo hueco: `decidirAusencias` exige que la cuenta
  // haya faltado también en la corrida anterior y hace más de
  // HORAS_CORROBORACION. La corroboración sale de `sg_synced_at` (la última
  // corrida en la que la central sí la listó), que es lo que el loop de arriba
  // acaba de estampar — por eso `previas` se lee ANTES de tocar nada.
  //
  // Nunca aborta el sync: si algo falla acá, la proyección sg_* ya quedó
  // guardada y esto se reintenta en la próxima corrida.
  let ausentesNuevas = 0;
  let reaparecidas   = 0;
  let motivoAbortoAusencias: string | undefined;

  try {
    const decision = decidirAusencias({
      refsEnRespuesta: new Set(cuentas.map((c) => c.softguard_ref)),
      // Hecho duro: la grilla informó más filas de las que devolvió. Con la
      // lista cortada, el silencio de una cuenta no significa nada.
      respuestaTruncada: respuesta.truncada,
      // Una cuenta ya dada de baja no necesita que le avisen que no está.
      cuentasDelPortal: previas
        .filter((c) => c.estado !== "BAJA_DEFINITIVA")
        .map((c) => ({
          softguard_ref:    c.softguard_ref,
          sg_synced_at:     c.sg_synced_at,
          sg_ausente_desde: c.sg_ausente_desde,
        })),
      ahora,
    });
    motivoAbortoAusencias = decision.motivoAborto;

    if (decision.limpiar.length > 0) {
      const { count } = await prisma.cuenta.updateMany({
        where: { softguard_ref: { in: decision.limpiar } },
        data:  { sg_ausente_desde: null },
      });
      reaparecidas = count;
    }

    for (const ref of decision.marcar) {
      const prev = prevPorRef.get(ref);
      if (!prev) continue;

      // Marca + auditoría ATÓMICAS (mismo criterio que cierre-mensual.ts):
      // nunca queda la cuenta marcada sin su registro de auditoría. Si se
      // rompieran en dos, un fallo entre ambas dejaría `sg_ausente_desde`
      // puesto y sin AuditLog, y ese log ya no se escribe nunca — la cuenta no
      // vuelve a entrar en `marcar` porque exige `sg_ausente_desde === null`.
      // Se perdería el rastro justo en la cuenta donde algo salió mal.
      //
      // Rastreable a propósito: esta marca es el insumo de una eventual baja,
      // y quien la revise tiene que poder ver de qué corrida salió. Sin
      // `state_transition`: el estado de la cuenta no cambió.
      await prisma.$transaction(async (tx) => {
        await tx.cuenta.update({
          where: { id: prev.id },
          data:  { sg_ausente_desde: ahora },
        });

        await tx.auditLog.create({
          data: {
            admin_id:     "system",
            admin_nombre: "Cron sync SoftGuard",
            accion:       "SG_CUENTA_AUSENTE_EN_CENTRAL",
            entidad:      "cuenta",
            entidad_id:   prev.id,
            detalle: JSON.stringify({
              softguard_ref:      ref,
              descripcion:        prev.descripcion,
              ultimo_sync:        prev.sg_synced_at,
              cuentas_en_respuesta: cuentas.length,
            }),
          },
        });
      });
      ausentesNuevas++;
    }

    if (motivoAbortoAusencias) {
      console.warn("[syncCuentasWebApi] recorrido inverso omitido —", motivoAbortoAusencias);
    }
  } catch (err) {
    console.error("[syncCuentasWebApi] Error en el recorrido inverso:", err);
    errors++;
    motivoAbortoAusencias ??= "error al persistir las ausencias (ver logs)";
  }

  return {
    actualizadas, sinMatch, errors, solicitudesCreadas,
    ausentesNuevas, reaparecidas, motivoAbortoAusencias,
    configured: true,
  };
}

// ── syncEventosWebApi ──────────────────────────────────────────────────────────
//
// Trae la cola de eventos pendientes del multimonitor (alarmas sin atender) y
// los persiste en EventoAlarma, incluyendo la zona (zon_cdescripcion / rec_czona).

export async function syncEventosWebApi(): Promise<{
  synced: number;
  nuevos: number;
  errors: number;
  configured: boolean;
}> {
  if (!softguardWebApiConfigured()) {
    return { synced: 0, nuevos: 0, errors: 0, configured: false };
  }

  let catalogo;
  let eventos;
  try {
    catalogo = await fetchCodigosAlarma();
    eventos  = await fetchEventosPendientes(catalogo, 500);
  } catch (err) {
    console.error("[syncEventosWebApi] Error API web:", err);
    return { synced: 0, nuevos: 0, errors: 1, configured: true };
  }

  let synced = 0;
  let nuevos = 0;
  let errors = 0;

  for (const ev of eventos) {
    try {
      const cuenta = await prisma.cuenta.findFirst({
        where:  { softguard_ref: ev.softguard_ref },
        select: { id: true },
      });

      // Backfill del iid interno de la central: solo viaja en los eventos (rec_iidcuenta),
      // no en el grid de cuentas. Lo necesita el portal para traer los contactos de aviso.
      if (cuenta?.id && ev.iid_cuenta > 0) {
        await prisma.cuenta.updateMany({
          where: { id: cuenta.id, iid_softguard: null },
          data:  { iid_softguard: ev.iid_cuenta },
        });
      }

      // Eventos pendientes = alarmas sin atender → estado NUEVO en el portal.
      const upserted = await prisma.eventoAlarma.upsert({
        where: {
          softguard_ref_fecha_evento_codigo: {
            softguard_ref: ev.softguard_ref,
            fecha_evento:  ev.fecha_evento,
            codigo:        ev.codigo,
          },
        },
        create: {
          cuenta_id:          cuenta?.id ?? null,
          softguard_ref:      ev.softguard_ref,
          fecha_evento:       ev.fecha_evento,
          codigo:             ev.codigo,
          descripcion:        ev.descripcion,
          zona:               ev.zona,
          prioridad:          ev.prioridad,
          operador_softguard: ev.operador_id,
          estado:             "NUEVO",
          resolucion:         ev.observacion,
          raw:                ev.id_evento,
        },
        update: {
          // No pisar el estado si el admin del portal ya lo procesó manualmente.
          descripcion:        ev.descripcion,
          zona:               ev.zona,
          operador_softguard: ev.operador_id,
          resolucion:         ev.observacion,
          synced_at:          new Date(),
        },
        select: { estado: true },
      });

      synced++;
      if (upserted.estado === "NUEVO") nuevos++;
    } catch (err) {
      console.error("[syncEventosWebApi] Error evento", ev.id_evento, err);
      errors++;
    }
  }

  return { synced, nuevos, errors, configured: true };
}

// ── syncEstadoOTWebApi ────────────────────────────────────────────────────────
//
// Lee el módulo Servicio Técnico (/Rest/search/ServTec). Criterio de cierre
// EMPÍRICO de la UI oficial: una orden está cerrada cuando su estado sale del
// set activo (1,2,5,6) Y tiene fecha de cierre — NO el "estado=2" que asumía
// el pipeline SQL retirado (nunca se pudo validar).

export async function syncEstadoOTWebApi(): Promise<{
  revisadas: number;
  completadas: number;
  configured: boolean;
}> {
  if (!softguardWebApiConfigured()) {
    return { revisadas: 0, completadas: 0, configured: false };
  }

  const otsConRef = await prisma.ordenTrabajo.findMany({
    where: {
      st_softguard_numero: { not: null },
      estado: { notIn: ["COMPLETADA", "CANCELADA"] },
    },
    select: { id: true, st_softguard_numero: true },
  });

  if (otsConRef.length === 0) return { revisadas: 0, completadas: 0, configured: true };

  let ordenes;
  try {
    ordenes = await fetchOrdenesServicio({ limit: 1000 });
  } catch (err) {
    console.error("[syncEstadoOTWebApi] Error API web:", err);
    return { revisadas: otsConRef.length, completadas: 0, configured: true };
  }

  const porNumero = new Map(ordenes.map((o) => [String(o.numero), o]));
  let completadas = 0;

  for (const ot of otsConRef) {
    const orden = porNumero.get(String(ot.st_softguard_numero));
    if (!orden?.cerrada) continue;

    await prisma.ordenTrabajo.update({
      where: { id: ot.id },
      data:  { estado: "COMPLETADA", updated_at: new Date() },
    });
    completadas++;
  }

  return { revisadas: otsConRef.length, completadas, configured: true };
}
