"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit, registrarAuditTx } from "@/lib/audit";
import { accionAdmin } from "@/lib/auth/guard";
import { requireCapacidad } from "@/lib/auth/session";
import { UUID_RE } from "@/lib/constants/validation";
import { validarAjusteStock } from "@/lib/stock";
import type { TipoMovimientoStock } from "@/generated/prisma/client";

/**
 * Administración del catálogo de la tienda y del DEPÓSITO.
 *
 * Dos permisos distintos porque son dos decisiones distintas:
 *   - alta/edición de producto → `accionAdmin`: el precio de venta es una
 *     decisión comercial, no operativa;
 *   - ingreso y ajuste de stock → `requireCapacidad("puede_instalar")`: el
 *     técnico es quien abre las cajas, cuenta y sabe qué hay en el depósito.
 *     ADMIN nunca pierde acceso (`requireCapacidad` siempre deja pasar a ADMIN).
 *
 * REGLA DE ORO DEL KARDEX: `MovimientoStock` no puede contradecir a
 * `Producto.stock`. Ver `moverStockFisico` — es el ÚNICO camino por el que el
 * stock físico se escribe desde la app.
 */

type EstadoAccion = { ok?: boolean; error?: string; mensaje?: string };

const RUTAS_A_REVALIDAR = ["/admin/productos", "/portal/tienda"];

function revalidarTienda() {
  for (const ruta of RUTAS_A_REVALIDAR) revalidatePath(ruta);
}

// ── Validación ──────────────────────────────────────────────────────────────

/**
 * SKU: mayúsculas, números y guiones. Viaja a remitos, etiquetas y (algún día)
 * a un lector de código de barras; los espacios y los acentos sólo traen
 * problemas de tipeo y de comparación.
 */
const SKU_RE = /^[A-Z0-9][A-Z0-9-]{2,29}$/;

const CATEGORIAS = ["SENSOR", "CAMARA", "KIT", "ACCESORIO", "DOMOTICA", "GPS", "OTRO"] as const;

/** Valor de un campo de formulario, ya recortado. "" si no vino. */
function texto(formData: FormData, campo: string): string {
  const valor = formData.get(campo);
  return typeof valor === "string" ? valor.trim() : "";
}

/** Checkbox de formulario: presente = "on". */
function flag(formData: FormData, campo: string): boolean {
  return formData.get(campo) !== null;
}

/** Texto OPCIONAL: "" se guarda como null, no como cadena vacía. */
const textoOpcional = (max: number, etiqueta: string) =>
  z
    .string()
    .max(max, `${etiqueta} no puede superar los ${max} caracteres.`)
    .transform((v) => (v === "" ? null : v));

/**
 * Número OBLIGATORIO. El `.min(1)` sobre el string es el punto: sin él,
 * `z.coerce.number("")` da 0 y un precio que el navegador dejó pasar vacío se
 * guardaría como producto GRATIS sin que nadie se entere.
 */
const numeroRequerido = (falta: string, max: number) =>
  z
    .string()
    .min(1, falta)
    .refine((v) => Number.isFinite(Number(v)), "Tiene que ser un número.")
    .transform((v) => Number(v))
    .refine((n) => n >= 0, "El valor no puede ser negativo.")
    .refine((n) => n <= max, "El valor es demasiado alto.");

/** Entero OPCIONAL con default: "" vale el default (no rompe ni queda en NaN). */
const enteroConDefault = (porDefecto: number, max: number, etiqueta: string) =>
  z
    .string()
    .transform((v) => (v === "" ? porDefecto : Number(v)))
    .refine(
      (n) => Number.isInteger(n),
      `${etiqueta} tiene que ser un número entero de unidades.`,
    )
    .refine((n) => n >= 0, `${etiqueta} no puede ser negativo.`)
    .refine((n) => n <= max, `${etiqueta} es demasiado alto.`);

/** Decimal OPCIONAL: "" es null (el dato no está cargado), no 0 (vale cero). */
const decimalOpcional = (max: number, etiqueta: string) =>
  z
    .string()
    .refine((v) => v === "" || Number.isFinite(Number(v)), `${etiqueta} tiene que ser un número.`)
    .transform((v) => (v === "" ? null : Number(v)))
    .refine(
      (n) => n === null || (n >= 0 && n <= max),
      `${etiqueta} tiene que estar entre 0 y ${max}.`,
    );

/** URL de imagen: se guarda tal cual, pero tiene que ser http(s) o una ruta del sitio. */
function validarImagen(url: string | null): { ok: true; valor: string | null } | { ok: false; error: string } {
  if (!url) return { ok: true, valor: null };
  if (url.startsWith("/")) return { ok: true, valor: url };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: "La foto tiene que ser una URL http(s) o una ruta del sitio." };
    }
    return { ok: true, valor: url };
  } catch {
    return { ok: false, error: "La foto tiene que ser una URL http(s) o una ruta del sitio." };
  }
}

const camposComunes = {
  nombre: z.string().min(3, "El nombre es obligatorio.").max(120, "El nombre es demasiado largo."),
  descripcion: textoOpcional(1000, "La descripción"),
  categoria: z.enum(CATEGORIAS, { message: "Elegí una categoría." }),
  precio_venta: numeroRequerido("Cargá el precio de venta.", 99_999_999),
  costo_referencia: decimalOpcional(99_999_999, "El costo de referencia"),
  stock_minimo: enteroConDefault(0, 99_999, "El stock mínimo"),
  imagen_url: textoOpcional(500, "La URL de la foto"),
};

/** Lee del FormData los campos comunes al alta y a la edición. */
function leerCamposComunes(formData: FormData) {
  return {
    nombre: texto(formData, "nombre"),
    descripcion: texto(formData, "descripcion"),
    categoria: texto(formData, "categoria"),
    precio_venta: texto(formData, "precio_venta"),
    costo_referencia: texto(formData, "costo_referencia"),
    stock_minimo: texto(formData, "stock_minimo"),
    imagen_url: texto(formData, "imagen_url"),
  };
}

// ── Alta de producto ────────────────────────────────────────────────────────

const crearSchema = z.object({
  sku: z
    .string()
    .toUpperCase()
    .regex(SKU_RE, "El SKU va en MAYÚSCULAS, sin espacios (ej. SENS-PIR-01)."),
  ...camposComunes,
  // Sólo en el alta: después el stock se mueve por el depósito, nunca editando
  // el producto — si no, un cambio de ficha reescribiría el stock sin kardex.
  stock_inicial: enteroConDefault(0, 999_999, "El stock inicial"),
});

export const crearProducto = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = crearSchema.safeParse({
      sku: texto(formData, "sku"),
      ...leerCamposComunes(formData),
      stock_inicial: texto(formData, "stock_inicial"),
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const imagen = validarImagen(input.data.imagen_url);
    if (!imagen.ok) return { error: imagen.error };

    const yaExiste = await prisma.producto.findUnique({
      where: { sku: input.data.sku },
      select: { id: true },
    });
    if (yaExiste) return { error: `Ya existe un producto con el SKU ${input.data.sku}.` };

    const stockInicial = input.data.stock_inicial;

    // El stock inicial entra como INGRESO del kardex dentro de la misma
    // transacción que el alta: un producto que nace con 12 unidades tiene que
    // tener las 12 explicadas en su histórico desde el primer día.
    const producto = await prisma.$transaction(async (tx) => {
      const creado = await tx.producto.create({
        data: {
          sku: input.data.sku,
          nombre: input.data.nombre,
          descripcion: input.data.descripcion,
          categoria: input.data.categoria,
          precio_venta: input.data.precio_venta,
          costo_referencia: input.data.costo_referencia,
          stock: stockInicial,
          stock_reservado: 0,
          stock_minimo: input.data.stock_minimo,
          requiere_instalacion: flag(formData, "requiere_instalacion"),
          imagen_url: imagen.valor,
          activo: true,
        },
        select: { id: true, sku: true, nombre: true },
      });

      if (stockInicial > 0) {
        await tx.movimientoStock.create({
          data: {
            producto_id: creado.id,
            tipo: "INGRESO",
            cantidad: stockInicial,
            stock_antes: 0,
            stock_despues: stockInicial,
            motivo: "Carga inicial al dar de alta el producto",
            registrado_por: ctx.id,
          },
        });
      }

      await registrarAuditTx(tx, {
        admin_id: ctx.id,
        admin_nombre: ctx.nombre,
        accion: "PRODUCTO_CREADO",
        entidad: "producto",
        entidad_id: creado.id,
        detalle: {
          sku: creado.sku,
          nombre: creado.nombre,
          categoria: input.data.categoria,
          precio_venta: input.data.precio_venta,
          stock_inicial: stockInicial,
        },
        state_transition: { prior_state: null, new_state: "ACTIVO" },
      });

      return creado;
    });

    revalidarTienda();
    return {
      ok: true,
      mensaje:
        stockInicial > 0
          ? `Se creó ${producto.nombre} con ${stockInicial} unidad(es) en el depósito.`
          : `Se creó ${producto.nombre}. Registrale un ingreso de stock para poder venderlo.`,
    };
  },
);

// ── Edición de producto ─────────────────────────────────────────────────────

const actualizarSchema = z.object({
  id: z.string().regex(UUID_RE, "Producto inválido."),
  ...camposComunes,
});

/**
 * Edita la FICHA del producto. El SKU no está: es la clave con la que se
 * etiqueta la caja en el depósito y con la que quedan escritos los renglones de
 * pedidos ya hechos — renombrarlo dejaría el histórico apuntando a un código
 * que en el estante no existe. El STOCK tampoco: se mueve sólo por el depósito,
 * con su movimiento de kardex.
 */
export const actualizarProducto = accionAdmin(
  async (ctx, _prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> => {
    const input = actualizarSchema.safeParse({
      id: texto(formData, "id"),
      ...leerCamposComunes(formData),
    });
    if (!input.success) return { error: input.error.issues[0]?.message ?? "Datos inválidos." };

    const imagen = validarImagen(input.data.imagen_url);
    if (!imagen.ok) return { error: imagen.error };

    const anterior = await prisma.producto.findUnique({ where: { id: input.data.id } });
    if (!anterior) return { error: "El producto ya no existe." };

    const activo = flag(formData, "activo");

    await prisma.producto.update({
      where: { id: input.data.id },
      data: {
        nombre: input.data.nombre,
        descripcion: input.data.descripcion,
        categoria: input.data.categoria,
        precio_venta: input.data.precio_venta,
        costo_referencia: input.data.costo_referencia,
        stock_minimo: input.data.stock_minimo,
        requiere_instalacion: flag(formData, "requiere_instalacion"),
        imagen_url: imagen.valor,
        activo,
      },
    });

    await registrarAudit({
      admin_id: ctx.id,
      admin_nombre: ctx.nombre,
      accion: "PRODUCTO_ACTUALIZADO",
      entidad: "producto",
      entidad_id: anterior.id,
      detalle: {
        sku: anterior.sku,
        nombre: { antes: anterior.nombre, ahora: input.data.nombre },
        precio_venta: { antes: Number(anterior.precio_venta), ahora: input.data.precio_venta },
        categoria: { antes: anterior.categoria, ahora: input.data.categoria },
        stock_minimo: { antes: anterior.stock_minimo, ahora: input.data.stock_minimo },
        requiere_instalacion: flag(formData, "requiere_instalacion"),
      },
      state_transition: {
        prior_state: anterior.activo ? "ACTIVO" : "DISCONTINUADO",
        new_state: activo ? "ACTIVO" : "DISCONTINUADO",
      },
    });

    revalidarTienda();
    return { ok: true, mensaje: `Se guardó ${input.data.nombre}.` };
  },
);

// ── Movimiento de stock físico (núcleo compartido) ──────────────────────────

/**
 * ÚNICO camino por el que el stock físico se escribe desde la app.
 *
 * Cómo se garantiza que el kardex NUNCA contradiga al stock:
 *
 *  1. Todo pasa dentro de una `$transaction`: el UPDATE del producto, el INSERT
 *     del movimiento y el audit son atómicos. O quedan los tres, o ninguno.
 *  2. El UPDATE es CONDICIONAL sobre los valores leídos
 *     (`updateMany where { id, stock, stock_reservado }`). Bajo Read Committed
 *     dos operarios pueden leer `stock = 10` a la vez y escribir `10 - 3 = 7`
 *     los dos: se pierde una salida y el movimiento dice `stock_antes 10` para
 *     una fila que ya valía 7. Con la condición, el segundo UPDATE matchea 0
 *     filas y la transacción entera se aborta en vez de escribir un movimiento
 *     mentiroso.
 *  3. `stock_antes` / `stock_despues` se derivan del MISMO valor que la
 *     condición exigió: si el UPDATE tocó una fila, ese valor era el real.
 *  4. `stock_reservado` también entra en la condición. Es más estricto de lo
 *     necesario (una reserva concurrente hace fallar un ingreso que igual sería
 *     válido), pero deja la validación de `validarAjusteStock` — que mira lo
 *     reservado — decidiendo sobre datos que no cambiaron bajo sus pies. El
 *     costo es un "reintentá" ocasional en una operación que hace una persona
 *     por vez; el beneficio es no poder prometer mercadería que no existe.
 *  5. Los CHECK de la tabla (`stock >= 0`, `stock_reservado <= stock`) son la
 *     última red: cubren lo que entre por SQL a mano o por un script.
 */
const CONFLICTO = "STOCK_CONFLICTO" as const;

async function moverStockFisico(params: {
  actor: { id: string; nombre: string };
  productoId: string;
  delta: number;
  tipo: TipoMovimientoStock;
  motivo: string | null;
  accionAudit: string;
}): Promise<EstadoAccion> {
  const { actor, productoId, delta, tipo, motivo, accionAudit } = params;

  if (!UUID_RE.test(productoId)) return { error: "Producto inválido." };

  try {
    const resultado = await prisma.$transaction(async (tx) => {
      const producto = await tx.producto.findUnique({
        where: { id: productoId },
        select: { id: true, sku: true, nombre: true, stock: true, stock_reservado: true },
      });
      if (!producto) return { error: "El producto ya no existe." } satisfies EstadoAccion;

      const validacion = validarAjusteStock(producto, delta);
      if (!validacion.ok) return { error: validacion.error } satisfies EstadoAccion;

      const stockAntes = producto.stock;
      const stockDespues = stockAntes + delta;

      const claim = await tx.producto.updateMany({
        where: {
          id: producto.id,
          stock: stockAntes,
          stock_reservado: producto.stock_reservado,
        },
        data: { stock: stockDespues },
      });
      // Alguien movió el stock (o reservó) entre la lectura y la escritura.
      // Abortar es la única salida honesta: reescribir con los números viejos
      // dejaría el kardex diciendo una cosa y el producto otra.
      if (claim.count === 0) throw new Error(CONFLICTO);

      await tx.movimientoStock.create({
        data: {
          producto_id: producto.id,
          tipo,
          cantidad: delta,
          stock_antes: stockAntes,
          stock_despues: stockDespues,
          motivo,
          registrado_por: actor.id,
        },
      });

      await registrarAuditTx(tx, {
        admin_id: actor.id,
        admin_nombre: actor.nombre,
        accion: accionAudit,
        entidad: "producto",
        entidad_id: producto.id,
        detalle: {
          sku: producto.sku,
          nombre: producto.nombre,
          tipo,
          cantidad: delta,
          motivo,
          reservado: producto.stock_reservado,
        },
        state_transition: {
          prior_state: `stock ${stockAntes}`,
          new_state: `stock ${stockDespues}`,
        },
      });

      return {
        ok: true,
        mensaje:
          delta > 0
            ? `Entraron ${delta} unidad(es) de ${producto.nombre}. Quedan ${stockDespues} en el depósito.`
            : `Salieron ${Math.abs(delta)} unidad(es) de ${producto.nombre}. Quedan ${stockDespues} en el depósito.`,
      } satisfies EstadoAccion;
    });

    if (resultado.ok) revalidarTienda();
    return resultado;
  } catch (error) {
    if (error instanceof Error && error.message === CONFLICTO) {
      return {
        error: "Otra persona movió el stock de este producto hace un instante. Volvé a mirar el número y reintentá.",
      };
    }
    throw error;
  }
}

// ── Ingreso de stock ────────────────────────────────────────────────────────

/**
 * Entrada de mercadería al depósito (compra a proveedor, devolución de un
 * técnico). Siempre suma: para restar está `ajustarStock`.
 */
export async function registrarIngresoStock(params: {
  productoId: string;
  cantidad: number;
  motivo?: string | null;
}): Promise<EstadoAccion> {
  const actor = await requireCapacidad("puede_instalar");

  const cantidad = Number(params.cantidad);
  if (!Number.isInteger(cantidad) || cantidad <= 0) {
    return { error: "La cantidad que ingresa tiene que ser un número entero mayor a cero." };
  }
  if (cantidad > 999_999) return { error: "La cantidad es demasiado alta." };

  const motivo = params.motivo?.trim().slice(0, 500) || null;

  return moverStockFisico({
    actor,
    productoId: params.productoId,
    delta: cantidad,
    tipo: "INGRESO",
    motivo,
    accionAudit: "STOCK_INGRESO",
  });
}

// ── Ajuste de stock ─────────────────────────────────────────────────────────

/**
 * Corrección del stock físico: conteo, rotura, unidad prestada, error de carga.
 *
 * Acepta el número FINAL (`nuevoStock`, lo natural después de contar el
 * estante) o la diferencia (`delta`, lo natural cuando se rompió una unidad).
 * El motivo es OBLIGATORIO: un ajuste sin explicación es un agujero en el
 * inventario que nadie puede auditar después.
 */
export async function ajustarStock(
  params: { productoId: string; motivo: string } & (
    | { nuevoStock: number; delta?: never }
    | { delta: number; nuevoStock?: never }
  ),
): Promise<EstadoAccion> {
  const actor = await requireCapacidad("puede_instalar");

  const motivo = params.motivo?.trim() ?? "";
  if (motivo.length < 3) {
    return { error: "Contá por qué ajustás el stock (conteo, rotura, error de carga…)." };
  }

  if (!UUID_RE.test(params.productoId)) return { error: "Producto inválido." };

  let delta: number;

  if (params.delta !== undefined) {
    delta = Number(params.delta);
    if (!Number.isInteger(delta)) {
      return { error: "La diferencia tiene que ser un número entero de unidades." };
    }
  } else {
    const nuevoStock = Number(params.nuevoStock);
    if (!Number.isInteger(nuevoStock) || nuevoStock < 0) {
      return { error: "El stock contado tiene que ser un número entero de cero para arriba." };
    }
    if (nuevoStock > 999_999) return { error: "La cantidad es demasiado alta." };

    // El delta se calcula contra el stock ACTUAL, y `moverStockFisico` vuelve a
    // leer y a exigir ese mismo valor en el UPDATE: si el stock cambió en el
    // medio, la operación aborta en vez de aplicar un delta calculado sobre un
    // número viejo (que dejaría el stock final distinto del contado).
    const actual = await prisma.producto.findUnique({
      where: { id: params.productoId },
      select: { stock: true },
    });
    if (!actual) return { error: "El producto ya no existe." };

    delta = nuevoStock - actual.stock;
    if (delta === 0) {
      return { ok: true, mensaje: "El stock contado es el que ya estaba cargado: no se registró ningún movimiento." };
    }
  }

  if (Math.abs(delta) > 999_999) return { error: "La cantidad es demasiado alta." };

  return moverStockFisico({
    actor,
    productoId: params.productoId,
    delta,
    tipo: "AJUSTE",
    motivo: motivo.slice(0, 500),
    accionAudit: "STOCK_AJUSTE",
  });
}

// ── Kardex de un producto ───────────────────────────────────────────────────

/**
 * Últimos movimientos del producto, para el diálogo de kardex.
 *
 * Se lee BAJO DEMANDA en vez de venir con el listado: el kardex sólo se mira
 * cuando algo no cuadra, y traerlo para los N productos de la página sería
 * pagar en cada carga por algo que casi nunca se abre.
 *
 * Devuelve formas planas (`Date` → ISO) porque el consumidor es un componente
 * cliente. El tipo vive en `src/app/admin/productos/tipos.ts`: un archivo
 * "use server" no puede exportar tipos (rompe el build de Turbopack).
 */
export async function getKardexProducto(
  productoId: string,
  limite = 20,
): Promise<{
  error?: string;
  movimientos?: {
    id: string;
    tipo: string;
    cantidad: number;
    stockAntes: number;
    stockDespues: number;
    motivo: string | null;
    registradoPor: string;
    creadoEl: string;
  }[];
}> {
  await requireCapacidad("puede_instalar");

  if (!UUID_RE.test(productoId)) return { error: "Producto inválido." };

  const take = Math.min(Math.max(Math.trunc(limite) || 20, 1), 100);

  const movimientos = await prisma.movimientoStock.findMany({
    where: { producto_id: productoId },
    orderBy: { created_at: "desc" },
    take,
    select: {
      id: true,
      tipo: true,
      cantidad: true,
      stock_antes: true,
      stock_despues: true,
      motivo: true,
      registrado_por: true,
      created_at: true,
    },
  });

  // El id del actor se guarda crudo en el movimiento (es lo que sobrevive a un
  // cambio de nombre). Para mostrarlo se resuelven los perfiles en UNA query.
  const ids = [...new Set(movimientos.map((m) => m.registrado_por).filter((id) => UUID_RE.test(id)))];
  const perfiles = ids.length
    ? await prisma.perfil.findMany({ where: { id: { in: ids } }, select: { id: true, nombre: true } })
    : [];
  const nombrePorId = new Map(perfiles.map((p) => [p.id, p.nombre]));

  return {
    movimientos: movimientos.map((m) => ({
      id: m.id,
      tipo: m.tipo,
      cantidad: m.cantidad,
      stockAntes: m.stock_antes,
      stockDespues: m.stock_despues,
      motivo: m.motivo,
      registradoPor: nombrePorId.get(m.registrado_por) ?? m.registrado_por,
      creadoEl: m.created_at.toISOString(),
    })),
  };
}
