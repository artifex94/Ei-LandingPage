/**
 * Máquina de estados del PEDIDO — lógica PURA.
 *
 * Sin Prisma, sin React, sin `server-only`: decide qué transición es legal y
 * qué estado todavía tiene mercadería apartada. La capa de I/O
 * (src/lib/actions/pedidos.ts) pregunta acá y recién después escribe, siempre
 * con un `updateMany` que exige el estado de origen — la función dice "se
 * puede", el guard de la base dice "y nadie lo cambió mientras tanto".
 *
 * El ciclo feliz es lineal:
 *
 *   PENDIENTE_PAGO → PAGADO → EN_PREPARACION → COMPLETADO
 *
 * y desde cualquier punto que no sea COMPLETADO se puede CANCELAR. Que
 * COMPLETADO no tenga salida es deliberado: la mercadería ya se entregó o se
 * instaló, y "descompletar" un pedido dejaría el kardex contando una salida que
 * el estado niega. Para revertir una entrega hay que registrar una devolución
 * en el depósito, que es un hecho nuevo, no un estado anterior.
 */

export type EstadoPedido =
  | "PENDIENTE_PAGO"
  | "PAGADO"
  | "EN_PREPARACION"
  | "COMPLETADO"
  | "CANCELADO";

export const ESTADOS_PEDIDO: readonly EstadoPedido[] = [
  "PENDIENTE_PAGO",
  "PAGADO",
  "EN_PREPARACION",
  "COMPLETADO",
  "CANCELADO",
] as const;

/** Transiciones legales por estado de origen. Un array vacío es un estado final. */
export const TRANSICIONES_PEDIDO: Record<EstadoPedido, readonly EstadoPedido[]> = {
  PENDIENTE_PAGO: ["PAGADO", "CANCELADO"],
  PAGADO: ["EN_PREPARACION", "CANCELADO"],
  EN_PREPARACION: ["COMPLETADO", "CANCELADO"],
  COMPLETADO: [],
  CANCELADO: [],
};

/**
 * Avance MANUAL del operador: sólo la parte lineal del ciclo. PAGADO lo escribe
 * la acreditación (nunca una persona a mano: el pago es un hecho, no una
 * decisión) y CANCELADO tiene su propia acción, porque exige motivo y devuelve
 * mercadería. Sin esta separación, el botón "avanzar" podría marcar un pedido
 * como pagado sin que haya entrado un peso.
 */
export const AVANCES_MANUALES: Record<EstadoPedido, readonly EstadoPedido[]> = {
  PENDIENTE_PAGO: [],
  PAGADO: ["EN_PREPARACION"],
  EN_PREPARACION: ["COMPLETADO"],
  COMPLETADO: [],
  CANCELADO: [],
};

export type ResultadoTransicion = { ok: true } | { ok: false; error: string };

export function esEstadoPedido(valor: string): valor is EstadoPedido {
  return (ESTADOS_PEDIDO as readonly string[]).includes(valor);
}

/** Un estado final ya no admite ninguna transición. */
export function esEstadoFinalPedido(estado: EstadoPedido): boolean {
  return TRANSICIONES_PEDIDO[estado].length === 0;
}

/**
 * ¿Este estado tiene mercadería APARTADA (stock_reservado) esperando pago?
 *
 * Sólo PENDIENTE_PAGO. Es la pregunta que decide si cancelar o vencer un pedido
 * tiene que devolver unidades al disponible: hacerlo sobre un pedido ya pagado
 * bajaría `stock_reservado` por segunda vez sobre unidades que ya salieron del
 * depósito, y el CHECK `stock_reservado >= 0` de la tabla frenaría la operación
 * (o, sin el CHECK, dejaría el contador en negativo).
 */
export function tieneReservaViva(estado: EstadoPedido): boolean {
  return estado === "PENDIENTE_PAGO";
}

/**
 * ¿Este estado ya sacó la mercadería del depósito?
 *
 * PAGADO y EN_PREPARACION: la acreditación convirtió la reserva en salida
 * física con su movimiento de kardex. Cancelar desde acá tiene que DEVOLVER el
 * stock (un movimiento nuevo de DEVOLUCION), no des-reservarlo.
 */
export function tieneSalidaFisica(estado: EstadoPedido): boolean {
  return estado === "PAGADO" || estado === "EN_PREPARACION";
}

export function puedeTransicionar(actual: EstadoPedido, siguiente: EstadoPedido): boolean {
  return TRANSICIONES_PEDIDO[actual].includes(siguiente);
}

/**
 * ¿Este pedido todavía puede provocar un movimiento de stock?
 *
 * Es la unión de los dos de arriba: o tiene mercadería apartada, o la sacó del
 * depósito y una cancelación tendría que devolverla. COMPLETADO y CANCELADO ya
 * no mueven nada — el primero entregó, el segundo devolvió.
 *
 * Existe por los KITS. Un kit no tiene stock propio: lo que se reserva, se
 * vende y se devuelve son sus COMPONENTES, expandidos con la receta VIGENTE en
 * cada momento (ver src/lib/tienda/kits.ts). Si la receta cambiara entre la
 * reserva y la cancelación, se liberarían cantidades distintas de las que se
 * apartaron y el contador quedaría desbalanceado para siempre: mercadería
 * congelada, o peor, liberada de más y prometida dos veces.
 *
 * La receta no tiene snapshot (a diferencia del precio, que se congela en
 * `PedidoItem`) porque el snapshot correcto sería el renglón EXPANDIDO, y eso
 * cambiaría lo que el cliente ve en su pedido: compró "un kit", no seis piezas.
 * La alternativa que sí conserva las dos cosas es congelar la RECETA mientras
 * haya pedidos en juego, que es lo que este predicado habilita.
 */
export function tieneStockEnJuego(estado: EstadoPedido): boolean {
  return tieneReservaViva(estado) || tieneSalidaFisica(estado);
}

/** Estados en los que un pedido bloquea la edición de la receta de un kit. */
export const ESTADOS_CON_STOCK_EN_JUEGO: readonly EstadoPedido[] = ESTADOS_PEDIDO.filter(
  tieneStockEnJuego,
);

/** Etiquetas para los mensajes de error (el vocabulario visible vive en constants/stock.ts). */
const NOMBRE_ESTADO: Record<EstadoPedido, string> = {
  PENDIENTE_PAGO: "esperando pago",
  PAGADO: "pagado",
  EN_PREPARACION: "en preparación",
  COMPLETADO: "completado",
  CANCELADO: "cancelado",
};

/**
 * Valida una transición cualquiera (incluida la que escribe la acreditación).
 * Devuelve un mensaje en el idioma del operador, no un código: el error se
 * muestra tal cual en la pantalla.
 */
export function validarTransicionPedido(
  actual: EstadoPedido,
  siguiente: EstadoPedido,
): ResultadoTransicion {
  if (actual === siguiente) {
    return { ok: false, error: `El pedido ya está ${NOMBRE_ESTADO[actual]}.` };
  }
  if (esEstadoFinalPedido(actual)) {
    return {
      ok: false,
      error: `El pedido está ${NOMBRE_ESTADO[actual]}: ya no se puede cambiar de estado.`,
    };
  }
  if (!puedeTransicionar(actual, siguiente)) {
    return {
      ok: false,
      error: `Un pedido ${NOMBRE_ESTADO[actual]} no puede pasar a ${NOMBRE_ESTADO[siguiente]}.`,
    };
  }
  return { ok: true };
}

/**
 * Valida el AVANCE manual del operador. Más estricto que
 * `validarTransicionPedido`: además de la legalidad de la transición exige que
 * sea uno de los pasos que una persona puede dar a mano.
 */
export function validarAvanceManual(
  actual: EstadoPedido,
  siguiente: EstadoPedido,
): ResultadoTransicion {
  if (siguiente === "CANCELADO") {
    return {
      ok: false,
      error: "Para cancelar un pedido usá la acción de cancelar: hace falta un motivo.",
    };
  }
  if (siguiente === "PAGADO") {
    return {
      ok: false,
      error:
        "El pedido pasa a pagado cuando se acredita el pago, no a mano. Usá “Registrar pago” si cobraste en efectivo o por transferencia.",
    };
  }
  const legal = validarTransicionPedido(actual, siguiente);
  if (!legal.ok) return legal;

  if (!AVANCES_MANUALES[actual].includes(siguiente)) {
    return {
      ok: false,
      error: `Un pedido ${NOMBRE_ESTADO[actual]} no puede pasar a ${NOMBRE_ESTADO[siguiente]} desde acá.`,
    };
  }
  return { ok: true };
}

/** Próximo paso manual sugerido, o null si no hay ninguno. */
export function siguienteAvanceManual(actual: EstadoPedido): EstadoPedido | null {
  return AVANCES_MANUALES[actual][0] ?? null;
}

/**
 * ¿Se puede cancelar? El cliente sólo cancela lo que todavía no pagó; el
 * operador cancela cualquier pedido que no esté COMPLETADO (una entrega hecha
 * no se deshace cambiando un estado).
 */
export function puedeCancelar(
  actual: EstadoPedido,
  quien: "CLIENTE" | "OPERADOR",
): ResultadoTransicion {
  if (actual === "CANCELADO") {
    return { ok: false, error: "El pedido ya estaba cancelado." };
  }
  if (actual === "COMPLETADO") {
    return {
      ok: false,
      error: "El pedido está completado: la mercadería ya se entregó. Registrá una devolución en el depósito.",
    };
  }
  if (quien === "CLIENTE" && actual !== "PENDIENTE_PAGO") {
    return {
      ok: false,
      error:
        "El pedido ya está pago y en curso. Escribinos y lo resolvemos con vos: desde acá ya no se puede cancelar solo.",
    };
  }
  return { ok: true };
}
