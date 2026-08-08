/**
 * Cuentas cuyo `costo_mensual` quedó desalineado de lo que realmente cobran.
 *
 * EL AGUJERO QUE TAPA ESTE MÓDULO
 * `Cuenta.costo_mensual` es el precio de siempre —el override legacy anterior al
 * catálogo— y hoy dice $15.000 en 184 cuentas a las que la contratación de
 * ABONO_BASE les cobra $20.000. Hoy no se cobra mal: mientras la contratación
 * esté vigente, `conceptosDeCuenta` factura el precio del catálogo y el campo
 * viejo ni se mira.
 *
 * El problema es lo que pasa el día que esa contratación se cierre —una baja mal
 * hecha, una migración revertida, una cuenta que se pasa a otro servicio—: sin
 * contratación cobrable, el cálculo cae al camino legacy y la cuenta empieza a
 * facturarse a $15.000 SOLA, sin que nadie apriete nada y sin ninguna alerta.
 * $5.000 por cuenta y por mes que se pierden en silencio.
 *
 * Alinear el campo NO cambia un peso de lo que se cobra hoy: es sanear el número
 * de respaldo para que, si algún día vuelve a mandar, mande el correcto.
 *
 * PURO: sin I/O, sin Prisma, sin `new Date()`.
 *
 * SIN `import "server-only"`: vive en `src/lib/padron/`, que `scripts/` carga
 * bajo tsx.
 */

import { contratacionAplica, precioVigente, type ContratacionVigente, type ServicioCatalogo } from "@/lib/tarifario";

/** El tipo de servicio que representa el abono mensual de una cuenta. */
const TIPO_ABONO = "ABONO_BASE";

/** Una cuenta viva con su precio propio y lo que le cobra el abono contratado. */
export interface CuentaConAbono {
  cuenta_id: string;
  perfil_id: string;
  titular: string;
  ref: string;
  descripcion: string;
  /** `Cuenta.costo_mensual`. null = no tiene precio propio, usa la tarifa estándar. */
  costo: number | null;
  /** Lo que cobra la contratación de abono vigente. null = no tiene ninguna. */
  abonoContratado: number | null;
}

/** Una cuenta cuyo precio de respaldo no coincide con lo que se le cobra. */
export interface DesalineacionCosto {
  cuenta_id: string;
  perfil_id: string;
  titular: string;
  ref: string;
  descripcion: string;
  /** Lo que dice hoy `costo_mensual`. */
  costoActual: number;
  /** Lo que debería decir: lo que efectivamente cobra el abono. */
  costoAlineado: number;
}

export interface ResumenDesalineaciones {
  cuentas: number;
  titulares: number;
  /**
   * Cuánto se dejaría de cobrar POR MES si todas esas contrataciones se cerraran
   * y las cuentas cayeran a su precio de respaldo. Es la plata que hoy está
   * sostenida por una sola fila de `cuenta_servicios`.
   */
  riesgoMensual: number;
}

/**
 * Lo que cobra la contratación de abono vigente de una cuenta, o null si no
 * tiene ninguna.
 *
 * Precedencia idéntica a la del cálculo real (`conceptosDeCuenta`): el precio
 * pactado pisa al de lista, y una contratación sin precio resoluble —un servicio
 * "a cotizar"— es como si no estuviera, porque tampoco cobra.
 */
export function precioAbonoContratado(
  contrataciones: ContratacionVigente[],
  catalogo: Map<string, ServicioCatalogo>,
  al: Date,
): number | null {
  for (const contratacion of contrataciones) {
    if (!contratacionAplica(contratacion, al)) continue;

    const servicio = catalogo.get(contratacion.servicio_codigo);
    if (!servicio || servicio.tipo !== TIPO_ABONO || !servicio.facturable) continue;

    const precio = contratacion.precio_pactado ?? precioVigente(servicio.precios, al);
    if (precio !== null) return precio;
  }

  return null;
}

/**
 * Las cuentas cuyo `costo_mensual` no coincide con lo que les cobra el abono.
 *
 * DOS CASOS QUEDAN AFUERA A PROPÓSITO, y ninguno es un olvido:
 *
 *   · `costo === null` — la cuenta no tiene precio propio, así que si la
 *     contratación se cae hereda la tarifa estándar vigente. No hay número
 *     congelado que sanear.
 *   · `abonoContratado === null` — la cuenta no tiene abono contratado, así que
 *     `costo_mensual` ES lo que se le cobra. Está alineado por definición:
 *     "corregirlo" sería cambiarle el precio al cliente, que es otra operación y
 *     vive en la ficha de la cuenta.
 *
 * Ordenadas por diferencia descendente: primero donde más plata hay en juego.
 */
export function desalineacionesDeCosto(cuentas: CuentaConAbono[]): DesalineacionCosto[] {
  return cuentas
    .filter((c) => c.costo !== null && c.abonoContratado !== null && c.costo !== c.abonoContratado)
    .map((c) => ({
      cuenta_id: c.cuenta_id,
      perfil_id: c.perfil_id,
      titular: c.titular,
      ref: c.ref,
      descripcion: c.descripcion,
      costoActual: c.costo as number,
      costoAlineado: c.abonoContratado as number,
    }))
    .sort(
      (a, b) =>
        b.costoAlineado - b.costoActual - (a.costoAlineado - a.costoActual) ||
        a.ref.localeCompare(b.ref, "es"),
    );
}

/**
 * Los tres números del bloque de saneamiento.
 *
 * `riesgoMensual` suma SÓLO las diferencias a favor: una cuenta cuyo respaldo es
 * MÁS caro que lo que cobra hoy no es plata que se pierda, y restarla haría que
 * el número que resume el riesgo se achicara con cada anomalía nueva.
 */
export function resumirDesalineaciones(desalineaciones: DesalineacionCosto[]): ResumenDesalineaciones {
  return {
    cuentas: desalineaciones.length,
    titulares: new Set(desalineaciones.map((d) => d.perfil_id)).size,
    riesgoMensual: desalineaciones.reduce((a, d) => a + Math.max(0, d.costoAlineado - d.costoActual), 0),
  };
}
