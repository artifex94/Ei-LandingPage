import type { PrismaClient, TipoMovimientoStock } from "@/generated/prisma/client";
import { registrarAuditTx } from "@/lib/audit";
import { UUID_RE } from "@/lib/constants/validation";
import {
  validarAjusteStock,
  validarDevolucion,
  validarSalidaReservada,
  type ResultadoValidacion,
} from "@/lib/stock";

/**
 * Núcleo ATÓMICO del movimiento de stock — el único lugar del que sale una
 * escritura de `Producto.stock` con su fila de kardex.
 *
 * Vivía dentro de `moverStockFisico` (src/lib/actions/productos.ts), que abría
 * su propia `$transaction`. La acreditación de un pedido necesita exactamente
 * la misma mecánica, pero DENTRO de la transacción que además marca el pedido
 * pagado y crea la OT: si el movimiento abriera una transacción propia, el
 * descuento del depósito podría quedar escrito con el pedido sin acreditar (o
 * al revés). Por eso el núcleo recibe el `tx` por parámetro y el que abre la
 * transacción es siempre el llamador.
 *
 * SIN `import "server-only"`: lo alcanza el barrido diario, que también corre
 * bajo `tsx` desde la línea de comandos, donde ese paquete no existe.
 *
 * Cómo se garantiza que el kardex NUNCA contradiga al stock (mismo contrato que
 * antes, ahora compartido):
 *
 *  1. Todo pasa dentro de UNA transacción, la del llamador: el UPDATE del
 *     producto, el INSERT del movimiento y el audit son atómicos.
 *  2. El UPDATE es CONDICIONAL sobre el `stock` leído
 *     (`updateMany where { id, stock }`). Bajo Read Committed
 *     dos escrituras pueden leer `stock = 10` a la vez y escribir `7` las dos:
 *     se perdería una salida y el movimiento diría `stock_antes 10` para una
 *     fila que ya valía 7. Con la condición, el segundo UPDATE matchea 0 filas
 *     y la transacción entera se aborta en vez de escribir un movimiento
 *     mentiroso.
 *  3. `stock_antes` / `stock_despues` se derivan del MISMO valor que la
 *     condición exigió: si el UPDATE tocó una fila, ese valor era el real.
 *  4. `stockEsperado` (OPCIONAL) extiende la condición HACIA ATRÁS, hasta antes
 *     de que se abriera la transacción — para deltas calculados afuera (el
 *     "conté 7 sobre los 10 que decía la pantalla" del ajuste).
 *  5. `stock_reservado` NO entra en la condición por igualdad: se le pide sólo
 *     el invariante que la operación puede romper (ver `guardaReservado`) y se
 *     escribe con un delta relativo. Exigir el valor exacto hacía que una
 *     reserva de otro cliente —que no toca el stock físico— abortara ventas y
 *     devoluciones perfectamente válidas.
 *  6. Los CHECK de la tabla (`stock >= 0`, `stock_reservado >= 0`,
 *     `stock_reservado <= stock`) son la última red: cubren lo que entre por
 *     SQL a mano o por un script.
 *  7. Un KIT VIRTUAL (producto con componentes cargados) NO tiene stock propio:
 *     acá se rechaza cualquier movimiento sobre él. Es el único lugar donde esa
 *     regla se puede sostener de verdad, porque es el único por el que pasan
 *     TODAS las escrituras del stock físico.
 */

/** Cliente de transacción Prisma (mismo criterio que `registrarAuditTx`). */
export type TxStock = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

/**
 * Error que señala una carrera perdida. Se LANZA (no se devuelve) porque tiene
 * que abortar la transacción entera del llamador: seguir adelante escribiría un
 * kardex que no encadena.
 */
export const STOCK_CONFLICTO = "STOCK_CONFLICTO" as const;

export function esConflictoStock(error: unknown): boolean {
  return error instanceof Error && error.message === STOCK_CONFLICTO;
}

export const MENSAJE_CONFLICTO_STOCK =
  "El stock de este producto cambió desde el número que tenías a la vista: alguien registró un movimiento en el medio. Cerrá, mirá el stock actualizado y volvé a cargarlo.";

/**
 * Qué clase de movimiento es. Determina qué invariante se valida y si además
 * de `stock` hay que mover `stock_reservado`:
 *
 *   FISICO   ingreso o ajuste del depósito. `stock_reservado` no se toca y la
 *            validación es `validarAjusteStock` (no dejar el stock por debajo
 *            de lo prometido a otros pedidos).
 *   VENTA    el pago de un pedido se acreditó: la reserva se convierte en
 *            salida. Bajan `stock` y `stock_reservado` por igual.
 *   RETORNO  la mercadería vuelve al depósito (cancelación de un pedido ya
 *            pagado). Sube `stock`, `stock_reservado` queda como está.
 */
export type ModoMovimiento = "FISICO" | "VENTA" | "RETORNO";

export interface ParamsMovimientoStock {
  actor: { id: string; nombre: string };
  productoId: string;
  modo: ModoMovimiento;
  /**
   * FISICO: delta con signo (positivo entra, negativo sale).
   * VENTA / RETORNO: unidades del pedido, siempre POSITIVAS — el signo lo pone
   * el modo, así el llamador no puede equivocarse y sumar al vender.
   */
  cantidad: number;
  tipo: TipoMovimientoStock;
  motivo: string | null;
  accionAudit: string;
  /** Pedido que originó el movimiento (columna plana del kardex). */
  pedidoId?: string | null;
  /** OT que lo consumió (columna plana del kardex). */
  otId?: string | null;
  /** Sólo en FISICO: stock contra el que el llamador calculó el delta. */
  stockEsperado?: number;
}

export interface MovimientoAplicado {
  ok: true;
  productoId: string;
  sku: string;
  nombre: string;
  stockAntes: number;
  stockDespues: number;
  reservadoDespues: number;
  mensaje: string;
}

export type ResultadoMovimiento = MovimientoAplicado | { ok?: false; error: string };

/** Deltas de (`stock`, `stock_reservado`) según el modo. */
function deltasDe(modo: ModoMovimiento, cantidad: number): { stock: number; reservado: number } {
  switch (modo) {
    case "VENTA":
      return { stock: -cantidad, reservado: -cantidad };
    case "RETORNO":
      return { stock: cantidad, reservado: 0 };
    case "FISICO":
    default:
      return { stock: cantidad, reservado: 0 };
  }
}

function validarSegunModo(
  modo: ModoMovimiento,
  producto: { stock: number; stock_reservado: number },
  cantidad: number,
): ResultadoValidacion {
  switch (modo) {
    case "VENTA":
      return validarSalidaReservada(producto, cantidad);
    case "RETORNO":
      return validarDevolucion(cantidad);
    case "FISICO":
    default:
      return validarAjusteStock(producto, cantidad);
  }
}

/**
 * Aplica un movimiento de stock dentro de la transacción del llamador.
 *
 * Devuelve `{ error }` cuando el movimiento no corresponde por una razón de
 * negocio (producto inexistente, cantidad inválida, reserva ya liberada) y
 * LANZA `STOCK_CONFLICTO` cuando pierde la carrera contra otra escritura. La
 * diferencia importa: el error de negocio lo puede mostrar la UI y el llamador
 * decide si abortar; el conflicto siempre tiene que voltear la transacción.
 */
export async function moverStockEnTx(
  tx: TxStock,
  params: ParamsMovimientoStock,
): Promise<ResultadoMovimiento> {
  const { actor, productoId, modo, cantidad, tipo, motivo, accionAudit, stockEsperado } = params;

  if (!UUID_RE.test(productoId)) return { error: "Producto inválido." };

  const producto = await tx.producto.findUnique({
    where: { id: productoId },
    select: {
      id: true,
      sku: true,
      nombre: true,
      stock: true,
      stock_reservado: true,
      // `take: 1`: sólo interesa SI tiene receta, no cuál. Traer la lista entera
      // por cada movimiento sería pagar un join grande para responder un sí/no.
      componentes: { select: { id: true }, take: 1 },
    },
  });
  if (!producto) return { error: "El producto ya no existe." };

  // Un kit virtual se arma al vender: sus unidades salen de los componentes y
  // el kit nunca tiene existencias propias. Un movimiento acá dejaría al
  // producto con stock Y con receta, o sea la misma mercadería contada dos
  // veces (ver la cabecera de src/lib/stock.ts).
  if (producto.componentes.length > 0) {
    return {
      error: `${producto.nombre} es un kit que se arma con sus componentes: no tiene stock propio. Movéles el stock a las partes.`,
    };
  }

  // El delta nació de una cuenta hecha contra otro número: si el stock cambió
  // desde entonces, ese delta ya no significa lo que significaba.
  if (stockEsperado !== undefined && producto.stock !== stockEsperado) {
    throw new Error(STOCK_CONFLICTO);
  }

  const validacion = validarSegunModo(modo, producto, cantidad);
  if (!validacion.ok) return { error: validacion.error };

  const delta = deltasDe(modo, cantidad);
  const stockAntes = producto.stock;
  const stockDespues = stockAntes + delta.stock;

  // El claim fija `stock` por IGUALDAD porque es el único número que el kardex
  // encadena (`stock_antes`/`stock_despues`). Sobre `stock_reservado` pide lo
  // MÍNIMO que hace falta para no romper un invariante, en vez del valor exacto
  // que se leyó: exigir igualdad convertía una reserva concurrente de OTRO
  // cliente —que no cambia el stock físico ni una unidad— en un conflicto que
  // volteaba la acreditación entera (o la devolución al cancelar).
  //
  //   VENTA    hay que consumir `cantidad` unidades apartadas → `>= cantidad`.
  //   FISICO   el stock no puede quedar por debajo de lo prometido → `<= stockDespues`.
  //   RETORNO  `stock` sólo sube: ningún invariante puede romperse.
  const guardaReservado =
    modo === "VENTA"
      ? { stock_reservado: { gte: cantidad } }
      : modo === "FISICO"
        ? { stock_reservado: { lte: stockDespues } }
        : {};

  const claim = await tx.producto.updateMany({
    where: { id: producto.id, stock: stockAntes, ...guardaReservado },
    data:
      delta.reservado === 0
        ? { stock: stockDespues }
        : // Delta RELATIVO y no valor absoluto: escribir `stock_reservado =
          // leído - cantidad` pisaría la reserva que otro cliente tomó entre el
          // findUnique y este UPDATE.
          { stock: stockDespues, stock_reservado: { decrement: cantidad } },
  });
  if (claim.count === 0) throw new Error(STOCK_CONFLICTO);

  // Con el delta relativo el valor final ya no se puede deducir de la lectura
  // previa: se relee para que el audit diga lo que quedó de verdad.
  let reservadoDespues = producto.stock_reservado + delta.reservado;
  if (delta.reservado !== 0) {
    const fresco = await tx.producto.findUniqueOrThrow({
      where: { id: producto.id },
      select: { stock_reservado: true },
    });
    reservadoDespues = fresco.stock_reservado;
  }
  const reservadoAntes = reservadoDespues - delta.reservado;

  await tx.movimientoStock.create({
    data: {
      producto_id: producto.id,
      tipo,
      cantidad: delta.stock,
      stock_antes: stockAntes,
      stock_despues: stockDespues,
      motivo,
      pedido_id: params.pedidoId ?? null,
      ot_id: params.otId ?? null,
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
      cantidad: delta.stock,
      motivo,
      reservado_antes: reservadoAntes,
      reservado_despues: reservadoDespues,
      pedido_id: params.pedidoId ?? null,
    },
    state_transition: {
      prior_state: `stock ${stockAntes}`,
      new_state: `stock ${stockDespues}`,
    },
  });

  return {
    ok: true,
    productoId: producto.id,
    sku: producto.sku,
    nombre: producto.nombre,
    stockAntes,
    stockDespues,
    reservadoDespues,
    mensaje:
      delta.stock > 0
        ? `Entraron ${delta.stock} unidad(es) de ${producto.nombre}. Quedan ${stockDespues} en el depósito.`
        : `Salieron ${Math.abs(delta.stock)} unidad(es) de ${producto.nombre}. Quedan ${stockDespues} en el depósito.`,
  };
}
