"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit } from "@/lib/audit";
import { accionAdmin } from "@/lib/auth/guard";
import { errorDeMetadataServicio, parsearFechaISO } from "@/lib/constants/servicios";

/**
 * Administración del CATÁLOGO comercial (/admin/servicios).
 *
 * Reglas que se sostienen desde acá:
 *
 *  - El `codigo` NO se edita nunca. Es la clave que usan el seed, el script de
 *    migración, `validarContratacion` (grupo exclusivo y prerequisitos) y los
 *    `PagoItem` ya emitidos. Renombrarlo dejaría contrataciones apuntando a un
 *    servicio que "no existe" y prerequisitos rotos en silencio.
 *  - Los precios NO se editan ni se borran: se agrega un escalón nuevo con su
 *    `vigente_desde`. Es la misma decisión que `TarifaHistorico` — pisar un
 *    precio pasado reescribe cuánto valía el servicio en meses ya facturados.
 *  - `activo = false` es disponibilidad COMERCIAL (deja de venderse), no baja
 *    de los contratos vigentes. Para dejar de cobrarle a alguien hay que cerrar
 *    su contratación (ver src/lib/actions/contrataciones.ts).
 */

type EstadoAccion = { ok?: boolean; error?: string; mensaje?: string };

const RUTAS_A_REVALIDAR = ["/admin/servicios", "/admin/configuracion", "/portal/servicios"];

function revalidarCatalogo() {
  for (const ruta of RUTAS_A_REVALIDAR) revalidatePath(ruta);
}

// ── Validación ──────────────────────────────────────────────────────────────

/** Sólo mayúsculas, números y guión bajo: el código viaja a SQL y a scripts. */
const CODIGO_RE = /^[A-Z][A-Z0-9_]{2,29}$/;

const opcional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable();

/** Checkbox de formulario: presente = "on". */
function flag(formData: FormData, campo: string): boolean {
  return formData.get(campo) !== null;
}

/**
 * La ficha comercial se guarda como JSON plano. Se valida que parsee, que sea
 * un objeto y que cada campo conocido tenga el TIPO que la pantalla sabe
 * mostrar. Sin lo último, un `{"funciones":3}` se guardaba tranquilo y después
 * volteaba /portal/servicios para todos los clientes de ese servicio: el
 * componente es un Server Component y `[...3]` tira dentro del render.
 * `parseMetadataServicio` descarta lo que no entiende, pero el admin tiene que
 * enterarse acá y no creer que cargó algo que nadie ve.
 */
function validarMetadata(raw: string | null): { ok: true; valor: string | null } | { ok: false; error: string } {
  if (!raw) return { ok: true, valor: null };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "La ficha comercial tiene que ser un objeto JSON (por ejemplo {\"dispositivos\":8})." };
    }
    const error = errorDeMetadataServicio(parsed as Record<string, unknown>);
    if (error) return { ok: false, error };
    return { ok: true, valor: JSON.stringify(parsed) };
  } catch {
    return { ok: false, error: "La ficha comercial no es un JSON válido." };
  }
}

/** El prerequisito tiene que existir y no puede ser el servicio mismo (ciclo trivial). */
async function validarPrerequisito(
  requiereCodigo: string | null,
  codigoPropio: string,
): Promise<string | null> {
  if (!requiereCodigo) return null;
  if (requiereCodigo === codigoPropio) return "Un servicio no puede requerirse a sí mismo.";
  const existe = await prisma.servicio.findUnique({
    where: { codigo: requiereCodigo },
    select: { id: true },
  });
  return existe ? null : `No existe ningún servicio con el código ${requiereCodigo}.`;
}

// ── Crear servicio ──────────────────────────────────────────────────────────

const crearSchema = z.object({
  codigo: z
    .string()
    .trim()
    .toUpperCase()
    .regex(CODIGO_RE, "El código va en MAYÚSCULAS, sin espacios (ej. SP_FULL)."),
  nombre: z.string().trim().min(3, "El nombre es obligatorio.").max(120),
  descripcion: opcional(1000),
  tipo: z.enum(["ABONO_BASE", "ADDON", "APP_MODULO"]),
  ambito: z.enum(["CUENTA", "TITULAR"]),
  grupo_exclusivo: opcional(60),
  requiere_codigo: opcional(30),
  metadata: opcional(4000),
  orden: z.coerce.number().int().min(0).max(9999),
});

export const crearServicio = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = crearSchema.safeParse({
      codigo: formData.get("codigo"),
      nombre: formData.get("nombre"),
      descripcion: formData.get("descripcion"),
      tipo: formData.get("tipo"),
      ambito: formData.get("ambito"),
      grupo_exclusivo: formData.get("grupo_exclusivo"),
      requiere_codigo: formData.get("requiere_codigo"),
      metadata: formData.get("metadata"),
      orden: formData.get("orden") || 0,
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const metadata = validarMetadata(input.data.metadata);
    if (!metadata.ok) return { error: metadata.error };

    const requiereUpper = input.data.requiere_codigo?.toUpperCase() ?? null;
    const errorPrereq = await validarPrerequisito(requiereUpper, input.data.codigo);
    if (errorPrereq) return { error: errorPrereq };

    const yaExiste = await prisma.servicio.findUnique({
      where: { codigo: input.data.codigo },
      select: { id: true },
    });
    if (yaExiste) return { error: `Ya existe un servicio con el código ${input.data.codigo}.` };

    const servicio = await prisma.servicio.create({
      data: {
        codigo: input.data.codigo,
        nombre: input.data.nombre,
        descripcion: input.data.descripcion,
        tipo: input.data.tipo,
        ambito: input.data.ambito,
        grupo_exclusivo: input.data.grupo_exclusivo,
        requiere_codigo: requiereUpper,
        facturable: flag(formData, "facturable"),
        contratable_online: flag(formData, "contratable_online"),
        permite_cantidad: flag(formData, "permite_cantidad"),
        metadata: metadata.valor,
        orden: input.data.orden,
        activo: true,
      },
      select: { id: true, codigo: true, nombre: true },
    });

    await registrarAudit({
      admin_id: ctx.id,
      admin_nombre: ctx.nombre,
      accion: "SERVICIO_CREADO",
      entidad: "servicio",
      entidad_id: servicio.id,
      detalle: { codigo: servicio.codigo, nombre: servicio.nombre, tipo: input.data.tipo, ambito: input.data.ambito },
      state_transition: { prior_state: null, new_state: "ACTIVO" },
    });

    revalidarCatalogo();
    return { ok: true, mensaje: `Se creó ${servicio.nombre}. Cargale un precio para poder venderlo.` };
  },
);

// ── Actualizar servicio ─────────────────────────────────────────────────────

const actualizarSchema = z.object({
  id: z.string().uuid("Servicio inválido."),
  nombre: z.string().trim().min(3, "El nombre es obligatorio.").max(120),
  descripcion: opcional(1000),
  grupo_exclusivo: opcional(60),
  requiere_codigo: opcional(30),
  metadata: opcional(4000),
  orden: z.coerce.number().int().min(0).max(9999),
});

export const actualizarServicio = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = actualizarSchema.safeParse({
      id: formData.get("id"),
      nombre: formData.get("nombre"),
      descripcion: formData.get("descripcion"),
      grupo_exclusivo: formData.get("grupo_exclusivo"),
      requiere_codigo: formData.get("requiere_codigo"),
      metadata: formData.get("metadata"),
      orden: formData.get("orden") || 0,
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const metadata = validarMetadata(input.data.metadata);
    if (!metadata.ok) return { error: metadata.error };

    const anterior = await prisma.servicio.findUnique({ where: { id: input.data.id } });
    if (!anterior) return { error: "El servicio ya no existe." };

    const requiereUpper = input.data.requiere_codigo?.toUpperCase() ?? null;
    const errorPrereq = await validarPrerequisito(requiereUpper, anterior.codigo);
    if (errorPrereq) return { error: errorPrereq };

    const activo = flag(formData, "activo");

    await prisma.servicio.update({
      where: { id: input.data.id },
      data: {
        nombre: input.data.nombre,
        descripcion: input.data.descripcion,
        grupo_exclusivo: input.data.grupo_exclusivo,
        requiere_codigo: requiereUpper,
        facturable: flag(formData, "facturable"),
        contratable_online: flag(formData, "contratable_online"),
        permite_cantidad: flag(formData, "permite_cantidad"),
        metadata: metadata.valor,
        orden: input.data.orden,
        activo,
      },
    });

    await registrarAudit({
      admin_id: ctx.id,
      admin_nombre: ctx.nombre,
      accion: "SERVICIO_ACTUALIZADO",
      entidad: "servicio",
      entidad_id: anterior.id,
      detalle: {
        codigo: anterior.codigo,
        nombre: { antes: anterior.nombre, ahora: input.data.nombre },
        facturable: flag(formData, "facturable"),
        contratable_online: flag(formData, "contratable_online"),
        permite_cantidad: flag(formData, "permite_cantidad"),
        grupo_exclusivo: input.data.grupo_exclusivo,
        requiere_codigo: requiereUpper,
      },
      state_transition: {
        prior_state: anterior.activo ? "ACTIVO" : "DISCONTINUADO",
        new_state: activo ? "ACTIVO" : "DISCONTINUADO",
      },
    });

    revalidarCatalogo();
    return { ok: true, mensaje: `Se guardó ${input.data.nombre}.` };
  },
);

// ── Activar / discontinuar ──────────────────────────────────────────────────

/**
 * Atajo del listado. Discontinuar NO da de baja a nadie: los que ya lo tienen
 * lo siguen pagando hasta que se cierre su contratación. El mensaje lo dice
 * explícito para que nadie use este botón creyendo que corta el cobro.
 */
export const alternarActivoServicio = accionAdmin(
  async (ctx, id: string, activo: boolean): Promise<EstadoAccion> => {
    const servicio = await prisma.servicio.findUnique({
      where: { id },
      select: { id: true, codigo: true, nombre: true, activo: true },
    });
    if (!servicio) return { error: "El servicio ya no existe." };
    if (servicio.activo === activo) return { ok: true };

    const vigentes = await prisma.cuentaServicio.count({
      where: { servicio_id: id, vigente_hasta: null, estado: { not: "CANCELADA" } },
    });

    await prisma.servicio.update({ where: { id }, data: { activo } });

    await registrarAudit({
      admin_id: ctx.id,
      admin_nombre: ctx.nombre,
      accion: activo ? "SERVICIO_ACTIVADO" : "SERVICIO_DISCONTINUADO",
      entidad: "servicio",
      entidad_id: servicio.id,
      detalle: { codigo: servicio.codigo, contrataciones_vigentes: vigentes },
      state_transition: {
        prior_state: servicio.activo ? "ACTIVO" : "DISCONTINUADO",
        new_state: activo ? "ACTIVO" : "DISCONTINUADO",
      },
    });

    revalidarCatalogo();

    if (!activo && vigentes > 0) {
      return {
        ok: true,
        mensaje: `${servicio.nombre} dejó de venderse. Las ${vigentes} contrataciones vigentes se siguen cobrando hasta que las des de baja una por una.`,
      };
    }
    return { ok: true, mensaje: activo ? `${servicio.nombre} vuelve a venderse.` : `${servicio.nombre} dejó de venderse.` };
  },
);

// ── Agregar escalón de precio ───────────────────────────────────────────────

const precioSchema = z.object({
  servicio_id: z.string().uuid("Servicio inválido."),
  monto: z.coerce.number().min(0, "El monto no puede ser negativo.").max(99_999_999),
  vigente_desde: z.string().trim().min(1, "Elegí desde cuándo rige el precio."),
});

export const agregarPrecioServicio = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = precioSchema.safeParse({
      servicio_id: formData.get("servicio_id"),
      monto: formData.get("monto"),
      vigente_desde: formData.get("vigente_desde"),
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const vigenteDesde = parsearFechaISO(input.data.vigente_desde);
    if (!vigenteDesde) return { error: "La fecha no es válida." };

    const servicio = await prisma.servicio.findUnique({
      where: { id: input.data.servicio_id },
      select: {
        id: true,
        codigo: true,
        nombre: true,
        precios: { orderBy: { vigente_desde: "desc" }, take: 1, select: { monto: true } },
      },
    });
    if (!servicio) return { error: "El servicio ya no existe." };

    const duplicado = await prisma.servicioPrecio.findUnique({
      where: {
        servicio_id_vigente_desde: { servicio_id: servicio.id, vigente_desde: vigenteDesde },
      },
      select: { id: true },
    });
    if (duplicado) {
      return { error: "Ya hay un escalón que arranca ese día. Elegí otra fecha o editá el catálogo desde el historial." };
    }

    await prisma.servicioPrecio.create({
      data: {
        servicio_id: servicio.id,
        monto: input.data.monto,
        vigente_desde: vigenteDesde,
        creado_por: ctx.id,
      },
    });

    await registrarAudit({
      admin_id: ctx.id,
      admin_nombre: ctx.nombre,
      accion: "SERVICIO_PRECIO_AGREGADO",
      entidad: "servicio",
      entidad_id: servicio.id,
      detalle: {
        codigo: servicio.codigo,
        monto: input.data.monto,
        vigente_desde: input.data.vigente_desde,
      },
      state_transition: {
        prior_state: servicio.precios[0] ? `$${Number(servicio.precios[0].monto)}` : "sin precio",
        new_state: `$${input.data.monto}`,
      },
    });

    revalidarCatalogo();
    return { ok: true, mensaje: `Nuevo precio de ${servicio.nombre} a partir del ${input.data.vigente_desde}.` };
  },
);
