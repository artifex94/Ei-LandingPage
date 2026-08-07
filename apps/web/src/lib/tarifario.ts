/**
 * Tarifario — cálculo del importe mensual compuesto.
 *
 * Función pura: sin efectos, sin Prisma, sin React. La capa de I/O
 * (`src/lib/servicios/catalogo.ts`) arma las estructuras y este módulo decide
 * cuánto se cobra. Se usa desde el cron mensual y desde la generación de
 * borradores de factura, así ambos calculan con la MISMA regla y los importes
 * de `Pago` y `Factura` cuadran siempre.
 *
 * Modelo de precios:
 *   - abono base por CUENTA (cada instalación paga el suyo);
 *   - addons por TITULAR (SmartPanics: una app para todas las cuentas del
 *     cliente), registrados igual contra una cuenta "portadora".
 *
 * Precedencia CRÍTICA (ver `conceptosDeCuenta`): mientras una cuenta no tenga
 * contrataciones aplicables y cobrables, el importe es exactamente el de
 * siempre (`costo_mensual ?? tarifa estándar`). El catálogo NO cambia ni un
 * peso hasta que alguien contrate algo.
 */

/** Descripción histórica del abono. Se mantiene textual para que los ítems de factura previos al catálogo y los nuevos del camino legacy sean indistinguibles. */
export const DESCRIPCION_ABONO_LEGACY = "mantenimiento y servicio de alarma";

/** Sufijo de los conceptos incluidos/promocionales (facturable = false). */
export const SUFIJO_INCLUIDO = " (incluido)";

/** Sufijo de los conceptos sin precio de lista ni precio pactado. */
export const SUFIJO_A_COTIZAR = " (a cotizar)";

export type TipoServicioCodigo = "ABONO_BASE" | "ADDON" | "APP_MODULO";
export type AmbitoServicioCodigo = "CUENTA" | "TITULAR";

/** Un escalón del historial de precios de lista de un servicio. */
export interface PrecioVigencia {
  monto: number;
  vigente_desde: Date;
}

/** Servicio del catálogo comercial, tal como lo necesita el cálculo. */
export interface ServicioCatalogo {
  codigo: string;
  nombre: string;
  tipo: TipoServicioCodigo;
  ambito: AmbitoServicioCodigo;
  /** false = incluido/promocional: se lista pero suma $0. */
  facturable: boolean;
  /** Dos servicios del mismo grupo no pueden estar vigentes a la vez. */
  grupo_exclusivo: string | null;
  /** Código de otro servicio que debe estar vigente para poder contratar éste. */
  requiere_codigo: string | null;
  precios: PrecioVigencia[];
  /**
   * Id de BD. Lo completa la capa de I/O para poder escribir
   * `PagoItem.servicio_id` / `FacturaItem.servicio_id`; el cálculo puro nunca
   * lo mira (por eso es opcional y los tests no lo pasan).
   */
  id?: string;
}

/** Contratación de un servicio por parte de una cuenta portadora. */
export interface ContratacionVigente {
  servicio_codigo: string;
  cantidad: number;
  /** null = usa el precio vigente del catálogo. */
  precio_pactado: number | null;
  estado: string;
  vigente_desde: Date;
  /** null = sigue vigente. Con fecha, el límite es EXCLUSIVO. */
  vigente_hasta: Date | null;
}

/** Línea de cobro resultante. Alimenta `PagoItem` y `FacturaItem` sin transformar. */
export interface ConceptoFacturable {
  /** null en el concepto sintético del abono legacy. */
  servicio_codigo: string | null;
  descripcion: string;
  cantidad: number;
  precio_unit: number;
  subtotal: number;
}

export interface ParametrosConceptos {
  /** `Cuenta.costo_mensual` ya convertido a number (null = tarifa estándar). */
  costoMensual: number | null;
  /** Contrataciones de la cuenta portadora (ya filtradas por la capa de I/O o no). */
  contrataciones: ContratacionVigente[];
  catalogo: Map<string, ServicioCatalogo>;
  tarifaEstandar: number;
  /** Fecha a la que se resuelven vigencias y precios. */
  al: Date;
}

export type ResultadoValidacion = { ok: true } | { ok: false; error: string };

/** Redondeo a 2 decimales para plata en pesos (evita el 0.1 + 0.2 del punto flotante). */
function redondear2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Precio de lista vigente a una fecha: el escalón de mayor `vigente_desde`
 * que sea <= `al`. Devuelve null si el servicio no tiene precio todavía
 * (servicio "a cotizar", o `al` anterior al primer escalón).
 */
export function precioVigente(precios: PrecioVigencia[], al: Date): number | null {
  let elegido: PrecioVigencia | null = null;
  for (const precio of precios) {
    if (precio.vigente_desde.getTime() > al.getTime()) continue;
    if (!elegido || precio.vigente_desde.getTime() > elegido.vigente_desde.getTime()) {
      elegido = precio;
    }
  }
  return elegido ? elegido.monto : null;
}

/**
 * ¿La contratación está vigente y cobrable a la fecha `al`?
 * Sólo ACTIVA cobra: SOLICITADA todavía espera confirmación de un admin y
 * CANCELADA es historial. El intervalo es [vigente_desde, vigente_hasta).
 */
export function contratacionAplica(c: ContratacionVigente, al: Date): boolean {
  if (c.estado !== "ACTIVA") return false;
  if (c.vigente_desde.getTime() > al.getTime()) return false;
  if (c.vigente_hasta && c.vigente_hasta.getTime() <= al.getTime()) return false;
  return true;
}

/** Precio unitario de una contratación: lo pactado pisa siempre al catálogo. */
function precioUnitario(
  contratacion: ContratacionVigente,
  servicio: ServicioCatalogo,
  al: Date,
): number | null {
  if (contratacion.precio_pactado !== null) return contratacion.precio_pactado;
  return precioVigente(servicio.precios, al);
}

/**
 * Conceptos que se le cobran a una cuenta en el período.
 *
 * PRECEDENCIA (el corazón de la retrocompatibilidad):
 *
 *  1. Si hay al menos una contratación aplicable, facturable y CON precio
 *     resoluble → se devuelve un concepto por contratación aplicable.
 *  2. Si no → UN concepto sintético con `costoMensual ?? tarifaEstandar`,
 *     es decir el comportamiento exacto de antes del catálogo.
 *
 * Por qué el camino 1 exige precio resoluble: un servicio "a cotizar"
 * (SP_ACCESOS, SP_FLOTA — sin precio de lista) contratado sobre una cuenta que
 * todavía no migró su abono al catálogo dejaría el importe en $0 y el cliente
 * dejaría de pagar el abono. Con esta condición, esa cuenta sigue en el camino
 * legacy hasta que tenga un concepto realmente cobrable.
 *
 * Decisión sobre los NO facturables (incluidos/promocionales): se LISTAN con
 * precio_unit 0 y subtotal 0, no se omiten. El cliente ve en su detalle de
 * pago qué tiene contratado aunque no lo pague, y así `precio_unit * cantidad
 * === subtotal` sigue valiendo en cada línea (requisito de la factura). Lo
 * mismo para los "a cotizar" que conviven con conceptos cobrables: se listan
 * en 0 y se marcan, para que nadie los facture a dedo sin haberlos cotizado.
 */
export function conceptosDeCuenta({
  costoMensual,
  contrataciones,
  catalogo,
  tarifaEstandar,
  al,
}: ParametrosConceptos): ConceptoFacturable[] {
  const aplicables = contrataciones.filter((c) => contratacionAplica(c, al));

  const resueltas = aplicables.flatMap((contratacion) => {
    const servicio = catalogo.get(contratacion.servicio_codigo);
    // Servicio fuera del catálogo activo (dado de baja comercialmente): no se
    // cobra ni se lista, pero tampoco rompe el cálculo del resto.
    if (!servicio) return [];
    return [{ contratacion, servicio, precio: precioUnitario(contratacion, servicio, al) }];
  });

  const hayCobrable = resueltas.some((r) => r.servicio.facturable && r.precio !== null);
  if (!hayCobrable) {
    return [conceptoLegacy(costoMensual ?? tarifaEstandar)];
  }

  return resueltas.map(({ contratacion, servicio, precio }) => {
    const precioUnit = servicio.facturable && precio !== null ? redondear2(precio) : 0;
    const sufijo = !servicio.facturable
      ? SUFIJO_INCLUIDO
      : precio === null
        ? SUFIJO_A_COTIZAR
        : "";

    return {
      servicio_codigo: servicio.codigo,
      descripcion: `${servicio.nombre}${sufijo}`,
      cantidad: contratacion.cantidad,
      precio_unit: precioUnit,
      subtotal: redondear2(precioUnit * contratacion.cantidad),
    };
  });
}

/** Concepto sintético del abono de siempre (cuenta sin contrataciones cobrables). */
function conceptoLegacy(monto: number): ConceptoFacturable {
  const precio = redondear2(monto);
  return {
    servicio_codigo: null,
    descripcion: DESCRIPCION_ABONO_LEGACY,
    cantidad: 1,
    precio_unit: precio,
    subtotal: precio,
  };
}

/** Importe mensual = suma de los subtotales de los conceptos. */
export function importeMensual(conceptos: ConceptoFacturable[]): number {
  return redondear2(conceptos.reduce((acc, c) => acc + c.subtotal, 0));
}

/**
 * Valida el alta de una contratación contra las que ya están vigentes.
 *
 * `vigentes` es la lista YA ARMADA por el caller, y su alcance depende del
 * ámbito del servicio: para uno de ámbito TITULAR hay que pasar las
 * contrataciones de TODAS las cuentas del titular (SmartPanics es una sola app
 * por cliente); para uno de ámbito CUENTA, solo las de esa cuenta.
 *
 * Reglas:
 *  - el servicio tiene que existir en el catálogo activo;
 *  - no se puede duplicar un servicio ya vigente (es la misma regla del índice
 *    único parcial `cuenta_servicios_vigente_key`);
 *  - exclusividad por `grupo_exclusivo` (SP_BASE vs SP_FULL);
 *  - prerequisito por `requiere_codigo` (SP_EXP_15 requiere SP_FULL vigente).
 */
export function validarContratacion(
  nueva: ContratacionVigente,
  vigentes: ContratacionVigente[],
  catalogo: Map<string, ServicioCatalogo>,
): ResultadoValidacion {
  const servicio = catalogo.get(nueva.servicio_codigo);
  if (!servicio) {
    return { ok: false, error: `El servicio ${nueva.servicio_codigo} no está en el catálogo activo.` };
  }

  if (nueva.cantidad < 1) {
    return { ok: false, error: "La cantidad tiene que ser al menos 1." };
  }

  // Vigentes reales al momento en que arranca la nueva contratación: las
  // canceladas y las que ya terminaron no bloquean nada.
  const enConflicto = vigentes.filter((c) => contratacionAplica(c, nueva.vigente_desde));

  if (enConflicto.some((c) => c.servicio_codigo === servicio.codigo)) {
    return { ok: false, error: `${servicio.nombre} ya está contratado y vigente.` };
  }

  if (servicio.grupo_exclusivo) {
    const choque = enConflicto.find((c) => {
      const otro = catalogo.get(c.servicio_codigo);
      return otro && otro.codigo !== servicio.codigo && otro.grupo_exclusivo === servicio.grupo_exclusivo;
    });
    if (choque) {
      const otro = catalogo.get(choque.servicio_codigo);
      return {
        ok: false,
        error: `${servicio.nombre} no puede convivir con ${otro?.nombre ?? choque.servicio_codigo}: hay que dar de baja el anterior primero.`,
      };
    }
  }

  if (servicio.requiere_codigo) {
    const tienePrerequisito = enConflicto.some((c) => c.servicio_codigo === servicio.requiere_codigo);
    if (!tienePrerequisito) {
      const requerido = catalogo.get(servicio.requiere_codigo);
      return {
        ok: false,
        error: `${servicio.nombre} requiere tener ${requerido?.nombre ?? servicio.requiere_codigo} vigente.`,
      };
    }
  }

  return { ok: true };
}
