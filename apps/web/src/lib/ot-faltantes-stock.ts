/**
 * Faltantes de depósito detectados al cerrar una OT — lógica PURA.
 *
 * Cuando el técnico registra más material del que el sistema creía tener, el
 * cierre NO se bloquea (ver src/lib/ot-consumo-stock.ts): se descuenta lo que
 * hay y la diferencia queda como una fila `STOCK_INSUFICIENTE_OT` en
 * `AuditLog`. Ese hueco es real —la mercadería salió del estante— y alguien
 * tiene que conciliarlo con un ajuste de stock o corrigiendo la carga de la OT.
 *
 * No hay tabla nueva: mismo criterio que los incidentes de cobro
 * (src/lib/pedidos/incidentes-pago.ts). Un faltante sigue ABIERTO hasta que
 * alguien escribe una fila de conciliación POSTERIOR para el mismo producto, y
 * por eso todo esto es una función pura sobre filas de auditoría, testeable sin
 * base de datos.
 *
 * Se cierra por PRODUCTO y no por OT a propósito: lo que se concilia es el
 * inventario de un SKU. Si el mismo sensor quedó corto en tres órdenes
 * distintas, el ajuste que lo cuadra las resuelve a las tres de una vez —
 * pedirle al operador que cierre tres veces el mismo hueco sería pedirle que
 * repita un trabajo que ya hizo.
 */

import {
  ACCION_FALTANTE_OT_CONCILIADO,
  ACCION_STOCK_INSUFICIENTE_OT,
} from "@/lib/ot-consumo-stock";

/** Fila de `AuditLog` tal como la necesita el agrupador. */
export interface FilaAuditFaltante {
  accion: string;
  entidad_id: string;
  admin_nombre: string;
  detalle: string | null;
  created_at: Date | string;
}

/** Un hueco de inventario esperando conciliación. */
export interface FaltanteOT {
  productoId: string;
  sku: string;
  nombre: string;
  /** Unidades sin explicar, sumando todas las OT abiertas de este producto. */
  faltante: number;
  /** Órdenes de trabajo que lo provocaron, de la más reciente a la más vieja. */
  ordenes: {
    otId: string | null;
    otNumero: number | null;
    material: string | null;
    faltante: number;
    /** ISO, para que el componente cliente lo formatee con la zona del navegador. */
    ocurridoEl: string;
  }[];
  /** Cuándo se detectó el más reciente. ISO. */
  ultimoEl: string;
  /** Quién cerró esa OT. */
  detectadoPor: string;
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
    // Un detalle ilegible no puede esconder el faltante: se muestra igual, con
    // lo poco que se sepa. El hueco en el estante existe de todas formas.
    return {};
  }
}

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor : null;
}

function entero(valor: unknown): number | null {
  return typeof valor === "number" && Number.isFinite(valor) ? valor : null;
}

/**
 * Faltantes que siguen ABIERTOS, agrupados por producto y ordenados por el más
 * reciente primero.
 *
 * `filas` puede venir en cualquier orden: acá se ordena por fecha.
 */
export function faltantesAbiertos(filas: FilaAuditFaltante[]): FaltanteOT[] {
  // Hasta cuándo está conciliado cada producto. Todo lo anterior a esa marca ya
  // lo resolvió una persona.
  const conciliadoHasta = new Map<string, number>();
  for (const fila of filas) {
    if (fila.accion !== ACCION_FALTANTE_OT_CONCILIADO) continue;
    const ms = aMs(fila.created_at);
    if (ms > (conciliadoHasta.get(fila.entidad_id) ?? 0)) {
      conciliadoHasta.set(fila.entidad_id, ms);
    }
  }

  const porProducto = new Map<string, FaltanteOT>();

  for (const fila of filas) {
    if (fila.accion !== ACCION_STOCK_INSUFICIENTE_OT) continue;

    const ms = aMs(fila.created_at);
    if (ms <= (conciliadoHasta.get(fila.entidad_id) ?? 0)) continue;

    const detalle = parsearDetalle(fila.detalle);
    // Sin cantidad legible el faltante suma 0, pero la fila igual se muestra:
    // esconder un hueco porque su payload se rompió sería lo peor de los dos
    // mundos.
    const cantidad = entero(detalle.faltante) ?? 0;
    const ocurridoEl = new Date(ms).toISOString();

    const previo = porProducto.get(fila.entidad_id);
    if (previo) {
      previo.faltante += cantidad;
      previo.ordenes.push({
        otId: texto(detalle.ot_id),
        otNumero: entero(detalle.ot_numero),
        material: texto(detalle.material),
        faltante: cantidad,
        ocurridoEl,
      });
      if (ms > aMs(previo.ultimoEl)) {
        previo.ultimoEl = ocurridoEl;
        previo.detectadoPor = fila.admin_nombre;
      }
      continue;
    }

    porProducto.set(fila.entidad_id, {
      productoId: fila.entidad_id,
      sku: texto(detalle.sku) ?? "—",
      nombre: texto(detalle.nombre) ?? "Producto sin identificar",
      faltante: cantidad,
      ordenes: [
        {
          otId: texto(detalle.ot_id),
          otNumero: entero(detalle.ot_numero),
          material: texto(detalle.material),
          faltante: cantidad,
          ocurridoEl,
        },
      ],
      ultimoEl: ocurridoEl,
      detectadoPor: fila.admin_nombre,
    });
  }

  return [...porProducto.values()]
    .map((faltante) => ({
      ...faltante,
      ordenes: [...faltante.ordenes].sort((a, b) => aMs(b.ocurridoEl) - aMs(a.ocurridoEl)),
    }))
    .sort((a, b) => aMs(b.ultimoEl) - aMs(a.ultimoEl));
}
