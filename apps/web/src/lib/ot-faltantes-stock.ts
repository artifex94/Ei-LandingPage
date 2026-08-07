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
 *
 * ── UNA FILA POR OT, LA ÚLTIMA ─────────────────────────────────────────────
 * La conciliación de stock puede correr VARIAS veces sobre la misma OT (se
 * cerró, y después el técnico agregó o quitó una línea). Cada corrida escribe
 * el saldo VIGENTE de esa OT, no un incremento: si la #100 debe 3 sensores y se
 * reconcilia tres veces sin que entre mercadería, hay tres filas que dicen 3 y
 * el hueco real sigue siendo 3. Por eso acá se agrupa por (producto, OT) y sólo
 * sobrevive la fila MÁS RECIENTE de cada par. Sumar todas las filas mostraba 9
 * unidades sin explicar, que es el número con el que el operador después hace
 * el ajuste de inventario.
 *
 * Una fila `STOCK_FALTANTE_OT_CUBIERTO` es la última palabra de esa OT en el
 * otro sentido: ya no debe nada, y su hueco desaparece del panel sin que nadie
 * tenga que escribir una nota.
 */

import {
  ACCION_FALTANTE_OT_CONCILIADO,
  ACCION_FALTANTE_OT_CUBIERTO,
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
    /**
     * Por qué el depósito no se pudo mover, cuando la causa no fue "no había
     * suficiente". Es lo que explica un faltante que se repite en cada visita.
     */
    bloqueo: string | null;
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

/** Último estado conocido de un par (producto, OT). */
interface EstadoDeOT {
  productoId: string;
  otId: string | null;
  otNumero: number | null;
  material: string | null;
  bloqueo: string | null;
  faltante: number;
  cubierto: boolean;
  sku: string | null;
  nombre: string | null;
  quien: string;
  ms: number;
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

  // Último estado por par (producto, OT). Una fila sin `ot_id` legible no se
  // puede agrupar con nada: entra con clave propia para que el hueco se vea
  // igual (esconderlo porque su payload se rompió sería lo peor de los dos
  // mundos).
  const ultimoPorOT = new Map<string, EstadoDeOT>();

  filas.forEach((fila, indice) => {
    const esFaltante = fila.accion === ACCION_STOCK_INSUFICIENTE_OT;
    const esCubierto = fila.accion === ACCION_FALTANTE_OT_CUBIERTO;
    if (!esFaltante && !esCubierto) return;

    const ms = aMs(fila.created_at);
    if (ms <= (conciliadoHasta.get(fila.entidad_id) ?? 0)) return;

    const detalle = parsearDetalle(fila.detalle);
    const otId = texto(detalle.ot_id);
    const clave = `${fila.entidad_id}::${otId ?? `sin-ot-${indice}`}`;

    const previo = ultimoPorOT.get(clave);
    if (previo && previo.ms >= ms) return;

    ultimoPorOT.set(clave, {
      productoId: fila.entidad_id,
      otId,
      otNumero: entero(detalle.ot_numero),
      material: texto(detalle.material),
      bloqueo: texto(detalle.bloqueo),
      // Sin cantidad legible el faltante suma 0, pero la fila igual se muestra.
      faltante: entero(detalle.faltante) ?? 0,
      cubierto: esCubierto,
      sku: texto(detalle.sku),
      nombre: texto(detalle.nombre),
      quien: fila.admin_nombre,
      ms,
    });
  });

  const porProducto = new Map<string, FaltanteOT>();

  // De la más vieja a la más nueva: así el último `set` de sku/nombre/detector
  // es siempre el del faltante más reciente del producto.
  const abiertos = [...ultimoPorOT.values()]
    .filter((estado) => !estado.cubierto)
    .sort((a, b) => a.ms - b.ms);

  for (const estado of abiertos) {
    const ocurridoEl = new Date(estado.ms).toISOString();
    const orden = {
      otId: estado.otId,
      otNumero: estado.otNumero,
      material: estado.material,
      faltante: estado.faltante,
      bloqueo: estado.bloqueo,
      ocurridoEl,
    };

    const previo = porProducto.get(estado.productoId);
    if (previo) {
      previo.faltante += estado.faltante;
      previo.ordenes.push(orden);
      previo.sku = estado.sku ?? previo.sku;
      previo.nombre = estado.nombre ?? previo.nombre;
      previo.ultimoEl = ocurridoEl;
      previo.detectadoPor = estado.quien;
      continue;
    }

    porProducto.set(estado.productoId, {
      productoId: estado.productoId,
      sku: estado.sku ?? "—",
      nombre: estado.nombre ?? "Producto sin identificar",
      faltante: estado.faltante,
      ordenes: [orden],
      ultimoEl: ocurridoEl,
      detectadoPor: estado.quien,
    });
  }

  return [...porProducto.values()]
    .map((faltante) => ({
      ...faltante,
      ordenes: [...faltante.ordenes].sort((a, b) => aMs(b.ocurridoEl) - aMs(a.ocurridoEl)),
    }))
    .sort((a, b) => aMs(b.ultimoEl) - aMs(a.ultimoEl));
}
