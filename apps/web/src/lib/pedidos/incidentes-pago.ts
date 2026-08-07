/**
 * Incidentes de COBRO de un pedido — lógica PURA.
 *
 * Un incidente es plata que la pasarela (o el operador) dice haber cobrado y que
 * el sistema NO pudo aplicar al pedido. Los tres casos:
 *
 *   PEDIDO_MONTO_DISCREPANTE     el monto informado no cuadra con el total.
 *   PEDIDO_PAGO_HUERFANO         llegó el pago de un pedido ya CANCELADO.
 *   PEDIDO_ACREDITACION_FALLIDA  la transacción de acreditación se cayó.
 *
 * Los tres terminaban en un `console.log` del servidor y en nada más: el webhook
 * responde 200 (si no, la pasarela reintenta en loop), el pedido seguía como uno
 * más de los "esperando pago" y a los días el barrido lo cancelaba. La plata
 * quedaba en la pasarela y nadie se enteraba.
 *
 * No hay tabla nueva: el rastro vive en `AuditLog`, que ya es la bitácora de
 * todo lo que pasa. Un incidente se considera ABIERTO hasta que alguien escribe
 * una fila de resolución POSTERIOR para el mismo pedido — por eso todo esto es
 * una función pura sobre filas de auditoría, testeable sin base.
 */

export const ACCION_INCIDENTE_RESUELTO = "PEDIDO_INCIDENTE_RESUELTO";

interface TipoIncidente {
  etiqueta: string;
  queHacer: string;
}

export const TIPOS_INCIDENTE_PAGO: Record<string, TipoIncidente> = {
  PEDIDO_MONTO_DISCREPANTE: {
    etiqueta: "El monto cobrado no coincide con el total",
    queHacer:
      "Verificá en la pasarela cuánto entró. Si está bien, registrá el cobro a mano; si no, devolvé la diferencia y cancelá el pedido.",
  },
  PEDIDO_PAGO_HUERFANO: {
    etiqueta: "Entró un pago de un pedido ya cancelado",
    queHacer:
      "La mercadería volvió a la tienda. Armá un pedido nuevo con el cliente o devolvele la plata desde la pasarela.",
  },
  PEDIDO_ACREDITACION_FALLIDA: {
    etiqueta: "El cobro entró pero la acreditación falló",
    queHacer:
      "Confirmá el pago en la pasarela y registrá el cobro a mano desde este pedido: descuenta el stock y genera la OT.",
  },
};

export const ACCIONES_INCIDENTE_PAGO = Object.keys(TIPOS_INCIDENTE_PAGO);

/** Fila de `AuditLog` tal como la necesita el agrupador. */
export interface FilaAuditIncidente {
  accion: string;
  entidad_id: string;
  admin_nombre: string;
  detalle: string | null;
  created_at: Date | string;
}

export interface IncidentePago {
  pedidoId: string;
  accion: string;
  etiqueta: string;
  queHacer: string;
  /** Quién lo detectó: el webhook de la pasarela o el operador. */
  origen: string;
  /** ISO, para que el componente cliente lo formatee con la zona del navegador. */
  ocurridoEl: string;
  /** Payload del audit ya parseado; `{}` si no se pudo leer. */
  detalle: Record<string, unknown>;
}

function aMs(fecha: Date | string): number {
  const ms = (typeof fecha === "string" ? new Date(fecha) : fecha).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function parsearDetalle(crudo: string | null): Record<string, unknown> {
  if (!crudo) return {};
  try {
    const datos: unknown = JSON.parse(crudo);
    return datos && typeof datos === "object" && !Array.isArray(datos)
      ? (datos as Record<string, unknown>)
      : {};
  } catch {
    // Un detalle ilegible no puede esconder el incidente: se muestra igual.
    return {};
  }
}

/**
 * Incidentes que siguen ABIERTOS, uno por pedido (el más reciente).
 *
 * Cerrar por "fila de resolución posterior" y no por el estado del pedido es
 * deliberado: un pedido cancelado con un pago huérfano encima nunca va a cambiar
 * de estado, y aun así hay que devolver esa plata. Sólo una persona puede decir
 * que el caso terminó.
 *
 * `filas` puede venir en cualquier orden: acá se ordena por fecha.
 */
export function incidentesAbiertos(filas: FilaAuditIncidente[]): IncidentePago[] {
  const resueltoHasta = new Map<string, number>();
  for (const fila of filas) {
    if (fila.accion !== ACCION_INCIDENTE_RESUELTO) continue;
    const ms = aMs(fila.created_at);
    const previo = resueltoHasta.get(fila.entidad_id) ?? 0;
    if (ms > previo) resueltoHasta.set(fila.entidad_id, ms);
  }

  const ultimoPorPedido = new Map<string, { fila: FilaAuditIncidente; ms: number }>();
  for (const fila of filas) {
    const tipo = TIPOS_INCIDENTE_PAGO[fila.accion];
    if (!tipo) continue;

    const ms = aMs(fila.created_at);
    if (ms <= (resueltoHasta.get(fila.entidad_id) ?? 0)) continue;

    const previo = ultimoPorPedido.get(fila.entidad_id);
    if (!previo || ms > previo.ms) ultimoPorPedido.set(fila.entidad_id, { fila, ms });
  }

  return [...ultimoPorPedido.values()]
    .sort((a, b) => b.ms - a.ms)
    .map(({ fila, ms }) => {
      const tipo = TIPOS_INCIDENTE_PAGO[fila.accion];
      return {
        pedidoId: fila.entidad_id,
        accion: fila.accion,
        etiqueta: tipo.etiqueta,
        queHacer: tipo.queHacer,
        origen: fila.admin_nombre,
        ocurridoEl: new Date(ms).toISOString(),
        detalle: parsearDetalle(fila.detalle),
      };
    });
}
