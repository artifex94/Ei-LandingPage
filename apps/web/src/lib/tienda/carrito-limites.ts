import { expandirParaStock, type RecetaKit, type RenglonStock } from "@/lib/stock";

/**
 * Cuánto se puede agregar al carrito cuando el kit y sus partes comparten
 * estante — lógica PURA.
 *
 * El problema que resuelve: un kit virtual no tiene existencias propias, se
 * arma con las mismas unidades que se venden sueltas. Con el sensor PIR en 10
 * libres y el kit "Casa segura" llevando 2, la vitrina muestra "5 disponibles"
 * para el kit y "10 disponibles" para el sensor — y las dos cosas son ciertas
 * POR SEPARADO. Topeando cada renglón contra su propio `disponible`, el cliente
 * podía cargar 5 kits Y 10 sensores sin que ninguna pantalla dijera nada, y
 * recién al confirmar el checkout expandía a 5×2+10 = 20 sensores y devolvía
 * "nos quedamos sin stock" sobre un producto cuya ficha nunca mostró menos de
 * 10. Bajaba el sensor, reintentaba, y ahora fallaba el kit.
 *
 * La cuenta es la MISMA que hace la reserva (`expandirParaStock`): se traduce
 * el carrito entero a unidades del depósito y se pregunta cuánto queda libre
 * para cada renglón DESPUÉS de lo que se llevan los demás. Que las dos usen la
 * misma expansión es el punto: si el carrito dice que entra, el checkout no lo
 * puede contradecir.
 *
 * No reemplaza la validación del servidor —la reserva se resuelve contra la
 * base, con un UPDATE condicional— pero evita que el cliente arme un carrito
 * que ya se sabe imposible.
 */

/** Una parte de un kit, con lo que hay libre de ella. */
export interface ParteEnCarrito {
  productoId: string;
  nombre: string;
  cantidad: number;
  /** Unidades libres de la parte. Las comparte con el kit y con su venta suelta. */
  disponibleParte: number;
}

/** Producto de la vitrina, tal como lo necesita el cálculo. */
export interface ProductoEnCarrito {
  id: string;
  nombre: string;
  /** Lo que la ficha ofrece: unidades libres, o kits armables. */
  disponible: number;
  /** Receta. Vacía en un producto físico. */
  componentes: ParteEnCarrito[];
}

export interface ItemEnCarrito {
  productoId: string;
  cantidad: number;
}

/** Techo de un renglón y qué se lo marca. */
export interface TopeRenglon {
  /** Unidades máximas de ESTE producto, contando lo que se llevan los demás. */
  tope: number;
  /**
   * Nombres de los productos del depósito que marcan ese techo. Vacío si el
   * techo lo marca el propio producto (o si no hay renglón que lo limite).
   */
  limitadoPor: string[];
}

/** Unidades del depósito que consume UNA unidad del producto. */
function unidadesPorUnidad(producto: ProductoEnCarrito): Map<string, number> {
  const consumo = new Map<string, number>();
  if (producto.componentes.length === 0) {
    consumo.set(producto.id, 1);
    return consumo;
  }
  for (const parte of producto.componentes) {
    if (!Number.isInteger(parte.cantidad) || parte.cantidad <= 0) continue;
    consumo.set(parte.productoId, (consumo.get(parte.productoId) ?? 0) + parte.cantidad);
  }
  return consumo;
}

/** Recetas indexadas por kit, en el formato que espera `expandirParaStock`. */
function recetasDe(productos: ProductoEnCarrito[]): Map<string, RecetaKit[]> {
  const recetas = new Map<string, RecetaKit[]>();
  for (const producto of productos) {
    if (producto.componentes.length === 0) continue;
    recetas.set(
      producto.id,
      producto.componentes.map((parte) => ({
        componente_id: parte.productoId,
        cantidad: parte.cantidad,
      })),
    );
  }
  return recetas;
}

/**
 * Unidades libres de cada producto FÍSICO, con su nombre para el mensaje.
 *
 * Sale de dos lugares que dicen lo mismo porque vienen de la misma lectura: el
 * `disponible` de los productos que se venden sueltos y el `disponibleParte` de
 * los que sólo aparecen adentro de un kit.
 */
function stockDelDeposito(
  productos: ProductoEnCarrito[],
): Map<string, { nombre: string; libre: number }> {
  const fisico = new Map<string, { nombre: string; libre: number }>();

  for (const producto of productos) {
    for (const parte of producto.componentes) {
      if (fisico.has(parte.productoId)) continue;
      fisico.set(parte.productoId, {
        nombre: parte.nombre,
        libre: Math.max(0, parte.disponibleParte),
      });
    }
  }

  // El producto suelto gana: es el mismo número, pero con el nombre con el que
  // el cliente lo tiene en el carrito.
  for (const producto of productos) {
    if (producto.componentes.length > 0) continue;
    fisico.set(producto.id, { nombre: producto.nombre, libre: Math.max(0, producto.disponible) });
  }

  return fisico;
}

/**
 * Unidades máximas de `productoId` que entran en el carrito, contando lo que ya
 * se llevan los DEMÁS renglones.
 *
 * Con un producto que no está en el catálogo devuelve 0: no se puede vender lo
 * que la tienda no ofrece.
 */
export function topeDeRenglon(
  productoId: string,
  items: ItemEnCarrito[],
  productos: ProductoEnCarrito[],
): TopeRenglon {
  const producto = productos.find((p) => p.id === productoId);
  if (!producto) return { tope: 0, limitadoPor: [] };

  const consumo = unidadesPorUnidad(producto);
  if (consumo.size === 0) return { tope: 0, limitadoPor: [] };

  const fisico = stockDelDeposito(productos);
  const recetas = recetasDe(productos);

  // Lo que el carrito le pide al depósito SIN este renglón: así el tope es
  // "cuánto entra", no "cuánto entraba antes de que agregaras nada".
  const otros: RenglonStock[] = items
    .filter((item) => item.productoId !== productoId)
    .map((item) => ({ producto_id: item.productoId, cantidad: item.cantidad }));
  const demandaAjena = new Map(
    expandirParaStock(otros, recetas).map((r) => [r.producto_id, r.cantidad]),
  );

  let tope = Number.POSITIVE_INFINITY;
  const limitantes: string[] = [];

  for (const [fisicoId, porUnidad] of consumo) {
    const libre = fisico.get(fisicoId)?.libre ?? 0;
    const margen = libre - (demandaAjena.get(fisicoId) ?? 0);
    const entran = Math.max(0, Math.floor(margen / porUnidad));

    if (entran < tope) {
      tope = entran;
      limitantes.length = 0;
    }
    if (entran === tope) limitantes.push(fisico.get(fisicoId)?.nombre ?? "otro producto");
  }

  const techo = Number.isFinite(tope) ? tope : 0;
  return {
    tope: techo,
    // Sólo interesa nombrar al culpable cuando el techo NO es el del propio
    // producto: si coinciden, el mensaje de siempre ("es todo lo que queda")
    // alcanza y agregar nombres sólo confunde.
    limitadoPor: techo < producto.disponible ? limitantes : [],
  };
}

/** Un renglón que ya se pasó de lo que el depósito puede sostener. */
export interface RenglonExcedido {
  productoId: string;
  nombre: string;
  cantidad: number;
  tope: number;
  limitadoPor: string[];
}

/**
 * Renglones que el checkout va a rechazar seguro. Es lo que bloquea el botón de
 * confirmar: enterarse acá, con el carrito a la vista, es la diferencia entre
 * corregir una cantidad y adivinar cuál de los dos renglones sobra.
 */
export function renglonesExcedidos(
  items: ItemEnCarrito[],
  productos: ProductoEnCarrito[],
): RenglonExcedido[] {
  const excedidos: RenglonExcedido[] = [];

  for (const item of items) {
    const producto = productos.find((p) => p.id === item.productoId);
    if (!producto) continue;

    const { tope, limitadoPor } = topeDeRenglon(item.productoId, items, productos);
    if (item.cantidad <= tope) continue;

    excedidos.push({
      productoId: item.productoId,
      nombre: producto.nombre,
      cantidad: item.cantidad,
      tope,
      limitadoPor,
    });
  }

  return excedidos;
}
