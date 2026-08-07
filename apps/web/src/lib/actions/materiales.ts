"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAuditTx } from "@/lib/audit";
import { accionAdmin } from "@/lib/auth/guard";
import { UUID_RE } from "@/lib/constants/validation";
import { unidadAdmiteDecimales } from "@/lib/ot-materiales";
import { validarVinculoMaterial } from "@/lib/stock";

/**
 * Catálogo de INSUMOS de OT (`MaterialCatalogo`) — el ABM que nunca tuvo.
 *
 * Hasta acá estos materiales entraban sólo por el seed o a mano en la base: el
 * técnico elegía de una lista que nadie podía editar sin abrir Supabase. Son
 * los consumibles de una instalación (cable, precintos, tarugos), con costo de
 * referencia y una unidad que puede admitir decimales — SIN stock ni precio de
 * venta, porque no se venden.
 *
 * Vive en /admin/productos y no en una ruta propia: es la contracara del
 * catálogo vendible y comparte con él la única cosa que los une —el VÍNCULO—,
 * que es justo la decisión que se toma mirando las dos listas al lado. Una ruta
 * aparte obligaría a ir y volver para responder "¿este insumo es el mismo
 * sensor que vendo?".
 *
 * EL VÍNCULO (`Producto.material_id`, 1:1) es lo que hace que cerrar una OT
 * descuente el depósito. Sus reglas viven en `validarVinculoMaterial`
 * (src/lib/stock.ts) — acá sólo se leen los dos lados y se escribe.
 */

type EstadoAccion = {
  ok?: boolean;
  error?: string;
  mensaje?: string;
  /**
   * Eco de lo tipeado cuando la acción falla. React 19 resetea el form en CADA
   * submit, también cuando la acción devuelve error: sin esto, un nombre
   * repetido vacía el formulario entero (ver src/lib/actions/productos.ts).
   */
  valores?: Record<string, string>;
};

function revalidar() {
  revalidatePath("/admin/productos");
  // El técnico elige de este catálogo en el campo.
  revalidatePath("/tecnico");
}

/** Unidades sugeridas. No es una lista cerrada: el campo acepta texto libre. */
export const UNIDADES_SUGERIDAS = ["unidad", "juego", "metros", "rollo", "caja"] as const;

const SIN_VINCULO = "";

function texto(formData: FormData, campo: string): string {
  const valor = formData.get(campo);
  return typeof valor === "string" ? valor.trim() : "";
}

const CAMPOS_FORM = ["nombre", "unidad", "costo_referencia", "producto_id", "activo"] as const;

function ecoFormulario(formData: FormData): Record<string, string> {
  const eco: Record<string, string> = {};
  for (const campo of CAMPOS_FORM) {
    const valor = formData.get(campo);
    if (typeof valor === "string") eco[campo] = valor;
  }
  return eco;
}

const materialSchema = z.object({
  nombre: z
    .string()
    .min(2, "El nombre del insumo es obligatorio.")
    .max(120, "El nombre es demasiado largo."),
  unidad: z
    .string()
    .min(1, "Cargá la unidad en la que se mide (unidad, metros, juego…).")
    .max(20, "La unidad es demasiado larga."),
  // "" es null (no está cargado), no 0 (vale cero).
  costo_referencia: z
    .string()
    .refine((v) => v === "" || Number.isFinite(Number(v)), "El costo tiene que ser un número.")
    .transform((v) => (v === "" ? null : Number(v)))
    .refine((n) => n === null || (n >= 0 && n <= 99_999_999), "El costo tiene que estar entre 0 y 99999999."),
});

/**
 * Resuelve el vínculo con un producto, si se pidió uno.
 *
 * Devuelve el `producto_id` a escribir (o `null` para desvincular) y el nombre
 * para el mensaje. Toda la validación de negocio la hace la función pura.
 */
async function resolverVinculo(
  tx: Parameters<typeof registrarAuditTx>[0],
  params: { materialId: string; unidad: string; productoId: string },
): Promise<
  | {
      ok: true;
      productoId: string | null;
      productoNombre: string | null;
      anterior: string | null;
      anteriorNombre: string | null;
    }
  | { ok: false; error: string }
> {
  // Producto que HOY apunta a este material (el vínculo se guarda del lado del
  // producto, así que "desvincular" es limpiarle la columna a ese producto).
  const vinculadoActual = await tx.producto.findFirst({
    where: { material_id: params.materialId },
    select: { id: true, nombre: true },
  });
  const anterior = vinculadoActual?.id ?? null;
  const anteriorNombre = vinculadoActual?.nombre ?? null;

  if (params.productoId === SIN_VINCULO) {
    return { ok: true, productoId: null, productoNombre: null, anterior, anteriorNombre };
  }
  if (!UUID_RE.test(params.productoId)) return { ok: false, error: "Producto inválido." };

  const producto = await tx.producto.findUnique({
    where: { id: params.productoId },
    select: {
      id: true,
      nombre: true,
      material_id: true,
      _count: { select: { componentes: true } },
    },
  });
  if (!producto) return { ok: false, error: "Ese producto ya no existe." };

  const validacion = validarVinculoMaterial({
    producto: {
      id: producto.id,
      materialIdActual: producto.material_id,
      esVirtual: producto._count.componentes > 0,
    },
    material: { id: params.materialId, unidad: params.unidad, productoIdActual: anterior },
    unidadAdmiteDecimales: unidadAdmiteDecimales(params.unidad),
  });
  if (!validacion.ok) return { ok: false, error: validacion.error };

  return {
    ok: true,
    productoId: producto.id,
    productoNombre: producto.nombre,
    anterior,
    anteriorNombre,
  };
}

/** Escribe el vínculo: limpia el producto anterior y marca el nuevo. */
async function aplicarVinculo(
  tx: Parameters<typeof registrarAuditTx>[0],
  params: { materialId: string; productoId: string | null; anterior: string | null },
): Promise<void> {
  if (params.anterior === params.productoId) return;

  if (params.anterior) {
    await tx.producto.update({
      where: { id: params.anterior },
      data: { material_id: null },
    });
  }
  if (params.productoId) {
    await tx.producto.update({
      where: { id: params.productoId },
      data: { material_id: params.materialId },
    });
  }
}

/**
 * Qué pasó con el vínculo, dicho en el mensaje de éxito.
 *
 * SOLTARLO también se cuenta: es un cambio invisible en la pantalla —el insumo
 * se sigue viendo igual— con una consecuencia grande (cerrar una OT deja de
 * mover el depósito). Un "Se guardó X." a secas dejaba al operador creyendo que
 * el vínculo seguía en pie.
 */
function mensajeVinculo(params: { antes: string | null; ahora: string | null }): string {
  if (params.ahora) {
    return ` Vinculado a ${params.ahora}: al cerrar una OT con este insumo se descuenta del depósito.`;
  }
  if (params.antes) {
    return ` OJO: quedó SIN vincular (antes descontaba de ${params.antes}), así que usarlo en una OT ya no mueve el depósito.`;
  }
  return "";
}

// ── Alta ────────────────────────────────────────────────────────────────────

export const crearMaterial = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const valores = ecoFormulario(formData);

    const input = materialSchema.safeParse({
      nombre: texto(formData, "nombre"),
      unidad: texto(formData, "unidad"),
      costo_referencia: texto(formData, "costo_referencia"),
    });
    if (!input.success) {
      return { error: input.error.issues[0]?.message ?? "Datos inválidos.", valores };
    }

    // El nombre es lo que el técnico lee en la lista del celular: dos "Cable
    // 2x1" no se distinguen y terminan con la mitad del consumo en cada uno.
    const repetido = await prisma.materialCatalogo.findFirst({
      where: { nombre: { equals: input.data.nombre, mode: "insensitive" } },
      select: { id: true },
    });
    if (repetido) {
      return { error: `Ya hay un insumo que se llama "${input.data.nombre}".`, valores };
    }

    const productoId = texto(formData, "producto_id");

    try {
      const resultado = await prisma.$transaction(async (tx) => {
        const creado = await tx.materialCatalogo.create({
          data: {
            nombre: input.data.nombre,
            unidad: input.data.unidad,
            costo_referencia: input.data.costo_referencia,
            activo: true,
          },
          select: { id: true, nombre: true },
        });

        const vinculo = await resolverVinculo(tx, {
          materialId: creado.id,
          unidad: input.data.unidad,
          productoId,
        });
        if (!vinculo.ok) return { error: vinculo.error, valores };

        await aplicarVinculo(tx, {
          materialId: creado.id,
          productoId: vinculo.productoId,
          anterior: vinculo.anterior,
        });

        await registrarAuditTx(tx, {
          admin_id: ctx.id,
          admin_nombre: ctx.nombre,
          accion: "MATERIAL_CREADO",
          entidad: "material_catalogo",
          entidad_id: creado.id,
          detalle: {
            nombre: creado.nombre,
            unidad: input.data.unidad,
            costo_referencia: input.data.costo_referencia,
            producto_id: vinculo.productoId,
          },
          state_transition: { prior_state: null, new_state: "ACTIVO" },
        });

        return {
          ok: true as const,
          mensaje: `Se creó el insumo ${creado.nombre}.${mensajeVinculo({
            antes: vinculo.anteriorNombre,
            ahora: vinculo.productoNombre,
          })}`,
        };
      });

      if ("error" in resultado) return resultado;
      revalidar();
      return resultado;
    } catch (error) {
      console.error("[materiales] error al crear el insumo:", error);
      return { error: "No se pudo crear el insumo. Intentá de nuevo.", valores };
    }
  },
);

// ── Edición ─────────────────────────────────────────────────────────────────

export const actualizarMaterial = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const valores = ecoFormulario(formData);
    const id = texto(formData, "id");
    if (!UUID_RE.test(id)) return { error: "Insumo inválido.", valores };

    const input = materialSchema.safeParse({
      nombre: texto(formData, "nombre"),
      unidad: texto(formData, "unidad"),
      costo_referencia: texto(formData, "costo_referencia"),
    });
    if (!input.success) {
      return { error: input.error.issues[0]?.message ?? "Datos inválidos.", valores };
    }

    const anterior = await prisma.materialCatalogo.findUnique({ where: { id } });
    if (!anterior) return { error: "Ese insumo ya no existe.", valores };

    const repetido = await prisma.materialCatalogo.findFirst({
      where: { id: { not: id }, nombre: { equals: input.data.nombre, mode: "insensitive" } },
      select: { id: true },
    });
    if (repetido) {
      return { error: `Ya hay otro insumo que se llama "${input.data.nombre}".`, valores };
    }

    const activo = formData.get("activo") !== null;
    const productoId = texto(formData, "producto_id");

    try {
      const resultado = await prisma.$transaction(async (tx) => {
        const vinculo = await resolverVinculo(tx, {
          materialId: id,
          unidad: input.data.unidad,
          productoId,
        });
        if (!vinculo.ok) return { error: vinculo.error, valores };

        await tx.materialCatalogo.update({
          where: { id },
          data: {
            nombre: input.data.nombre,
            unidad: input.data.unidad,
            costo_referencia: input.data.costo_referencia,
            activo,
          },
        });

        await aplicarVinculo(tx, {
          materialId: id,
          productoId: vinculo.productoId,
          anterior: vinculo.anterior,
        });

        await registrarAuditTx(tx, {
          admin_id: ctx.id,
          admin_nombre: ctx.nombre,
          accion: "MATERIAL_ACTUALIZADO",
          entidad: "material_catalogo",
          entidad_id: id,
          detalle: {
            nombre: { antes: anterior.nombre, ahora: input.data.nombre },
            unidad: { antes: anterior.unidad, ahora: input.data.unidad },
            costo_referencia: {
              antes: anterior.costo_referencia === null ? null : Number(anterior.costo_referencia),
              ahora: input.data.costo_referencia,
            },
            vinculo: { antes: vinculo.anterior, ahora: vinculo.productoId },
          },
          state_transition: {
            prior_state: anterior.activo ? "ACTIVO" : "INACTIVO",
            new_state: activo ? "ACTIVO" : "INACTIVO",
          },
        });

        return {
          ok: true as const,
          mensaje: `Se guardó ${input.data.nombre}.${mensajeVinculo({
            antes: vinculo.anteriorNombre,
            ahora: vinculo.productoNombre,
          })}`,
        };
      });

      if ("error" in resultado) return resultado;
      revalidar();
      return resultado;
    } catch (error) {
      console.error("[materiales] error al guardar el insumo:", error);
      return { error: "No se pudo guardar el insumo. Intentá de nuevo.", valores };
    }
  },
);
