/**
 * Cron endpoint — barrido diario. Llamar una vez por día:
 *   POST /api/cron/diario
 *   Authorization: Bearer <CRON_SECRET>
 *
 * La lógica vive en src/lib/cron/barrido-diario.ts. Este handler solo
 * autentica y delega — mismo patrón que /api/cron (cierre mensual).
 *
 * Configurar en Vercel Cron (vercel.json) o cron-job.org.
 */

import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma/client";
import { ejecutarBarridoDiario } from "@/lib/cron/barrido-diario";
import { conRegistroCronRun } from "@/lib/cron-run";

export async function POST(req: NextRequest) {
  // ── Autenticación — comparación timing-safe para evitar timing oracle ──────
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const auth = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${cronSecret}`;
  const authBuf = Buffer.from(auth, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  const valido =
    authBuf.length === expBuf.length && crypto.timingSafeEqual(authBuf, expBuf);
  if (!valido) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const r = await conRegistroCronRun("barrido-diario", () => ejecutarBarridoDiario(prisma));

  console.log(
    `[cron-diario] procesandoAPendiente=${r.procesandoRevertidosPendiente} ` +
      `procesandoAVencido=${r.procesandoRevertidosVencido} (limite=${r.diasLimiteProcesando} días) ` +
      `overridesRevertidos=${r.overridesRevertidos} overridesLimpiados=${r.overridesLimpiados} ` +
      `reservasLiberadas=${r.reservasLiberadas} unidadesLiberadas=${r.unidadesLiberadas}`,
  );

  return NextResponse.json({ ok: true, resumen: r });
}
