/**
 * Stock de la tienda — lógica PURA.
 *
 * Sin Prisma, sin React, sin `server-only`: todo lo que decide "cuánto hay",
 * "se puede vender" y "este ajuste es válido" vive acá para poder testearlo sin
 * base de datos. La capa de I/O (src/lib/actions/productos.ts) lee, llama a
 * estas funciones y escribe dentro de una transacción.
 *
 * MODELO — reserva al pedir, descuento físico al pagar:
 *
 *   stock            lo que hay FÍSICAMENTE en el depósito
 *   stock_reservado  lo apartado por pedidos que todavía no se pagaron
 *   disponible       stock - stock_reservado  ← lo único que se puede ofrecer
 *
 * Que la reserva no toque `stock` es deliberado: si el pedido se cae, alcanza
 * con bajar `stock_reservado` y la mercadería nunca dejó de estar contada en el
 * depósito. El kardex (`MovimientoStock`) sólo registra el stock físico, así
 * que un pedido abandonado no ensucia el histórico con un par de movimientos
 * que se anulan entre sí.
 *
 * KITS (v1) — un kit es un `Producto` con stock propio, sin explosión de
 * componentes. Si algún día hace falta ofrecer el kit según lo que hay de sus
 * partes, la fórmula es:
 *
 *   disponibleKit = min( floor(disponible(componente) / cantidadEnKit) )
 *                   sobre todos los componentes
 *
 * y al vender habría que descontar cada componente por su cantidad, dentro de
 * la MISMA transacción y tomando los productos en el orden de
 * `ordenarParaReserva` (si no, dos kits que comparten componentes se abrazan).
 * Mientras el kit se arme y se cuente a mano en el depósito, el stock propio es
 * más simple y más fiel a la realidad.
 */

/** Lo mínimo que hace falta saber de un producto para razonar sobre su stock. */
export interface StockProducto {
  stock: number;
  stock_reservado: number;
}

/** Nivel de stock para el triple canal (color + icono + texto) de la UI. */
export type NivelStock = "SIN_STOCK" | "BAJO" | "NORMAL";

/**
 * Unidades que se pueden vender: lo físico menos lo ya apartado.
 *
 * Nunca devuelve negativo. En una base sana `stock_reservado <= stock` lo
 * garantiza el CHECK de la tabla, pero la UI no puede quedar mostrando "-2
 * disponibles" si alguna vez ese invariante se rompe por un SQL a mano.
 */
export function disponible({ stock, stock_reservado }: StockProducto): number {
  return Math.max(0, stock - stock_reservado);
}

/**
 * ¿Alcanza para vender `cantidad` unidades? Es la pregunta que decide si un
 * producto se ofrece en la tienda y si un pedido se puede confirmar.
 *
 * Una cantidad no positiva o no entera es `false`: no existe "vender media
 * cámara", y dejar pasar un 0 haría que un renglón vacío parezca vendible.
 */
export function estaDisponible(producto: StockProducto, cantidad = 1): boolean {
  if (!Number.isInteger(cantidad) || cantidad <= 0) return false;
  return disponible(producto) >= cantidad;
}

/**
 * ¿Hay que reponer? Mira el stock FÍSICO, no el disponible: el punto de pedido
 * al proveedor depende de lo que queda en el depósito, y lo reservado va a
 * salir igual (o vuelve a estar disponible si el pedido se cae).
 *
 * Con `stock_minimo` en 0 (el default) nunca pide reposición salvo que el
 * producto esté en cero: sin umbral cargado, quedarse sin nada es la única
 * señal inequívoca.
 */
export function necesitaReposicion({
  stock,
  stock_minimo,
}: {
  stock: number;
  stock_minimo: number;
}): boolean {
  return stock <= stock_minimo || stock === 0;
}

/**
 * Nivel de stock para el triple canal de la UI.
 *
 * SIN_STOCK mira el DISPONIBLE (es lo que el cliente puede comprar hoy) y BAJO
 * mira el físico contra el mínimo (es lo que le dice al depósito que compre).
 * Son dos preguntas distintas y por eso usan dos números distintos: un producto
 * con 10 unidades todas reservadas está SIN_STOCK para vender aunque el depósito
 * esté lleno.
 */
export function nivelStock(
  producto: StockProducto & { stock_minimo: number },
): NivelStock {
  if (disponible(producto) <= 0) return "SIN_STOCK";
  if (necesitaReposicion(producto)) return "BAJO";
  return "NORMAL";
}

/** Renglón de un pedido, tal como lo necesita el total. */
export interface ItemPedido {
  cantidad: number;
  precio_unit: number;
}

/**
 * Total del pedido. Redondea a 2 decimales al final porque `precio_unit` es
 * `Decimal(10,2)` en la base y la suma en punto flotante arrastra basura
 * (0.1 + 0.2 = 0.30000000000000004): sin el redondeo, `Pedido.total` podría no
 * coincidir con la suma de los `PedidoItem.subtotal` que guarda Postgres.
 *
 * Lista vacía = 0 (un pedido sin renglones no cuesta nada; que no se pueda
 * crear es una regla de la action, no de la aritmética).
 */
export function totalPedido(items: ItemPedido[]): number {
  const bruto = items.reduce((suma, item) => suma + item.cantidad * item.precio_unit, 0);
  return Math.round(bruto * 100) / 100;
}

/**
 * Orden total y determinístico por `producto_id`, ANTI-DEADLOCK.
 *
 * Dos pedidos concurrentes que tocan los mismos productos toman locks de fila
 * en el orden en que los actualizan. Si el pedido A va [cámara, sensor] y el B
 * va [sensor, cámara], cada uno se queda con la fila que el otro necesita y
 * Postgres tiene que matar a uno por deadlock. Ordenando SIEMPRE por el mismo
 * criterio antes de reservar, los dos piden la cámara primero: el segundo
 * espera y después sigue, sin deadlock.
 *
 * Devuelve un array NUEVO (no muta el de entrada) para que el llamador pueda
 * seguir usando el orden original si le sirve para mostrar.
 */
export function ordenarParaReserva<T extends { producto_id: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.producto_id < b.producto_id ? -1 : a.producto_id > b.producto_id ? 1 : 0));
}

export type ResultadoValidacion = { ok: true } | { ok: false; error: string };

/**
 * Techo de unidades de una sola operación. No es un límite del negocio (nadie
 * compra un millón de sensores): es la red contra un cero de más al tipear, que
 * en un ajuste dejaría el depósito con un número absurdo y un movimiento de
 * kardex que lo respalda.
 */
export const MAX_UNIDADES = 999_999;

/** Qué hacer con un conteo del estante. */
export type ResultadoConteo =
  | { tipo: "SIN_CAMBIO" }
  | { tipo: "MOVER"; delta: number }
  | { tipo: "INVALIDO"; error: string };

/**
 * Traduce un CONTEO ("en el estante hay 7") al delta que hay que aplicar.
 *
 * La base es `stockVisto`: el número que el operario TENÍA A LA VISTA cuando
 * contó, no una lectura nueva del servidor. Eso es lo que convierte "contá 7"
 * en "dejá 7" y no en "restá 3 sobre lo que haya ahora".
 *
 * El detalle importa porque el delta viaja solo hasta el UPDATE: si la base
 * fuese una lectura fresca del servidor, dos conteos concurrentes de 7 sobre un
 * stock de 10 calcularían -3 cada uno, el segundo se aplicaría sobre el 7 que
 * dejó el primero y el depósito quedaría en 4 — con un kardex encadenado y
 * coherente, o sea con el error invisible para siempre. Con el número visto como
 * base, el llamador puede exigir ESE valor en el UPDATE (ver `stockEsperado` en
 * `moverStockFisico`) y el segundo conteo aborta en vez de restar de nuevo.
 */
export function resolverConteoStock(
  stockVisto: number,
  unidadesContadas: number,
): ResultadoConteo {
  if (!Number.isInteger(unidadesContadas) || unidadesContadas < 0) {
    return {
      tipo: "INVALIDO",
      error: "El stock contado tiene que ser un número entero de cero para arriba.",
    };
  }
  if (unidadesContadas > MAX_UNIDADES) {
    return { tipo: "INVALIDO", error: "La cantidad es demasiado alta." };
  }
  if (!Number.isInteger(stockVisto) || stockVisto < 0) {
    return {
      tipo: "INVALIDO",
      error: "No se pudo leer el stock que tenías en pantalla. Recargá y volvé a contar.",
    };
  }

  const delta = unidadesContadas - stockVisto;
  return delta === 0 ? { tipo: "SIN_CAMBIO" } : { tipo: "MOVER", delta };
}

/**
 * ¿Se puede mover el stock físico en `delta` unidades?
 *
 * Dos cosas que nunca pueden pasar:
 *   1. stock negativo — el depósito no debe unidades;
 *   2. stock por debajo de lo RESERVADO — habría pedidos con mercadería
 *      prometida que ya no existe, y el cliente se entera recién al no
 *      recibirla.
 *
 * El delta tiene que ser un entero distinto de cero: los productos se cuentan
 * de a uno (a diferencia de `MaterialUsadoOT`, que admite "12,5 metros") y un
 * delta 0 escribiría un movimiento que no mueve nada, ensuciando el kardex.
 */
export function validarAjusteStock(producto: StockProducto, delta: number): ResultadoValidacion {
  if (!Number.isInteger(delta)) {
    return { ok: false, error: "La cantidad tiene que ser un número entero de unidades." };
  }
  if (delta === 0) {
    return { ok: false, error: "El ajuste no cambia nada: la cantidad no puede ser cero." };
  }

  const nuevoStock = producto.stock + delta;

  if (nuevoStock < 0) {
    return {
      ok: false,
      error: `No se puede sacar ${Math.abs(delta)} unidad(es): en el depósito hay ${producto.stock}.`,
    };
  }
  if (nuevoStock < producto.stock_reservado) {
    return {
      ok: false,
      error: `Quedarían ${nuevoStock} unidades y hay ${producto.stock_reservado} reservadas por pedidos sin pagar. Cancelá esos pedidos antes de bajar el stock.`,
    };
  }

  return { ok: true };
}

/**
 * ¿Se puede convertir una RESERVA en salida física? Es lo que pasa cuando se
 * acredita el pago de un pedido: bajan a la vez `stock` y `stock_reservado`.
 *
 * Es una operación distinta de `validarAjusteStock` y por eso tiene su propia
 * función: acá el stock baja pero el invariante `stock_reservado <= stock` no
 * se rompe (los dos bajan lo mismo), y en cambio aparece uno nuevo — no se
 * puede vender más de lo que este pedido tenía apartado. Si `stock_reservado`
 * no alcanza, alguien liberó la reserva en el medio (el barrido de vencidas, una
 * cancelación) y acreditar igual sacaría del depósito mercadería que ya está
 * ofrecida a otro cliente.
 */
export function validarSalidaReservada(
  producto: StockProducto,
  cantidad: number,
): ResultadoValidacion {
  if (!Number.isInteger(cantidad) || cantidad <= 0) {
    return { ok: false, error: "La cantidad a entregar tiene que ser un entero mayor a cero." };
  }
  if (producto.stock_reservado < cantidad) {
    return {
      ok: false,
      error: `La reserva de este producto ya no existe: hay ${producto.stock_reservado} unidad(es) apartadas y el pedido necesita ${cantidad}.`,
    };
  }
  if (producto.stock < cantidad) {
    return {
      ok: false,
      error: `No hay stock físico suficiente: quedan ${producto.stock} unidad(es) y el pedido necesita ${cantidad}.`,
    };
  }
  return { ok: true };
}

/**
 * ¿Se puede DEVOLVER mercadería al depósito? Es el camino inverso de la venta:
 * un pedido ya pagado que se cancela vuelve a sumar unidades al stock físico
 * sin tocar lo reservado (esa reserva se consumió al acreditar).
 *
 * Sólo valida la forma de la cantidad: sumar al depósito nunca rompe un
 * invariante (`stock` sube, `stock_reservado` queda igual, la resta crece).
 */
export function validarDevolucion(cantidad: number): ResultadoValidacion {
  if (!Number.isInteger(cantidad) || cantidad <= 0) {
    return { ok: false, error: "La cantidad a devolver tiene que ser un entero mayor a cero." };
  }
  if (cantidad > MAX_UNIDADES) {
    return { ok: false, error: "La cantidad es demasiado alta." };
  }
  return { ok: true };
}
