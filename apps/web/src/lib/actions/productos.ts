"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit, registrarAuditTx } from "@/lib/audit";
import { accionAdmin } from "@/lib/auth/guard";
import { requireCapacidad } from "@/lib/auth/session";
import { UUID_RE } from "@/lib/constants/validation";
import { MAX_UNIDADES, resolverConteoStock, validarComponenteKit } from "@/lib/stock";
import {
  MENSAJE_CONFLICTO_STOCK,
  esConflictoStock,
  moverStockEnTx,
} from "@/lib/stock-tx";
import { ACCION_FALTANTE_OT_CONCILIADO } from "@/lib/ot-consumo-stock";
import { ESTADOS_CON_STOCK_EN_JUEGO } from "@/lib/pedidos/estado";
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
 * OJO — hoy la ÚNICA pantalla que llama a las acciones de depósito es
 * /admin/productos, y todo /admin está detrás de `requireAdmin` (ver
 * src/app/admin/layout.tsx): en la práctica sólo entra ADMIN. El guard por
 * capacidad no es la puerta de hoy, es la que permite abrir mañana una pantalla
 * de depósito bajo /tecnico sin tocar ni una línea de este archivo. Hasta que esa
 * pantalla exista, `puede_instalar` no habilita a nadie por sí solo.
 *
 * REGLA DE ORO DEL KARDEX: `MovimientoStock` no puede contradecir a
 * `Producto.stock`. Ver `moverStockFisico` — es el ÚNICO camino por el que el
 * stock físico se escribe desde la app.
 */

/**
 * `valores` es el ECO de lo que el usuario tipeó, y sólo viaja cuando la acción
 * falla. React 19 resetea todo `<form action={fn}>` en CADA submit —también
 * cuando la acción devuelve error— y los campos vuelven a su `defaultValue`.
 * Devolver los valores es el único modo de que ese reset los restaure en vez de
 * borrarlos: el reset corre DESPUÉS de que el commit escribió los `defaultValue`
 * nuevos. Sin esto, un SKU repetido vacía las diez casillas del alta.
 */
type EstadoAccion = {
  ok?: boolean;
  error?: string;
  mensaje?: string;
  valores?: Record<string, string>;
};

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

/**
 * Eco del formulario para devolverlo con el error (ver `EstadoAccion.valores`).
 * Los checkboxes viajan como "on" / ausente, igual que en el FormData: así el
 * cliente distingue "no vino nada" (primera pintada) de "vino destildado".
 */
function ecoFormulario(formData: FormData, campos: readonly string[]): Record<string, string> {
  const eco: Record<string, string> = {};
  for (const campo of campos) {
    const valor = formData.get(campo);
    if (typeof valor === "string") eco[campo] = valor;
  }
  return eco;
}

const CAMPOS_COMUNES_FORM = [
  "nombre",
  "descripcion",
  "categoria",
  "precio_venta",
  "costo_referencia",
  "stock_minimo",
  "imagen_url",
  "requiere_instalacion",
] as const;

const CAMPOS_ALTA_FORM = ["sku", "stock_inicial", ...CAMPOS_COMUNES_FORM] as const;
const CAMPOS_EDICION_FORM = [...CAMPOS_COMUNES_FORM, "activo"] as const;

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
    // Se arma ANTES de validar: cualquier salida por error tiene que poder
    // devolverle al usuario lo que ya había tipeado.
    const valores = ecoFormulario(formData, CAMPOS_ALTA_FORM);

    const input = crearSchema.safeParse({
      sku: texto(formData, "sku"),
      ...leerCamposComunes(formData),
      stock_inicial: texto(formData, "stock_inicial"),
    });
    if (!input.success) {
      return { error: input.error.issues[0]?.message ?? "Datos inválidos.", valores };
    }

    const imagen = validarImagen(input.data.imagen_url);
    if (!imagen.ok) return { error: imagen.error, valores };

    const yaExiste = await prisma.producto.findUnique({
      where: { sku: input.data.sku },
      select: { id: true },
    });
    if (yaExiste) return { error: `Ya existe un producto con el SKU ${input.data.sku}.`, valores };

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
    const valores = ecoFormulario(formData, CAMPOS_EDICION_FORM);

    const input = actualizarSchema.safeParse({
      id: texto(formData, "id"),
      ...leerCamposComunes(formData),
    });
    if (!input.success) {
      return { error: input.error.issues[0]?.message ?? "Datos inválidos.", valores };
    }

    const imagen = validarImagen(input.data.imagen_url);
    if (!imagen.ok) return { error: imagen.error, valores };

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
 * ÚNICO camino por el que el stock físico se escribe desde esta pantalla.
 *
 * La mecánica atómica (UPDATE condicional + kardex + audit, todo en la misma
 * transacción) vive en `moverStockEnTx` (src/lib/stock-tx.ts) porque la
 * acreditación de un pedido necesita exactamente lo mismo pero DENTRO de su
 * propia transacción — ver el comentario de cabecera de ese módulo para el
 * contrato completo. Acá sólo queda lo propio del depósito: abrir la
 * transacción, traducir el conflicto a un mensaje para el operario y refrescar
 * las pantallas.
 */
async function moverStockFisico(params: {
  actor: { id: string; nombre: string };
  productoId: string;
  delta: number;
  tipo: TipoMovimientoStock;
  motivo: string | null;
  accionAudit: string;
  /**
   * Stock contra el que el llamador calculó `delta`. Si al abrir la transacción
   * el producto no vale exactamente eso, la operación aborta: el delta ya no
   * significa lo que significaba cuando se calculó.
   */
  stockEsperado?: number;
}): Promise<EstadoAccion> {
  try {
    const resultado = await prisma.$transaction((tx) =>
      moverStockEnTx(tx, {
        actor: params.actor,
        productoId: params.productoId,
        modo: "FISICO",
        cantidad: params.delta,
        tipo: params.tipo,
        motivo: params.motivo,
        accionAudit: params.accionAudit,
        stockEsperado: params.stockEsperado,
      }),
    );

    if (!resultado.ok) return { error: resultado.error };
    revalidarTienda();
    return { ok: true, mensaje: resultado.mensaje };
  } catch (error) {
    if (esConflictoStock(error)) return { error: MENSAJE_CONFLICTO_STOCK };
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
  if (cantidad > MAX_UNIDADES) return { error: "La cantidad es demasiado alta." };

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
 * Dos formas de expresarlo, y NO son intercambiables:
 *
 *   - `nuevoStock` + `stockVisto` — el conteo del estante. `stockVisto` es el
 *     número que la pantalla le mostraba al operario cuando contó: es la base
 *     del delta Y la condición que el UPDATE va a exigir (`stockEsperado`). Que
 *     los dos salgan del MISMO valor es lo que hace que "conté 7" termine en 7 o
 *     en un error, nunca en un 4 silencioso porque alguien movió el stock entre
 *     medio (ver punto 5 de `moverStockFisico`). El servidor NO vuelve a leer
 *     para calcular el delta: eso reabriría la ventana que este parámetro cierra.
 *   - `delta` — la diferencia suelta ("se rompió una"). Es relativa por
 *     definición y se aplica sobre lo que haya, sin `stockEsperado`.
 *
 * El motivo es OBLIGATORIO: un ajuste sin explicación es un agujero en el
 * inventario que nadie puede auditar después.
 */
export async function ajustarStock(
  params: { productoId: string; motivo: string } & (
    | { nuevoStock: number; stockVisto: number; delta?: never }
    | { delta: number; nuevoStock?: never; stockVisto?: never }
  ),
): Promise<EstadoAccion> {
  const actor = await requireCapacidad("puede_instalar");

  const motivo = params.motivo?.trim() ?? "";
  if (motivo.length < 3) {
    return { error: "Contá por qué ajustás el stock (conteo, rotura, error de carga…)." };
  }

  if (!UUID_RE.test(params.productoId)) return { error: "Producto inválido." };

  let delta: number;
  let stockEsperado: number | undefined;

  if (params.delta !== undefined) {
    delta = Number(params.delta);
    if (!Number.isInteger(delta)) {
      return { error: "La diferencia tiene que ser un número entero de unidades." };
    }
  } else {
    const conteo = resolverConteoStock(Number(params.stockVisto), Number(params.nuevoStock));
    if (conteo.tipo === "INVALIDO") return { error: conteo.error };
    if (conteo.tipo === "SIN_CAMBIO") {
      return { ok: true, mensaje: "El stock contado es el que ya estaba cargado: no se registró ningún movimiento." };
    }
    delta = conteo.delta;
    stockEsperado = Number(params.stockVisto);
  }

  if (Math.abs(delta) > MAX_UNIDADES) return { error: "La cantidad es demasiado alta." };

  return moverStockFisico({
    actor,
    productoId: params.productoId,
    delta,
    tipo: "AJUSTE",
    motivo: motivo.slice(0, 500),
    accionAudit: "STOCK_AJUSTE",
    stockEsperado,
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

// ── Componentes de un kit ───────────────────────────────────────────────────

/**
 * Receta de un kit: qué productos lo componen y en qué cantidad.
 *
 * Un producto con componentes es VIRTUAL — no tiene existencias propias y su
 * disponibilidad sale de las partes (ver src/lib/stock.ts). Estas tres acciones
 * son el único modo de escribir esa receta desde la app, y las tres validan con
 * la MISMA función pura (`validarComponenteKit`) para que no se separen.
 */

/**
 * ¿Hay pedidos en juego que dependan de la receta de este kit?
 *
 * Lo que un pedido reservó (o sacó del depósito) son los COMPONENTES, calculados
 * con la receta del momento. Liberarlos o devolverlos vuelve a expandir con la
 * receta VIGENTE: si cambió en el medio, se devolverían cantidades distintas de
 * las que se apartaron y el contador de reservado quedaría desbalanceado para
 * siempre.
 *
 * Por eso la receta se CONGELA mientras haya pedidos que todavía puedan mover
 * stock. No es una limitación molesta: son horas (la reserva dura una hora) o
 * hasta que se entregue lo que ya se cobró.
 *
 * OJO — el `count` sin el lock de `tomarLaPostaDelKit` es un check-then-act:
 * bajo READ COMMITTED un `crearPedido` que ya reservó pero todavía no insertó
 * su fila de `Pedido` es INVISIBLE acá, y el pedido terminaría apartando 2
 * sensores con una receta que dice 3. Los dos caminos toman el mismo lock sobre
 * la fila del kit, así que uno espera al otro y ninguno decide sobre una foto
 * vieja.
 */
async function pedidosQueCongelanLaReceta(tx: TxProductos, kitId: string): Promise<number> {
  return tx.pedido.count({
    where: {
      estado: { in: [...ESTADOS_CON_STOCK_EN_JUEGO] },
      items: { some: { producto_id: kitId } },
    },
  });
}

/**
 * Toma el lock de la fila del kit hasta el fin de la transacción.
 *
 * Es el MISMO lock que `crearPedido` toma sobre los productos del carrito antes
 * de expandir la receta (ver src/lib/actions/pedidos.ts): quien llega segundo
 * espera, y lo que lee después es lo que quedó. Sin él, el congelamiento de la
 * receta se puede colar entre la reserva y el INSERT del pedido.
 *
 * `FOR UPDATE` sobre una fila que no se modifica es deliberado: lo que se
 * protege no es la fila, es la DECISIÓN que se toma mirándola.
 */
async function tomarLaPostaDelKit(tx: TxProductos, kitId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM productos WHERE id = ${kitId} FOR UPDATE`;
}

const MENSAJE_RECETA_CONGELADA =
  "Hay pedidos en curso que incluyen este kit y ya tienen mercadería apartada o entregada según la receta actual. Cambiarla ahora dejaría el stock reservado descuadrado. Esperá a que se entreguen o cancelalos primero.";

/** Cliente de transacción, para los helpers que corren dentro de una. */
type TxProductos = Parameters<typeof registrarAuditTx>[0];

/** Componentes del kit, para el diálogo de composición. */
export async function getComponentesKit(kitId: string): Promise<{
  error?: string;
  componentes?: {
    id: string;
    componenteId: string;
    sku: string;
    nombre: string;
    cantidad: number;
    /** Unidades libres del componente: es lo que limita cuántos kits se arman. */
    disponibleComponente: number;
    /** Kits que se pueden armar mirando SÓLO este componente. */
    alcanzaPara: number;
  }[];
  /** Productos físicos que se pueden sumar como componentes. */
  candidatos?: { id: string; sku: string; nombre: string }[];
}> {
  await requireCapacidad("puede_instalar");
  if (!UUID_RE.test(kitId)) return { error: "Producto inválido." };

  const [componentes, candidatos] = await Promise.all([
    prisma.productoComponente.findMany({
      where: { kit_id: kitId },
      orderBy: { componente: { nombre: "asc" } },
      select: {
        id: true,
        cantidad: true,
        componente: {
          select: { id: true, sku: true, nombre: true, stock: true, stock_reservado: true },
        },
      },
    }),
    // Candidatos: productos FÍSICOS distintos del kit. Se excluye a los que ya
    // tienen receta propia (no se anidan kits) — el resto de las reglas las
    // valida la acción, porque dependen del estado en el momento de guardar.
    prisma.producto.findMany({
      where: { id: { not: kitId }, componentes: { none: {} } },
      orderBy: [{ activo: "desc" }, { nombre: "asc" }],
      select: { id: true, sku: true, nombre: true },
    }),
  ]);

  return {
    componentes: componentes.map((c) => {
      const disponibleComponente = Math.max(
        0,
        c.componente.stock - c.componente.stock_reservado,
      );
      return {
        id: c.id,
        componenteId: c.componente.id,
        sku: c.componente.sku,
        nombre: c.componente.nombre,
        cantidad: c.cantidad,
        disponibleComponente,
        alcanzaPara: c.cantidad > 0 ? Math.floor(disponibleComponente / c.cantidad) : 0,
      };
    }),
    candidatos,
  };
}

/**
 * Agrega un componente al kit, o le cambia la cantidad si ya estaba.
 *
 * Es un upsert y no un alta a secas porque `@@unique([kit_id, componente_id])`
 * hace que "agregar dos sensores" y "eran dos, ahora son tres" sean la misma
 * operación desde la pantalla: quien la usa piensa en la receta final, no en si
 * la fila existía.
 */
export const guardarComponenteKit = accionAdmin(
  async (
    ctx,
    params: { kitId: string; componenteId: string; cantidad: number },
  ): Promise<EstadoAccion> => {
    if (!UUID_RE.test(params.kitId) || !UUID_RE.test(params.componenteId)) {
      return { error: "Producto inválido." };
    }

    const cantidad = Number(params.cantidad);

    try {
      const resultado = await prisma.$transaction(async (tx) => {
        // Primero el lock, después las lecturas: al revés, un pedido en vuelo
        // podría reservar con la receta vieja entre medio.
        await tomarLaPostaDelKit(tx, params.kitId);

        const [kit, componente] = await Promise.all([
          tx.producto.findUnique({
            where: { id: params.kitId },
            select: {
              id: true,
              nombre: true,
              stock: true,
              stock_reservado: true,
              _count: { select: { integra_kits: true } },
              // El vínculo con un insumo de OT es EXCLUYENTE con ser kit: sin
              // leerlo acá, la regla se esquivaba vinculando primero y cargando
              // la receta después (ver `validarComponenteKit`, regla 5).
              material: { select: { nombre: true } },
            },
          }),
          tx.producto.findUnique({
            where: { id: params.componenteId },
            select: {
              id: true,
              sku: true,
              nombre: true,
              _count: { select: { componentes: true } },
            },
          }),
        ]);

        if (!kit) return { error: "El producto ya no existe." };
        if (!componente) return { error: "El componente ya no existe." };

        if ((await pedidosQueCongelanLaReceta(tx, kit.id)) > 0) {
          return { error: MENSAJE_RECETA_CONGELADA };
        }

        const validacion = validarComponenteKit({
          kit: {
            id: kit.id,
            stock: kit.stock,
            stock_reservado: kit.stock_reservado,
            integraKits: kit._count.integra_kits,
            materialVinculado: kit.material?.nombre ?? null,
          },
          componente: { id: componente.id, tieneComponentes: componente._count.componentes > 0 },
          cantidad,
        });
        if (!validacion.ok) return { error: validacion.error };

        const anterior = await tx.productoComponente.findUnique({
          where: { kit_id_componente_id: { kit_id: kit.id, componente_id: componente.id } },
          select: { cantidad: true },
        });

        await tx.productoComponente.upsert({
          where: { kit_id_componente_id: { kit_id: kit.id, componente_id: componente.id } },
          create: { kit_id: kit.id, componente_id: componente.id, cantidad },
          update: { cantidad },
        });

        await registrarAuditTx(tx, {
          admin_id: ctx.id,
          admin_nombre: ctx.nombre,
          accion: anterior ? "KIT_COMPONENTE_ACTUALIZADO" : "KIT_COMPONENTE_AGREGADO",
          entidad: "producto",
          entidad_id: kit.id,
          detalle: {
            kit: kit.nombre,
            componente_id: componente.id,
            componente_sku: componente.sku,
            componente_nombre: componente.nombre,
            cantidad,
            cantidad_anterior: anterior?.cantidad ?? null,
          },
          state_transition: {
            prior_state: anterior ? `${anterior.cantidad} × ${componente.sku}` : "sin el componente",
            new_state: `${cantidad} × ${componente.sku}`,
          },
        });

        return {
          ok: true as const,
          mensaje: anterior
            ? `${kit.nombre} lleva ahora ${cantidad} × ${componente.nombre}.`
            : `Se agregó ${cantidad} × ${componente.nombre} a ${kit.nombre}.`,
        };
      });

      if ("error" in resultado) return resultado;
      revalidarTienda();
      return resultado;
    } catch (error) {
      console.error("[tienda] error al guardar el componente del kit:", error);
      return { error: "No se pudo guardar el componente. Intentá de nuevo." };
    }
  },
);

/**
 * Saca un componente de la receta.
 *
 * Sacar el ÚLTIMO devuelve el producto a la condición de físico: deja de ser
 * virtual y vuelve a poder tener stock propio (con 0 unidades, porque nunca las
 * tuvo mientras fue kit). Se avisa en el mensaje, porque desde la pantalla
 * parece sólo "una fila menos" y en realidad cambia lo que el producto ES.
 */
export const quitarComponenteKit = accionAdmin(
  async (ctx, componenteKitId: string): Promise<EstadoAccion> => {
    if (!UUID_RE.test(componenteKitId)) return { error: "Componente inválido." };

    const resultado = await prisma.$transaction(async (tx) => {
      const fila = await tx.productoComponente.findUnique({
        where: { id: componenteKitId },
        select: {
          id: true,
          cantidad: true,
          kit: { select: { id: true, nombre: true } },
          componente: { select: { id: true, sku: true, nombre: true } },
        },
      });
      if (!fila) return { error: "Ese componente ya no está en la receta." };

      // Mismo lock que en el alta: el congelamiento no puede decidirse sobre
      // una foto que un pedido en vuelo ya invalidó.
      await tomarLaPostaDelKit(tx, fila.kit.id);

      if ((await pedidosQueCongelanLaReceta(tx, fila.kit.id)) > 0) {
        return { error: MENSAJE_RECETA_CONGELADA };
      }

      await tx.productoComponente.delete({ where: { id: fila.id } });

      const quedan = await tx.productoComponente.count({ where: { kit_id: fila.kit.id } });

      await registrarAuditTx(tx, {
        admin_id: ctx.id,
        admin_nombre: ctx.nombre,
        accion: "KIT_COMPONENTE_QUITADO",
        entidad: "producto",
        entidad_id: fila.kit.id,
        detalle: {
          kit: fila.kit.nombre,
          componente_id: fila.componente.id,
          componente_sku: fila.componente.sku,
          componente_nombre: fila.componente.nombre,
          cantidad: fila.cantidad,
          componentes_restantes: quedan,
        },
        state_transition: {
          prior_state: `${fila.cantidad} × ${fila.componente.sku}`,
          new_state: quedan === 0 ? "sin receta (producto físico)" : "sin el componente",
        },
      });

      return {
        ok: true as const,
        mensaje:
          quedan === 0
            ? `Se quitó ${fila.componente.nombre}. ${fila.kit.nombre} se quedó sin receta: vuelve a ser un producto con stock propio, hoy en cero.`
            : `Se quitó ${fila.componente.nombre} de ${fila.kit.nombre}.`,
      };
    });

    if ("error" in resultado) return resultado;
    revalidarTienda();
    return resultado;
  },
);

// ── Faltantes de depósito detectados al cerrar una OT ───────────────────────

/**
 * Cierra un faltante de inventario (ver src/lib/ot-faltantes-stock.ts).
 *
 * No toca el stock a propósito: conciliar es decir "ya lo miré". Si además hay
 * que corregir el número del depósito, eso se hace con un AJUSTE, que deja su
 * propio movimiento en el kardex con su motivo. Mezclar las dos cosas escondería
 * una corrección de inventario dentro de un "listo, revisado".
 */
export async function marcarFaltanteOTConciliado(
  productoId: string,
  nota: string,
): Promise<EstadoAccion> {
  const actor = await requireCapacidad("puede_instalar");

  if (!UUID_RE.test(productoId)) return { error: "Producto inválido." };

  const notaLimpia = (nota ?? "").trim();
  if (notaLimpia.length < 3) return { error: "Contanos qué pasó con esas unidades." };
  if (notaLimpia.length > 500) return { error: "La nota no puede superar los 500 caracteres." };

  const producto = await prisma.producto.findUnique({
    where: { id: productoId },
    select: { id: true, sku: true, nombre: true, stock: true },
  });
  if (!producto) return { error: "El producto ya no existe." };

  await registrarAudit({
    admin_id: actor.id,
    admin_nombre: actor.nombre,
    accion: ACCION_FALTANTE_OT_CONCILIADO,
    entidad: "producto",
    entidad_id: producto.id,
    justification: notaLimpia,
    state_transition: { prior_state: `stock ${producto.stock}`, new_state: `stock ${producto.stock}` },
    detalle: { sku: producto.sku, nombre: producto.nombre },
  });

  revalidarTienda();
  return { ok: true, mensaje: `El faltante de ${producto.nombre} queda como conciliado.` };
}
