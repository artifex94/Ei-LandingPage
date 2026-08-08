import type { PrismaClient } from "@/generated/prisma/client";

/**
 * Reversión/limpieza de overrides de suspensión expirados — compartido entre
 * el cierre mensual (paso 0) y el barrido diario. Extraído de
 * `ejecutarCierreMensual` SIN cambios de comportamiento: cuenta con override
 * vencido y deuda → vuelve a SUSPENDIDA_PAGO; sin deuda → solo se limpia el
 * override. Cambio de estado + auditoría atómicos por cuenta.
 */

export interface ResumenOverridesExpirados {
  overridesRevertidos: number;
  overridesLimpiados: number;
}

export async function revertirOverridesSuspensionExpirados(
  prisma: PrismaClient,
  ahora: Date,
): Promise<ResumenOverridesExpirados> {
  const overridesExpirados = await prisma.cuenta.findMany({
    where: { override_activo: true, override_expira: { lt: ahora } },
    select: {
      id: true,
      estado: true,
      descripcion: true,
      pagos: {
        where: { estado: { in: ["PENDIENTE", "VENCIDO"] } },
        select: { id: true },
      },
    },
  });

  let overridesRevertidos = 0;
  let overridesLimpiados = 0;

  for (const cuenta of overridesExpirados) {
    const tieneDeuda = cuenta.pagos.length > 0;

    // Cambio de estado + auditoría atómicos: nunca queda la cuenta modificada
    // sin su registro de auditoría (ni al revés).
    await prisma.$transaction(async (tx) => {
      await tx.cuenta.update({
        where: { id: cuenta.id },
        data: {
          ...(tieneDeuda ? { estado: "SUSPENDIDA_PAGO" as const } : {}),
          override_activo: false,
          override_expira: null,
          override_justificacion: null,
        },
      });

      await tx.auditLog.create({
        data: {
          admin_id: "system",
          admin_nombre: "Cron automático",
          accion: tieneDeuda ? "OVERRIDE_EXPIRED_SUSPENDED" : "OVERRIDE_EXPIRED_CLEAN",
          entidad: "cuenta",
          entidad_id: cuenta.id,
          detalle: JSON.stringify({ descripcion: cuenta.descripcion, deuda_pagos: cuenta.pagos.length }),
          state_transition: JSON.stringify({
            prior_state: "ACTIVE_OVERRIDE",
            new_state: tieneDeuda ? "SUSPENDIDA_PAGO" : cuenta.estado,
          }),
        },
      });
    });

    if (tieneDeuda) overridesRevertidos++;
    else overridesLimpiados++;
  }

  return { overridesRevertidos, overridesLimpiados };
}
