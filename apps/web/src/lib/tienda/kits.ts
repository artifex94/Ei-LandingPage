import { expandirParaStock, type RecetaKit, type RenglonStock } from "@/lib/stock";
import type { TxStock } from "@/lib/stock-tx";

/**
 * Recetas de kit — la capa de I/O que alimenta a `expandirParaStock`.
 *
 * Un kit virtual no tiene existencias propias: reservarlo, venderlo, liberarlo
 * y devolverlo son SIEMPRE operaciones sobre sus componentes. Los CUATRO
 * caminos que mueven `stock_reservado` o `stock` a partir de renglones de un
 * pedido tienen que expandir con la MISMA función:
 *
 *   crearPedido           reserva      (src/lib/actions/pedidos.ts)
 *   acreditarPedido       venta        (src/lib/pedidos/acreditar-pedido.ts)
 *   cancelarPedido        libera o devuelve
 *   liberarReservasVencidas  libera    (src/lib/pedidos/liberar-reservas.ts)
 *
 * Si uno solo de ellos se olvidara, reservaría por el kit y liberaría por los
 * componentes (o al revés) y el contador de reservado quedaría desbalanceado
 * para siempre: mercadería congelada que ninguna pantalla explica.
 *
 * SIN `import "server-only"`: lo alcanza `liberarReservasVencidas`, que corre
 * bajo `tsx` desde el barrido diario, donde ese paquete no existe. Por lo mismo
 * el cliente Prisma entra por parámetro y no se importa acá.
 */

/** Sub-select de componentes, para que todas las lecturas traigan lo mismo. */
export const SELECT_COMPONENTES_STOCK = {
  select: {
    cantidad: true,
    componente: {
      select: { id: true, sku: true, nombre: true, stock: true, stock_reservado: true },
    },
  },
  orderBy: { componente: { nombre: "asc" } },
} as const;

/**
 * Recetas de los productos indicados, indexadas por kit.
 *
 * Los productos FÍSICOS no aparecen en el mapa: `expandirParaStock` los deja
 * pasar tal cual justamente por eso. Con la lista vacía no pega a la base.
 */
export async function cargarRecetasDeKits(
  tx: TxStock,
  productoIds: string[],
): Promise<Map<string, RecetaKit[]>> {
  const recetas = new Map<string, RecetaKit[]>();
  const ids = [...new Set(productoIds)];
  if (ids.length === 0) return recetas;

  const filas = await tx.productoComponente.findMany({
    where: { kit_id: { in: ids } },
    select: { kit_id: true, componente_id: true, cantidad: true },
  });

  for (const fila of filas) {
    const receta = recetas.get(fila.kit_id) ?? [];
    receta.push({ componente_id: fila.componente_id, cantidad: fila.cantidad });
    recetas.set(fila.kit_id, receta);
  }
  return recetas;
}

/**
 * Renglones de un pedido → renglones del DEPÓSITO: kits explotados, cantidades
 * sumadas y todo ordenado con el criterio anti-deadlock.
 *
 * Es el atajo que usan los cuatro caminos de arriba. Sin kits cargados devuelve
 * exactamente lo que entró (agrupado y ordenado, que es lo que ya hacían).
 */
export async function expandirRenglonesDePedido(
  tx: TxStock,
  items: RenglonStock[],
): Promise<RenglonStock[]> {
  const recetas = await cargarRecetasDeKits(
    tx,
    items.map((i) => i.producto_id),
  );
  return expandirParaStock(items, recetas);
}
