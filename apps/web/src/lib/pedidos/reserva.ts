/**
 * Reserva de stock del pedido — lógica PURA.
 *
 * Modelo (ver src/lib/stock.ts): al crear el pedido se APARTA la mercadería
 * subiendo `stock_reservado`, y recién cuando el pago se acredita esa reserva
 * se convierte en salida física. Entre esos dos momentos hay una ventana en la
 * que las unidades no están ni vendidas ni disponibles, y si el cliente
 * abandona el checkout se quedarían así para siempre: por eso toda reserva
 * nace con vencimiento (`Pedido.reserva_expira`) y un barrido la libera.
 *
 * Todo lo que decide "cuánto dura", "ya venció" y "estos renglones son
 * válidos" vive acá para poder testearlo sin base de datos ni reloj real: el
 * `ahora` SIEMPRE entra por parámetro.
 */

import type { ResultadoValidacion } from "@/lib/stock";

/** Duración por defecto de la reserva, en minutos (ParametroNegocio MINUTOS_RESERVA_STOCK). */
export const MINUTOS_RESERVA_STOCK = 60;

/**
 * Renglones distintos por pedido y unidades por renglón.
 *
 * No son límites del negocio (nadie compra 40 SKU distintos de una): son la red
 * contra un carrito manipulado desde el navegador. Cada renglón es un UPDATE
 * con lock de fila dentro de la transacción de creación, así que un pedido con
 * 500 renglones no es una venta grande, es un bloqueo del depósito entero.
 */
export const MAX_RENGLONES_PEDIDO = 20;
export const MAX_UNIDADES_POR_RENGLON = 99;

/**
 * Pedidos sin pagar que un mismo titular puede tener abiertos a la vez.
 *
 * Los topes de arriba son POR PEDIDO y por eso no acotan nada: sin este límite,
 * un cliente autenticado podía crear pedidos en loop —20 SKU × 99 unidades cada
 * uno— y dejar todo el catálogo con `disponible = 0`, o sea la vitrina vacía
 * para el resto. Tres compras a medio pagar al mismo tiempo ya es raro; el
 * cliente honesto no lo nota y el abuso deja de escalar.
 */
export const MAX_PEDIDOS_ABIERTOS = 3;

export const MENSAJE_TOPE_PEDIDOS_ABIERTOS =
  "Ya tenés pedidos esperando pago. Pagá o cancelá alguno antes de armar otro.";

/**
 * ¿Puede este titular abrir un pedido más? Pura para poder testear el tope sin
 * base: recibe cuántos tiene abiertos y devuelve el mensaje que ve el cliente.
 */
export function validarPedidosAbiertos(
  abiertos: number,
  max: number = MAX_PEDIDOS_ABIERTOS,
): ResultadoValidacion {
  const tope = Number.isFinite(max) && max >= 1 ? Math.floor(max) : MAX_PEDIDOS_ABIERTOS;
  if (abiertos >= tope) return { ok: false, error: MENSAJE_TOPE_PEDIDOS_ABIERTOS };
  return { ok: true };
}

export interface ItemPedidoCrudo {
  productoId: string;
  cantidad: number;
}

export type ResultadoItems =
  | { ok: true; items: ItemPedidoCrudo[] }
  | { ok: false; error: string };

/**
 * Normaliza lo que manda el carrito: agrupa el mismo producto repetido, valida
 * cantidades y aplica los topes.
 *
 * Agrupar NO es cosmético. El carrito vive en `sessionStorage` y puede mandar
 * el mismo `productoId` en dos renglones; sin agrupar, la creación haría DOS
 * reservas sobre la misma fila —cada una válida por separado— y el pedido
 * quedaría con dos líneas del mismo producto, un total correcto y un detalle
 * que nadie entiende. Peor: `ordenarParaReserva` dejaría de garantizar el orden
 * total (dos entradas con la misma clave), que es justamente lo que evita el
 * deadlock entre pedidos concurrentes.
 */
export function normalizarItemsPedido(items: ItemPedidoCrudo[]): ResultadoItems {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: "El carrito está vacío." };
  }
  if (items.length > MAX_RENGLONES_PEDIDO) {
    return {
      ok: false,
      error: `No se pueden pedir más de ${MAX_RENGLONES_PEDIDO} productos distintos en un mismo pedido.`,
    };
  }

  const agrupado = new Map<string, number>();

  for (const item of items) {
    const productoId = typeof item?.productoId === "string" ? item.productoId.trim() : "";
    if (!productoId) return { ok: false, error: "Hay un producto inválido en el carrito." };

    const cantidad = Number(item?.cantidad);
    if (!Number.isInteger(cantidad) || cantidad <= 0) {
      return {
        ok: false,
        error: "Las cantidades tienen que ser números enteros mayores a cero.",
      };
    }

    const total = (agrupado.get(productoId) ?? 0) + cantidad;
    if (total > MAX_UNIDADES_POR_RENGLON) {
      return {
        ok: false,
        error: `No se pueden pedir más de ${MAX_UNIDADES_POR_RENGLON} unidades del mismo producto. Escribinos y lo cotizamos.`,
      };
    }
    agrupado.set(productoId, total);
  }

  if (agrupado.size > MAX_RENGLONES_PEDIDO) {
    return {
      ok: false,
      error: `No se pueden pedir más de ${MAX_RENGLONES_PEDIDO} productos distintos en un mismo pedido.`,
    };
  }

  return {
    ok: true,
    items: [...agrupado].map(([productoId, cantidad]) => ({ productoId, cantidad })),
  };
}

const MS_POR_MINUTO = 60_000;

/**
 * Momento en que vence la reserva. Los minutos se sanean acá y no en el
 * llamador: `MINUTOS_RESERVA_STOCK` es un `ParametroNegocio` editable desde la
 * UI y un 0 (o un texto que parsea a NaN) dejaría cada pedido nuevo vencido al
 * instante, con el barrido cancelando compras legítimas.
 */
export function calcularVencimientoReserva(
  ahora: Date,
  minutos: number = MINUTOS_RESERVA_STOCK,
): Date {
  const seguro =
    Number.isFinite(minutos) && minutos >= 1 ? Math.floor(minutos) : MINUTOS_RESERVA_STOCK;
  return new Date(ahora.getTime() + seguro * MS_POR_MINUTO);
}

/**
 * ¿La reserva ya venció?
 *
 * `null` es NO vencida a propósito: un pedido sin `reserva_expira` es uno que
 * ya no reserva nada (pagado, cancelado o completado). Tratarlo como vencido
 * haría que el barrido intentara devolver unidades que nunca estuvieron
 * apartadas.
 */
export function reservaVencida(reservaExpira: Date | string | null, ahora: Date): boolean {
  if (!reservaExpira) return false;
  const expira = typeof reservaExpira === "string" ? new Date(reservaExpira) : reservaExpira;
  const ms = expira.getTime();
  if (Number.isNaN(ms)) return false;
  return ms <= ahora.getTime();
}

/**
 * Minutos que le quedan a la reserva, redondeados hacia arriba (mostrar "0 min"
 * cuando todavía quedan 40 segundos apura al cliente sin motivo). Devuelve 0 si
 * ya venció y `null` si el pedido no reserva nada.
 */
export function minutosRestantesReserva(
  reservaExpira: Date | string | null,
  ahora: Date,
): number | null {
  if (!reservaExpira) return null;
  const expira = typeof reservaExpira === "string" ? new Date(reservaExpira) : reservaExpira;
  const restanteMs = expira.getTime() - ahora.getTime();
  if (Number.isNaN(restanteMs)) return null;
  return restanteMs <= 0 ? 0 : Math.ceil(restanteMs / MS_POR_MINUTO);
}
