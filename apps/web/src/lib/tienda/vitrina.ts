import { prisma } from "@/lib/prisma/client";
import { disponible, esVirtual } from "@/lib/stock";
import { SELECT_COMPONENTES_STOCK } from "@/lib/tienda/kits";

/**
 * Lo que la tienda le ofrece al cliente.
 *
 * Vive en `lib/` y no en la página porque lo necesitan TRES pantallas: la
 * vitrina, la ficha de un producto y el carrito (que tiene que poder resolver
 * nombre y precio de cualquier cosa que el cliente haya agregado, aunque esté
 * parado en otra página). Si cada una armara su propia lista, la ficha de un
 * producto mostraría el carrito con "este producto ya no está disponible" para
 * todo lo demás.
 */

/** Una parte de un kit, tal como se le muestra al cliente. */
export interface ParteDeKit {
  /** El producto FÍSICO que la aporta: el kit y su venta suelta lo comparten. */
  productoId: string;
  nombre: string;
  cantidad: number;
  /**
   * Unidades libres de la parte. No se muestra: es lo que le permite al carrito
   * topear el kit y el componente suelto CONTRA EL MISMO estante (ver
   * src/lib/tienda/carrito-limites.ts). Sin esto, la vitrina ofrecía 5 kits y
   * 10 sensores a la vez y el checkout rechazaba la suma.
   */
  disponibleParte: number;
}

/** Producto tal como lo ve el cliente. `Decimal` ya proyectado a `number`. */
export interface ProductoVitrina {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  categoria: string;
  precio: number;
  /**
   * Unidades que se pueden comprar hoy. En un producto físico es
   * `stock - stock_reservado`; en un KIT, cuántos se pueden armar con lo que
   * hay de sus partes (ver src/lib/stock.ts).
   */
  disponible: number;
  requiereInstalacion: boolean;
  imagenUrl: string | null;
  /** Qué trae el kit. Vacío en los productos que se venden sueltos. */
  componentes: ParteDeKit[];
}

/** Instalación del titular, para elegir dónde se entrega o se instala. */
export interface CuentaElegible {
  id: string;
  descripcion: string;
}

/**
 * Catálogo vendible: activos y con al menos una unidad libre.
 *
 * `disponible > 0` se filtra en JS y no en el WHERE porque Prisma no compara dos
 * columnas entre sí sin `$queryRaw`; el catálogo de este negocio son decenas de
 * SKU, así que el costo es nulo y la regla queda expresada con la MISMA función
 * (`disponible`) que usa el depósito, el badge del menú y la acreditación.
 *
 * Con los kits eso importa todavía más: un kit no tiene stock propio y su
 * disponibilidad depende de las partes. Traer los componentes acá y dejar que
 * `disponible` decida por qué rama va es lo que hace que la vitrina, el
 * depósito y la reserva contesten los tres el mismo número.
 */
export async function cargarVitrina(): Promise<ProductoVitrina[]> {
  const productos = await prisma.producto.findMany({
    where: { activo: true },
    orderBy: [{ categoria: "asc" }, { nombre: "asc" }],
    select: {
      id: true,
      sku: true,
      nombre: true,
      descripcion: true,
      categoria: true,
      precio_venta: true,
      stock: true,
      stock_reservado: true,
      requiere_instalacion: true,
      imagen_url: true,
      componentes: SELECT_COMPONENTES_STOCK,
    },
  });

  return productos
    .filter((p) => disponible(p) > 0)
    .map((p) => ({
      id: p.id,
      sku: p.sku,
      nombre: p.nombre,
      descripcion: p.descripcion,
      categoria: p.categoria,
      // Decimal → number explícito: sin esto viaja como string al componente
      // cliente y cualquier suma se vuelve concatenación.
      precio: Number(p.precio_venta),
      disponible: disponible(p),
      requiereInstalacion: p.requiere_instalacion,
      imagenUrl: p.imagen_url,
      // Lo que se MUESTRA sigue siendo el nombre y la cantidad; el id y las
      // unidades libres viajan para que el carrito pueda contar el estante que
      // el kit comparte con sus partes.
      componentes: esVirtual(p)
        ? p.componentes.map((c) => ({
            productoId: c.componente.id,
            nombre: c.componente.nombre,
            cantidad: c.cantidad,
            disponibleParte: disponible(c.componente),
          }))
        : [],
    }));
}

/** Instalaciones vivas del titular, para el paso de entrega del checkout. */
export async function cargarCuentasElegibles(perfilId: string): Promise<CuentaElegible[]> {
  const cuentas = await prisma.cuenta.findMany({
    where: { perfil_id: perfilId, estado: { not: "BAJA_DEFINITIVA" } },
    select: { id: true, descripcion: true },
    orderBy: { descripcion: "asc" },
  });
  return cuentas.map((c) => ({ id: c.id, descripcion: c.descripcion }));
}
