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
 * peso hasta que alguien contrate algo, y cuando contrata un addon ese addon
 * SUMA sobre el abono: el abono sólo deja de ser el legacy cuando la cuenta
 * tiene su propio ABONO_BASE contratado.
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
  /**
   * Disponibilidad COMERCIAL: false = no se vende más. NO es una baja de los
   * contratos existentes — quien ya lo tiene contratado lo sigue pagando hasta
   * que se cierre su contratación (`vigente_hasta`). Por eso el cálculo lo
   * ignora y sólo `validarContratacion` lo mira.
   */
  activo: boolean;
  /** Dos servicios del mismo grupo no pueden estar vigentes a la vez. */
  grupo_exclusivo: string | null;
  /** Código de otro servicio que debe estar vigente para poder contratar éste. */
  requiere_codigo: string | null;
  /** false = se contrata de a uno (la app del titular, el abono de la cuenta). */
  permite_cantidad: boolean;
  precios: PrecioVigencia[];
  /**
   * Id de BD. Lo completa la capa de I/O para poder escribir
   * `PagoItem.servicio_id` / `FacturaItem.servicio_id`; el cálculo puro nunca
   * lo mira (por eso es opcional y los tests no lo pasan).
   */
  id?: string;
  /**
   * Campos COMERCIALES: los completa la capa de I/O y los consumen las
   * pantallas (catálogo del portal, ficha del servicio, CRUD del admin). El
   * cálculo del importe NO los mira — igual que `id`, viajan acá para que
   * exista un solo `Map<codigo, servicio>` en todo el sistema en vez de dos
   * estructuras que hay que mantener sincronizadas.
   *
   * Son opcionales porque los tests del cálculo no los necesitan. Ojo con
   * `contratable_online`: al leerlo como `!servicio.contratable_online` un
   * catálogo que no lo cargó deja de ofrecer TODO en el portal, que es el
   * default seguro (nunca se vende de más por un dato faltante).
   */
  contratable_online?: boolean;
  descripcion?: string | null;
  /** JSON plano con la ficha comercial. Ver `parseMetadataServicio`. */
  metadata?: string | null;
  orden?: number;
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
  /**
   * Cuenta PORTADORA (donde se cobra). Lo completa la capa de I/O; el cálculo
   * del importe no lo mira —`conceptosDeCuenta` ya recibe las contrataciones de
   * UNA cuenta— pero `validarContratacion` sí, para exigir que una expansión se
   * cobre donde está su prerequisito. Opcional para no obligar a los tests del
   * cálculo a inventar ids.
   */
  cuenta_id?: string;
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
 * Escalón de precio vigente a una fecha: el de mayor `vigente_desde` que sea
 * <= `al`. null si el servicio no tiene precio todavía (servicio "a cotizar",
 * o `al` anterior al primer escalón).
 */
export function escalonVigente(precios: PrecioVigencia[], al: Date): PrecioVigencia | null {
  let elegido: PrecioVigencia | null = null;
  for (const precio of precios) {
    if (precio.vigente_desde.getTime() > al.getTime()) continue;
    if (!elegido || precio.vigente_desde.getTime() > elegido.vigente_desde.getTime()) {
      elegido = precio;
    }
  }
  return elegido;
}

/** Monto del escalón vigente a una fecha. Ver `escalonVigente`. */
export function precioVigente(precios: PrecioVigencia[], al: Date): number | null {
  const escalon = escalonVigente(precios, al);
  return escalon ? escalon.monto : null;
}

/**
 * Tarifa estándar del abono cuando conviven las DOS fuentes de precio: el
 * catálogo nuevo (escalones de ABONO_BASE) y el panel de siempre
 * (`tarifas_historico`, lo que edita /admin/configuracion).
 *
 * Gana el que empezó a regir MÁS TARDE, con el catálogo desempatando. Es lo que
 * mantiene vivo el panel: el seed del catálogo copia el historial de tarifas
 * como escalones de ABONO_BASE, así que si el catálogo tuviera precedencia
 * incondicional una edición del admin nunca más movería el importe del cierre
 * (la pantalla mostraría un número y el cron cobraría otro). Con "el más
 * reciente manda", una suba programada del catálogo pisa a una tarifa vieja y
 * una edición posterior del admin vuelve a mandar.
 */
export function tarifaEstandarDeFuentes(
  delCatalogo: PrecioVigencia | null,
  delPanel: PrecioVigencia | null,
  fallback: number,
): number {
  if (!delCatalogo) return delPanel ? delPanel.monto : fallback;
  if (!delPanel) return delCatalogo.monto;
  return delPanel.vigente_desde.getTime() > delCatalogo.vigente_desde.getTime()
    ? delPanel.monto
    : delCatalogo.monto;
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
 *     resoluble → se devuelve un concepto por contratación aplicable. Y si
 *     entre ellas NO hay ninguna de tipo ABONO_BASE, se agrega ADEMÁS el
 *     concepto del abono de siempre (`costoMensual ?? tarifaEstandar`).
 *  2. Si no → UN concepto sintético con `costoMensual ?? tarifaEstandar`,
 *     es decir el comportamiento exacto de antes del catálogo.
 *
 * Por qué el camino 1 exige precio resoluble: un servicio "a cotizar"
 * (SP_ACCESOS, SP_FLOTA — sin precio de lista) contratado sobre una cuenta que
 * todavía no migró su abono al catálogo dejaría el importe en $0 y el cliente
 * dejaría de pagar el abono. Con esta condición, esa cuenta sigue en el camino
 * legacy hasta que tenga un concepto realmente cobrable.
 *
 * Por qué el camino 1 conserva el abono legacy: mientras las cuentas no estén
 * migradas al catálogo, su abono vive en `costo_mensual`/tarifa estándar y NO
 * en una contratación de ABONO_BASE. Si contratar un addon reemplazara la
 * lista de conceptos, el cliente que COMPRA algo pasaría a pagar sólo el addon
 * (menos que antes) y el abono desaparecería en silencio. El addon SUMA; el
 * concepto legacy se apaga recién cuando la cuenta tiene su ABONO_BASE
 * contratado, que es exactamente lo que hará la migración.
 *
 * Prerequisitos caídos: una contratación cuyo `requiere_codigo` ya no está
 * vigente (se dio de baja SmartPanics full pero quedó la expansión a 15
 * dispositivos) NO se cobra. `validarContratacion` sólo mira el alta; sin este
 * filtro la expansión huérfana se seguiría facturando para siempre.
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
  const codigosAplicables = new Set(aplicables.map((c) => c.servicio_codigo));

  const resueltas = aplicables.flatMap((contratacion) => {
    const servicio = catalogo.get(contratacion.servicio_codigo);
    // Servicio que ni siquiera está en el catálogo (borrado, o catálogo vacío
    // porque el SQL todavía no se aplicó): no se cobra ni se lista, pero
    // tampoco rompe el cálculo del resto.
    if (!servicio) return [];
    // Prerequisito caído: la expansión no sobrevive al servicio que amplía.
    if (servicio.requiere_codigo && !codigosAplicables.has(servicio.requiere_codigo)) return [];
    return [{ contratacion, servicio, precio: precioUnitario(contratacion, servicio, al) }];
  });

  const hayCobrable = resueltas.some((r) => r.servicio.facturable && r.precio !== null);
  if (!hayCobrable) {
    return [conceptoLegacy(costoMensual ?? tarifaEstandar)];
  }

  const conceptos = resueltas.map(({ contratacion, servicio, precio }) => {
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

  // Cuenta todavía no migrada (su abono no es una contratación): el addon suma
  // sobre el abono de siempre, no lo reemplaza.
  const tieneAbonoContratado = resueltas.some((r) => r.servicio.tipo === "ABONO_BASE");
  if (tieneAbonoContratado) return conceptos;
  return [conceptoLegacy(costoMensual ?? tarifaEstandar), ...conceptos];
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
 *  - el servicio tiene que existir y seguir comercializándose (`activo`);
 *  - la cantidad tiene que ser al menos 1, y mayor a 1 sólo si el servicio se
 *    vende por unidad (`permite_cantidad`);
 *  - no se puede duplicar un servicio ya vigente;
 *  - tampoco se puede pedir uno que ya tiene una solicitud PENDIENTE: la fila
 *    SOLICITADA todavía no cobra, pero ocupa el índice único parcial
 *    `cuenta_servicios_vigente_key` (su predicado es `estado <> 'CANCELADA'`),
 *    así que sin este chequeo la app diría OK y la base tiraría un 500;
 *  - exclusividad por `grupo_exclusivo` (SP_BASE vs SP_FULL);
 *  - prerequisito por `requiere_codigo` (SP_EXP_15 requiere SP_FULL vigente) y,
 *    cuando se conoce la cuenta portadora, en la MISMA instalación que él.
 */
export function validarContratacion(
  nueva: ContratacionVigente,
  vigentes: ContratacionVigente[],
  catalogo: Map<string, ServicioCatalogo>,
): ResultadoValidacion {
  const servicio = catalogo.get(nueva.servicio_codigo);
  if (!servicio) {
    return { ok: false, error: `El servicio ${nueva.servicio_codigo} no está en el catálogo.` };
  }

  if (!servicio.activo) {
    return { ok: false, error: `${servicio.nombre} ya no se comercializa.` };
  }

  if (nueva.cantidad < 1) {
    return { ok: false, error: "La cantidad tiene que ser al menos 1." };
  }

  if (nueva.cantidad > 1 && !servicio.permite_cantidad) {
    return { ok: false, error: `${servicio.nombre} se contrata de a uno.` };
  }

  // Vigentes reales al momento en que arranca la nueva contratación: las
  // canceladas y las que ya terminaron no bloquean nada.
  const enConflicto = vigentes.filter((c) => contratacionAplica(c, nueva.vigente_desde));

  if (enConflicto.some((c) => c.servicio_codigo === servicio.codigo)) {
    return { ok: false, error: `${servicio.nombre} ya está contratado y vigente.` };
  }

  const yaSolicitado = vigentes.some(
    (c) =>
      c.servicio_codigo === servicio.codigo && c.estado === "SOLICITADA" && c.vigente_hasta === null,
  );
  if (yaSolicitado) {
    return { ok: false, error: `Ya hay una solicitud pendiente de ${servicio.nombre}.` };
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
    const requerido = catalogo.get(servicio.requiere_codigo);
    const soportes = enConflicto.filter((c) => c.servicio_codigo === servicio.requiere_codigo);
    if (soportes.length === 0) {
      return {
        ok: false,
        error: `${servicio.nombre} requiere tener ${requerido?.nombre ?? servicio.requiere_codigo} vigente.`,
      };
    }

    // MISMA cuenta portadora, no sólo el mismo titular. `conceptosDeCuenta`
    // resuelve el prerequisito DENTRO de la cuenta que factura (es la única
    // lista de contrataciones que ve), así que una expansión registrada en otra
    // instalación del titular pasaría el alta y después no se cobraría nunca:
    // el cliente la vería "Activo" en el portal sin pagarla ni un mes. Con los
    // dos ámbitos siendo TITULAR el trigger de la base tampoco lo frena.
    const enLaMismaCuenta =
      nueva.cuenta_id === undefined ||
      soportes.some((c) => c.cuenta_id === undefined || c.cuenta_id === nueva.cuenta_id);
    if (!enLaMismaCuenta) {
      return {
        ok: false,
        error: `${servicio.nombre} se cobra en la misma instalación que ${requerido?.nombre ?? servicio.requiere_codigo}: contratalo ahí.`,
      };
    }
  }

  return { ok: true };
}
