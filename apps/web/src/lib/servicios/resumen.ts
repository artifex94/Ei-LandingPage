/**
 * Resumen de servicios contratados — lógica PURA (sin Prisma, sin React).
 *
 * Traduce lo que calcula `src/lib/tarifario.ts` (una lista plana de conceptos
 * cobrables por cuenta) a la forma en que un cliente piensa su relación con la
 * empresa: "mi app" (ámbito TITULAR, una sola para todas mis instalaciones) y
 * "mis instalaciones" (ámbito CUENTA, una por cada domicilio).
 *
 * Regla de oro: el importe NO se recalcula acá. Cada línea sale de
 * `conceptosDeCuenta`, la MISMA función que usa el cierre mensual y la
 * generación de borradores de factura. Este módulo sólo agrupa y suma lo que
 * ya decidió el tarifario, así que el total de /portal/servicios no puede
 * discrepar del importe que aparece en /portal/pagos.
 *
 * La contrapartida es que las líneas de ámbito TITULAR se muestran fuera de su
 * cuenta portadora: en la base la contratación de SmartPanics cuelga de UNA
 * cuenta (donde se cobra), pero al cliente se le presenta como algo suyo, no de
 * su casa ni de su local. `cuentaId`/`cuentaDescripcion` se conservan en la
 * línea para que el back office pueda decir dónde está registrada.
 */

import {
  conceptosDeCuenta,
  contratacionAplica,
  importeMensual,
  precioVigente,
  validarContratacion,
  type AmbitoServicioCodigo,
  type ConceptoFacturable,
  type ContratacionVigente,
  type ServicioCatalogo,
} from "@/lib/tarifario";

// ── Entrada ─────────────────────────────────────────────────────────────────

export interface CuentaParaResumen {
  id: string;
  descripcion: string;
  /** `Cuenta.costo_mensual` ya convertido a number (null = tarifa estándar). */
  costoMensual: number | null;
  /** Contrataciones registradas contra esta cuenta (de cualquier ámbito). */
  contrataciones: ContratacionVigente[];
}

export interface ParametrosResumen {
  cuentas: CuentaParaResumen[];
  catalogo: Map<string, ServicioCatalogo>;
  tarifaEstandar: number;
  al: Date;
}

// ── Salida ──────────────────────────────────────────────────────────────────

export interface LineaResumen extends ConceptoFacturable {
  /** El concepto sintético del abono legacy (sin servicio) es de ámbito CUENTA. */
  ambito: AmbitoServicioCodigo;
  cuentaId: string;
  cuentaDescripcion: string;
  /** Servicio sin precio de lista ni precio pactado: se muestra "A cotizar". */
  aCotizar: boolean;
  /** Servicio no facturable: se lista pero suma $0. */
  incluido: boolean;
}

export interface ResumenCuenta {
  id: string;
  descripcion: string;
  /** Sólo las líneas de ámbito CUENTA (abono base o legacy + adicionales de la instalación). */
  lineas: LineaResumen[];
  subtotal: number;
}

export interface ResumenTitular {
  /** Líneas de ámbito TITULAR: valen para todas las cuentas del cliente. */
  lineasTitular: LineaResumen[];
  subtotalTitular: number;
  cuentas: ResumenCuenta[];
  total: number;
}

/**
 * Arma el resumen agrupado por ámbito de todas las cuentas de un titular.
 *
 * `total` es exactamente la suma de `importeMensual(conceptosDeCuenta(...))` de
 * cada cuenta: la partición por ámbito reordena las líneas, no las modifica.
 */
export function resumirServiciosDelTitular({
  cuentas,
  catalogo,
  tarifaEstandar,
  al,
}: ParametrosResumen): ResumenTitular {
  const lineasTitular: LineaResumen[] = [];
  const resumenCuentas: ResumenCuenta[] = [];

  for (const cuenta of cuentas) {
    const conceptos = conceptosDeCuenta({
      costoMensual: cuenta.costoMensual,
      contrataciones: cuenta.contrataciones,
      catalogo,
      tarifaEstandar,
      al,
    });

    const lineasDeCuenta: LineaResumen[] = [];

    for (const concepto of conceptos) {
      const linea = aLinea(concepto, cuenta, catalogo, al);
      if (linea.ambito === "TITULAR") lineasTitular.push(linea);
      else lineasDeCuenta.push(linea);
    }

    resumenCuentas.push({
      id: cuenta.id,
      descripcion: cuenta.descripcion,
      lineas: lineasDeCuenta,
      subtotal: importeMensual(lineasDeCuenta),
    });
  }

  const subtotalTitular = importeMensual(lineasTitular);
  const total = importeMensual([
    ...lineasTitular,
    ...resumenCuentas.flatMap((c) => c.lineas),
  ]);

  return { lineasTitular, subtotalTitular, cuentas: resumenCuentas, total };
}

function aLinea(
  concepto: ConceptoFacturable,
  cuenta: CuentaParaResumen,
  catalogo: Map<string, ServicioCatalogo>,
  al: Date,
): LineaResumen {
  const servicio = concepto.servicio_codigo ? catalogo.get(concepto.servicio_codigo) : undefined;
  // Sin servicio (abono legacy) el concepto pertenece a la instalación.
  const ambito: AmbitoServicioCodigo = servicio?.ambito ?? "CUENTA";
  const contratacion = servicio
    ? cuenta.contrataciones.find((c) => c.servicio_codigo === servicio.codigo)
    : undefined;
  const tienePrecio = servicio
    ? contratacion?.precio_pactado != null || precioVigente(servicio.precios, al) !== null
    : true;

  return {
    ...concepto,
    ambito,
    cuentaId: cuenta.id,
    cuentaDescripcion: cuenta.descripcion,
    aCotizar: servicio ? servicio.facturable && !tienePrecio : false,
    incluido: servicio ? !servicio.facturable : false,
  };
}

// ── Catálogo ofrecible ──────────────────────────────────────────────────────

export interface OpcionContratable {
  servicio: ServicioCatalogo;
  /** Precio de lista vigente a la fecha. null = a cotizar. */
  precio: number | null;
  /** false = hay una regla que lo impide (ya lo tiene, choca, le falta el prerequisito). */
  disponible: boolean;
  /** Motivo del bloqueo, en dialecto cliente. null si está disponible. */
  motivo: string | null;
}

export interface ParametrosOpciones {
  catalogo: Map<string, ServicioCatalogo>;
  /** Contrataciones del ámbito correcto (todas las del titular para lo de ámbito TITULAR). */
  vigentes: ContratacionVigente[];
  al: Date;
  /** true = sólo los que el cliente puede pedir por su cuenta desde el portal. */
  soloOnline?: boolean;
  /**
   * Cuenta PORTADORA sobre la que se evalúa el alta. Sin ella no se puede
   * decidir si el prerequisito de una expansión está en la instalación correcta
   * (ver `validarContratacion`) y la lista ofrecería algo que después no se
   * cobra.
   */
  cuentaId?: string;
}

/**
 * Qué puede contratarse y qué no, con el porqué.
 *
 * Delega TODA la decisión en `validarContratacion` en vez de reimplementar
 * exclusividad y prerequisitos: si la pantalla usara sus propias reglas, la
 * lista ofrecida y lo que acepta el alta se desincronizarían al primer cambio
 * del catálogo, y el cliente tocaría "Contratar" para comerse un error.
 *
 * `contratable_online` NO es parte de `validarContratacion` (un admin puede dar
 * de alta cualquier servicio desde el back office); por eso se filtra acá con
 * `soloOnline`.
 */
export function opcionesContratables({
  catalogo,
  vigentes,
  al,
  soloOnline = false,
  cuentaId,
}: ParametrosOpciones): OpcionContratable[] {
  const opciones: OpcionContratable[] = [];

  for (const servicio of catalogo.values()) {
    if (!servicio.activo) continue;
    if (soloOnline && !servicio.contratable_online) continue;

    const resultado = validarContratacion(
      {
        cuenta_id: cuentaId,
        servicio_codigo: servicio.codigo,
        cantidad: 1,
        precio_pactado: null,
        estado: "ACTIVA",
        vigente_desde: al,
        vigente_hasta: null,
      },
      vigentes,
      catalogo,
    );

    opciones.push({
      servicio,
      precio: precioVigente(servicio.precios, al),
      disponible: resultado.ok,
      motivo: resultado.ok ? null : resultado.error,
    });
  }

  return opciones;
}

/**
 * En qué instalación hay que registrar un servicio de ámbito TITULAR.
 *
 * Da igual cuál sea mientras sea del titular y esté viva… salvo que el servicio
 * tenga prerequisito: una expansión tiene que cobrarse en la MISMA cuenta que
 * el servicio que amplía, porque `conceptosDeCuenta` resuelve el prerequisito
 * dentro de la cuenta que factura (ver `validarContratacion`). El cliente no
 * elige cuenta desde el portal, así que esta decisión la toma el servidor.
 *
 * Devuelve `porDefecto` cuando no hay prerequisito o cuando el prerequisito no
 * está vigente: en ese segundo caso el alta la va a rechazar
 * `validarContratacion` con el motivo correcto, no ésta.
 */
export function cuentaPortadoraSugerida({
  servicio,
  vigentes,
  porDefecto,
  al,
}: {
  servicio: ServicioCatalogo;
  /** Contrataciones de TODAS las cuentas vivas del titular. */
  vigentes: ContratacionVigente[];
  porDefecto: string | undefined;
  al: Date;
}): string | undefined {
  if (!servicio.requiere_codigo) return porDefecto;
  const soporte = vigentes.find(
    (c) =>
      c.servicio_codigo === servicio.requiere_codigo &&
      c.cuenta_id !== undefined &&
      contratacionAplica(c, al),
  );
  return soporte?.cuenta_id ?? porDefecto;
}

/**
 * Contrataciones que quedarían HUÉRFANAS al dar de baja `codigo`: las que lo
 * declaran como prerequisito y siguen vigentes.
 *
 * Existe porque `conceptosDeCuenta` deja de cobrar una expansión cuyo
 * prerequisito cayó (SP_EXP_15 sin SP_FULL), pero la fila sigue abierta en la
 * base: el cliente la ve "Activo" en el portal y no la paga, y nadie registró
 * la baja. La UI de baja usa esto para ofrecer cerrar las dos juntas.
 */
export function dependientesDe(
  codigo: string,
  vigentes: ContratacionVigente[],
  catalogo: Map<string, ServicioCatalogo>,
): ContratacionVigente[] {
  return vigentes.filter((c) => {
    if (c.estado === "CANCELADA" || c.vigente_hasta !== null) return false;
    const servicio = catalogo.get(c.servicio_codigo);
    return servicio?.requiere_codigo === codigo;
  });
}
