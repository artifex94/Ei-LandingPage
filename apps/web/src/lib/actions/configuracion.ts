"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit } from "@/lib/audit";
import { requireAdminWithName as requireAdmin } from "@/lib/actions/auth";
import { accionAdmin } from "@/lib/auth/guard";
import { CATALOGO_PARAMETROS, validarValorParametro } from "@/lib/parametros";

export async function actualizarTarifa(formData: FormData) {
  const admin = await requireAdmin();
  if (!admin) return { error: "Sin permisos." };

  const parsed = z.object({ monto: z.coerce.number().min(1) }).safeParse({
    monto: formData.get("monto"),
  });
  if (!parsed.success) return { error: "Monto inválido." };

  await prisma.tarifaHistorico.create({
    data: {
      monto:         parsed.data.monto,
      vigente_desde: new Date(),
      creado_por:    admin.id,
    },
  });

  await sincronizarPrecioAbonoBase(parsed.data.monto, admin.id);

  await registrarAudit({
    admin_id: admin.id, admin_nombre: admin.nombre,
    accion: "ACTUALIZAR_TARIFA", entidad: "tarifa_historico", entidad_id: "global",
    detalle: { monto: parsed.data.monto },
  });
}

/**
 * Replica la tarifa recién guardada como escalón de hoy del servicio
 * ABONO_BASE. La tarifa estándar y el abono base del catálogo son el MISMO
 * precio: si sólo se escribiera `tarifas_historico`, el catálogo (que es lo que
 * ve el portal y lo que compara `tarifaEstandarVigente`) se quedaría con el
 * número viejo y la pantalla de configuración diría una cosa mientras el
 * catálogo dice otra.
 *
 * Best-effort a propósito: mientras el SQL del catálogo no esté aplicado la
 * tabla no existe, y la tarifa ya quedó guardada igual. Mismo criterio que las
 * lecturas de src/lib/servicios/catalogo.ts.
 */
async function sincronizarPrecioAbonoBase(monto: number, adminId: string): Promise<void> {
  try {
    const abono = await prisma.servicio.findUnique({
      where: { codigo: "ABONO_BASE" },
      select: { id: true },
    });
    if (!abono) return;

    // `vigente_desde` es DATE: se normaliza a medianoche UTC para que dos
    // ediciones del mismo día actualicen el escalón en vez de chocar contra el
    // unique (servicio_id, vigente_desde).
    const hoy = new Date();
    const vigente_desde = new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()));

    await prisma.servicioPrecio.upsert({
      where: { servicio_id_vigente_desde: { servicio_id: abono.id, vigente_desde } },
      create: { servicio_id: abono.id, monto, vigente_desde, creado_por: adminId },
      update: { monto, creado_por: adminId },
    });
  } catch (err) {
    console.warn("[configuracion] no se pudo sincronizar el precio de ABONO_BASE del catálogo:", err);
  }
}

// ── Parámetros de negocio ───────────────────────────────────────────────────
// accionAdmin: se invoca programáticamente (await + se lee el retorno) desde
// ParametrosNegocioForm, así la autorización es estructural (fail-closed) y
// ctx.nombre queda disponible para auditoría sin repetir el preámbulo.
export const actualizarParametro = accionAdmin(
  async (ctx, formData: FormData): Promise<{ error?: string }> => {
    const clave = String(formData.get("clave") ?? "");
    const catalogo = CATALOGO_PARAMETROS.find((p) => p.clave === clave);
    if (!catalogo) return { error: "Parámetro desconocido." };

    const validado = validarValorParametro(String(formData.get("valor") ?? ""), catalogo.tipo, catalogo.min);
    if (!validado.ok) return { error: validado.error };

    const anterior = await prisma.parametroNegocio.findUnique({ where: { clave } });

    await prisma.parametroNegocio.upsert({
      where: { clave },
      create: {
        clave,
        valor:       validado.valor,
        tipo:        catalogo.tipo,
        categoria:   catalogo.categoria,
        descripcion: catalogo.descripcion,
        updated_por: ctx.nombre,
      },
      update: {
        valor:       validado.valor,
        updated_por: ctx.nombre,
      },
    });

    await registrarAudit({
      admin_id: ctx.id, admin_nombre: ctx.nombre,
      accion: "ACTUALIZAR_PARAMETRO", entidad: "parametro_negocio", entidad_id: clave,
      detalle: { valor: validado.valor },
      state_transition: {
        prior_state: anterior?.valor ?? `default:${catalogo.defaultValor}`,
        new_state: validado.valor,
      },
    });

    revalidatePath("/admin/configuracion");
    return {};
  },
);
