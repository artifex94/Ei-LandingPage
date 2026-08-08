/**
 * De dónde sale la brecha: las cuentas que el portal cobra y Treinta no factura.
 *
 * LA RESTRICCIÓN QUE ORDENA TODO ESTE MÓDULO
 * El export de Treinta es de DEUDAS, no de facturación. El cliente que ya pagó
 * el mes NO aparece. Entonces la ausencia de un titular en Treinta no prueba que
 * no exista ni que no se le facture: la explicación más probable es que pagó.
 * Todo lo que sale de acá es una COTA SUPERIOR —un techo— de la plata mal
 * cobrada, nunca plata comprobadamente mal cobrada. El módulo no puede hacer que
 * eso se lea bien en pantalla, pero sí puede no producir un solo número que
 * invite a leerlo al revés: por eso las candidatas vienen con su evidencia
 * declarada y con el diagnóstico de qué señales sirven HOY y cuáles no.
 *
 * TRES SEÑALES INDEPENDIENTES, Y NINGUNA ALCANZA SOLA
 *   1. Treinta no le factura      — la más débil: puede haber pagado.
 *   2. SoftGuard la tiene caída   — la central es el sistema que sabe si el
 *                                   panel existe; sólo vale si la proyección
 *                                   está fresca.
 *   3. Hace meses que no paga     — sólo vale si hay historial de pagos.
 *
 * UNA SEÑAL QUE DA POSITIVA PARA TODOS NO ES EVIDENCIA. Si las 52 candidatas
 * cumplen la misma señal, esa señal no separa nada y marcarlas a todas sólo
 * infla la fuerza de la evidencia. Por eso cada señal se DIAGNOSTICA antes de
 * contarla (`DiagnosticoSenal`) y, si no discrimina, se descarta y se dice.
 *
 * PURO: sin I/O, sin Prisma. La fecha entra por parámetro.
 *
 * SIN `import "server-only"`: vive en `src/lib/padron/`, que
 * `scripts/auditar-padron.ts` carga bajo tsx.
 */

import { fechaAR, TZ_OFFSET_AR_MS } from "@/lib/fecha-ar";
import {
  diferenciasPorTitular,
  esCuentaDelPadron,
  esTitularDelPadron,
  esVinculoFirme,
  reconciliarBrecha,
  titularesSinVinculo,
} from "./informe";
import type { PeriodoAuditoria } from "./parseo-treinta";
import type { PropuestaVinculo, TitularBase } from "./tipos";

// ── Constantes con nombre ────────────────────────────────────────────────────

/**
 * El único `EstadoCuenta` que el cierre mensual factura.
 *
 * No es una convención de este módulo: `ejecutarCierreMensual` emite cuotas con
 * `where: { estado: "ACTIVA" }` (ver `src/lib/cron/cierre-mensual.ts`). Todo lo
 * que no esté ACTIVA existe en el padrón y NO se cobra — de ahí sale la sección
 * de subfacturación.
 */
export const ESTADO_QUE_COBRA = "ACTIVA";

/**
 * La cuenta que ya no existe para nadie: ni se monitorea, ni se cobra, ni es una
 * pérdida. Se descarta explícitamente y no por confiar en el `where` de quien
 * llama: sin este filtro, una lista de cuentas que incluyera las bajas
 * convertiría cada baja histórica en "plata que se está perdiendo".
 */
const ESTADO_DADA_DE_BAJA = "BAJA_DEFINITIVA";

/**
 * Cuántos días puede tener la proyección `sg_*` para poder usarla como prueba.
 *
 * La proyección la escribe el cron de SoftGuard (`syncCuentasWebApi`). Si hace
 * más de una semana que no corre, lo que dice es el estado de la central de la
 * semana pasada, y acusar a un cliente de estar desconectado con eso es
 * exactamente el error que este informe existe para no cometer.
 */
export const DIAS_PROYECCION_VIGENTE = 7;

/** Desde cuántos meses sin un pago PAGADO la cuenta se considera silenciosa. */
export const MESES_SIN_PAGAR = 3;

/**
 * Los dos valores que toma `Situacion` en la grilla del CRM de SoftGuard
 * (`fetchCuentasDealer`, `src/lib/softguard/api/crm.ts`), normalizados.
 *
 * Se compara contra INHABILITADA y no contra "distinto de habilitada" A
 * PROPÓSITO: `sg_situacion` es `null` en toda cuenta que nunca se sincronizó, y
 * con la regla invertida ese `null` acusaría de estar de baja a cuentas de las
 * que no sabemos absolutamente nada. Un valor que la central agregue mañana cae
 * del lado seguro: "no sé", no "está caída".
 */
const SITUACION_INHABILITADA = "inhabilitado";
const SITUACION_HABILITADA = "habilitado";

const MS_POR_DIA = 24 * 60 * 60 * 1000;

// ── Formas de entrada ────────────────────────────────────────────────────────

/**
 * Una cuenta viva del portal con todo lo que hace falta para juzgarla, ya
 * convertida a tipos planos (los `Decimal` de Prisma entran como `number`).
 */
export interface CuentaDelPadron {
  cuenta_id: string;
  softguard_ref: string;
  perfil_id: string;
  titular: string;
  descripcion: string;
  /** `EstadoCuenta` de Prisma tal cual. Sólo ACTIVA se cobra. */
  estado: string;
  /** Lo que el portal le cobra por mes, calculado con el catálogo de servicios. */
  importeMensual: number;

  // ── Proyección SoftGuard (señal 2) ──
  /** "Habilitado" / "Inhabilitado" / null si nunca se sincronizó. */
  sgSituacion: string | null;
  /** El panel no reporta su test periódico: la central lo da por caído. */
  sgEnFalloTst: boolean;
  sgFalloTstDesde: Date | null;
  /** Cuándo se escribió esta proyección. null = nunca. */
  sgSyncedAt: Date | null;

  // ── Cobros (señal 3) ──
  /** Período del último `Pago` en estado PAGADO. null = nunca pagó nada. */
  ultimoPagoPeriodo: PeriodoAuditoria | null;
}

/** Una cuenta ya clasificada: se sabe si Treinta factura o no a su titular. */
export interface CuentaEvaluable extends CuentaDelPadron {
  /** Ningún contacto de Treinta reclama a su titular, ni en firme ni como candidato. */
  ausenteEnTreinta: boolean;
}

// ── Formas de salida ─────────────────────────────────────────────────────────

/** Cuántas de las tres señales dieron positivas. Nunca es cero: la 1 las trae acá. */
export type FuerzaEvidencia = "FUERTE" | "MEDIA" | "DEBIL";

export interface SenalesCuenta {
  /** Señal 1: no la factura. */
  ausenteEnTreinta: boolean;
  /** Señal 2: la central la tiene caída. */
  softguardInactiva: boolean;
  /** Señal 3: hace meses que no paga. */
  sinPagosRecientes: boolean;
}

export interface CandidataBrecha {
  softguard_ref: string;
  titular: string;
  perfil_id: string;
  descripcion: string;
  importeMensual: number;
  senales: SenalesCuenta;
  fuerza: FuerzaEvidencia;
  /** Por qué se la considera (o no) inactiva en la central, en criollo. */
  detalleSoftguard: string;
  /** Meses desde el último pago PAGADO. null = nunca pagó nada en el portal. */
  mesesSinPagar: number | null;
}

/**
 * Si una señal aporta algo en ESTA corrida.
 *
 * Existe porque las tres señales tienen días malos por motivos distintos —la
 * proyección de SoftGuard puede estar vieja, el historial de pagos puede estar
 * vacío— y en los dos casos el síntoma es el mismo: la señal da igual para todas
 * las candidatas. Sin este diagnóstico, una señal rota se lee como una
 * acusación unánime.
 */
export interface DiagnosticoSenal {
  /** Cuántas candidatas la dieron positiva ANTES de decidir si vale. */
  positivas: number;
  evaluadas: number;
  /** ¿Suma a la fuerza de la evidencia? Si es false, se descarta. */
  vale: boolean;
  /** Por qué vale o por qué no. Va a pantalla tal cual. */
  motivo: string;
}

/** En qué relación está un titular del portal con el export de Treinta. */
export type ClaseBrecha = "FACTURADAS" | "RECLAMADAS" | "SIN_RASTRO";

export interface GrupoBrecha {
  clase: ClaseBrecha;
  titulares: number;
  cuentas: number;
  importeMensual: number;
}

/** Una cuenta que existe en el padrón y que el cierre mensual NO cobra. */
export interface CuentaNoCobrada {
  softguard_ref: string;
  perfil_id: string;
  titular: string;
  descripcion: string;
  /** `SUSPENDIDA_PAGO` o `EN_MANTENIMIENTO`. */
  estado: string;
  /** Lo que se cobraría si estuviera ACTIVA. */
  importeMensual: number;
  /** ¿La ref es del padrón real (`ESI-`)? Las semillas de prueba no son plata. */
  delPadron: boolean;
  /** Treinta le factura al titular en firme: ahí la plata se pierde seguro. */
  titularFacturadoEnTreinta: boolean;
}

/**
 * El reverso de la brecha: cuentas que existen y no se cobran.
 *
 * No es una curiosidad de estado: el cierre mensual sólo emite cuotas de cuentas
 * ACTIVA. Una cuenta SUSPENDIDA_PAGO o EN_MANTENIMIENTO sigue en el padrón, se
 * sigue monitoreando y no genera un peso. Si Treinta igual le factura a su
 * titular, la plata se está perdiendo del lado contrario al que mira todo el
 * resto de este informe.
 */
export interface InformeSubfacturacion {
  cuentas: CuentaNoCobrada[];
  /** Σ de lo que no se emite por mes, incluidas las cuentas de prueba. */
  importeMensual: number;
  /** Sólo las del padrón real: la cifra que se puede llevar a una reunión. */
  cuentasDelPadron: number;
  importeDelPadron: number;
  /** Cuántas tienen a su titular facturado en Treinta en firme. */
  conTitularEnTreinta: number;
}

export interface InformeBrecha {
  /** Las tres cifras del encuadre, recalculadas con `reconciliarBrecha`. */
  cuentasPortal: number;
  cuentasTreinta: number;
  diferencia: number;
  /** Σ de los tres grupos: lo que el portal cobra por mes del padrón real. */
  importeCobrado: number;
  /** Los tres grupos, siempre los tres y en este orden. */
  grupos: GrupoBrecha[];
  /** Titulares facturados a los que no les cuadra la cantidad — van a Diferencias. */
  titularesQueNoCuadran: number;
  cuentasQueNoCuadran: number;
  /** Las cuentas sospechosas, de mayor a menor plata en riesgo. */
  candidatas: CandidataBrecha[];
  /** Σ importe de las candidatas. Es el TECHO, no la brecha comprobada. */
  techoMensual: number;
  senalSoftguard: DiagnosticoSenal;
  senalPagos: DiagnosticoSenal;
  subfacturacion: InformeSubfacturacion;
}

// ── Señal 2: SoftGuard ───────────────────────────────────────────────────────

function normalizarSituacion(situacion: string | null): string {
  return (situacion ?? "").trim().toLowerCase();
}

/** ¿La proyección `sg_*` es lo bastante nueva como para poder apoyarse en ella? */
export function proyeccionVigente(sgSyncedAt: Date | null, ahora: Date): boolean {
  if (!sgSyncedAt) return false;
  const dias = (ahora.getTime() - sgSyncedAt.getTime()) / MS_POR_DIA;
  return dias >= 0 && dias <= DIAS_PROYECCION_VIGENTE;
}

/** Días enteros desde la última sincronización. null si nunca se sincronizó. */
function diasDesdeSync(sgSyncedAt: Date | null, ahora: Date): number | null {
  if (!sgSyncedAt) return null;
  return Math.max(0, Math.floor((ahora.getTime() - sgSyncedAt.getTime()) / MS_POR_DIA));
}

/**
 * Qué dice la central de esta cuenta, escrito para que se pueda leer sin saber
 * qué es una proyección.
 *
 * Las frases se arman acá y no en `presentacion.ts` porque todas interpolan la
 * fecha de sincronización, que es un dato de ESTA evaluación y no un rótulo fijo
 * que se pueda tabular por estado.
 */
export function detalleDeSoftguard(cuenta: CuentaDelPadron, ahora: Date): string {
  const dias = diasDesdeSync(cuenta.sgSyncedAt, ahora);

  if (dias === null) {
    return "Esta cuenta nunca se sincronizó con SoftGuard: la central no dice nada de ella.";
  }

  if (!proyeccionVigente(cuenta.sgSyncedAt, ahora)) {
    return (
      `Lo último que trajo SoftGuard es del ${fechaAR(cuenta.sgSyncedAt!)} (hace ${dias} días): ` +
      "no dice cómo está la central hoy, así que esta señal no cuenta."
    );
  }

  const situacion = normalizarSituacion(cuenta.sgSituacion);

  if (situacion === SITUACION_INHABILITADA) {
    return `La central la tiene INHABILITADA (sincronizado el ${fechaAR(cuenta.sgSyncedAt!)}).`;
  }

  if (cuenta.sgEnFalloTst) {
    const desde = cuenta.sgFalloTstDesde ? ` desde el ${fechaAR(cuenta.sgFalloTstDesde)}` : "";
    return `El panel no reporta su test periódico${desde}: la central lo da por caído.`;
  }

  if (situacion === SITUACION_HABILITADA) {
    return `La central la tiene habilitada y reportando (sincronizado el ${fechaAR(cuenta.sgSyncedAt!)}).`;
  }

  return (
    `La central no informa la situación de esta cuenta (sincronizado el ${fechaAR(cuenta.sgSyncedAt!)}): ` +
    "sin dato no se la puede dar por caída."
  );
}

/**
 * ¿La central la tiene caída?
 *
 * Dos criterios, los dos de la propia central y los dos condicionados a que la
 * proyección esté fresca: la situación INHABILITADA (la baja explícita) y el
 * fallo de test periódico (el panel dejó de reportar). El silencio del último
 * evento NO cuenta: una casa tranquila es una casa normal.
 */
function softguardInactiva(cuenta: CuentaDelPadron, ahora: Date): boolean {
  if (!proyeccionVigente(cuenta.sgSyncedAt, ahora)) return false;
  return normalizarSituacion(cuenta.sgSituacion) === SITUACION_INHABILITADA || cuenta.sgEnFalloTst;
}

// ── Señal 3: pagos ───────────────────────────────────────────────────────────

/** El período de calendario argentino al que pertenece un instante. */
function periodoAR(fecha: Date): PeriodoAuditoria {
  // Mismo truco que `src/lib/fecha-ar.ts`: se corre el instante a "wall clock"
  // de Argentina y se lee con getUTC*, así el resultado no depende del huso del
  // runtime (el server es UTC, la máquina de Rami no).
  const ar = new Date(fecha.getTime() - TZ_OFFSET_AR_MS);
  return { mes: ar.getUTCMonth() + 1, anio: ar.getUTCFullYear() };
}

/**
 * Meses desde el último pago acreditado. `null` = nunca pagó nada.
 *
 * Se cuenta sobre el PERÍODO del pago (mes/año) y no sobre `acreditado_en`: el
 * período es lo que dice qué mes quedó cubierto, y `acreditado_en` puede ser
 * null en pagos cargados a mano.
 */
export function mesesSinPagar(cuenta: CuentaDelPadron, ahora: Date): number | null {
  if (!cuenta.ultimoPagoPeriodo) return null;
  const hoy = periodoAR(ahora);
  const delta =
    (hoy.anio - cuenta.ultimoPagoPeriodo.anio) * 12 + (hoy.mes - cuenta.ultimoPagoPeriodo.mes);
  return Math.max(0, delta);
}

// ── Evaluación ───────────────────────────────────────────────────────────────

/**
 * Las tres señales EN CRUDO, antes de descartar las que no discriminan.
 *
 * "En crudo" importa: `sinPagosRecientes` da positiva para toda cuenta que nunca
 * pagó, y con el ciclo de cobros recién reseteado eso son todas. Quien decide si
 * esa positiva significa algo es `armarBrecha`, mirando el conjunto.
 */
export function evaluarSenales(cuenta: CuentaEvaluable, ahora: Date): SenalesCuenta {
  const meses = mesesSinPagar(cuenta, ahora);
  return {
    ausenteEnTreinta: cuenta.ausenteEnTreinta,
    softguardInactiva: softguardInactiva(cuenta, ahora),
    sinPagosRecientes: meses === null || meses >= MESES_SIN_PAGAR,
  };
}

/** Tres señales = FUERTE, dos = MEDIA, una = DÉBIL. */
export function fuerzaDeEvidencia(senales: SenalesCuenta): FuerzaEvidencia {
  const positivas =
    Number(senales.ausenteEnTreinta) +
    Number(senales.softguardInactiva) +
    Number(senales.sinPagosRecientes);
  if (positivas >= 3) return "FUERTE";
  if (positivas === 2) return "MEDIA";
  return "DEBIL";
}

// ── Diagnóstico de las señales ───────────────────────────────────────────────

function diagnosticarSoftguard(
  crudas: { cuenta: CuentaEvaluable; senales: SenalesCuenta }[],
  ahora: Date,
): DiagnosticoSenal {
  const evaluadas = crudas.length;
  const positivas = crudas.filter((c) => c.senales.softguardInactiva).length;

  if (evaluadas === 0) {
    return { positivas, evaluadas, vale: false, motivo: "No hay ninguna cuenta sospechosa para mirar." };
  }

  const frescas = crudas.filter((c) => proyeccionVigente(c.cuenta.sgSyncedAt, ahora)).length;
  if (frescas === 0) {
    const ultima = crudas
      .map((c) => c.cuenta.sgSyncedAt)
      .filter((f): f is Date => f !== null)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    return {
      positivas,
      evaluadas,
      vale: false,
      motivo: ultima
        ? `La proyección de SoftGuard es del ${fechaAR(ultima)} (hace ${diasDesdeSync(ultima, ahora)} días) y ` +
          `se considera vencida a los ${DIAS_PROYECCION_VIGENTE}: no dice cómo está la central hoy. ` +
          "La señal no se cuenta hasta que vuelva a correr el sync."
        : "Ninguna de estas cuentas se sincronizó nunca con SoftGuard: la central no dice nada de ellas.",
    };
  }

  if (positivas === 0) {
    return {
      positivas,
      evaluadas,
      vale: false,
      motivo: `La central tiene habilitadas y reportando a las ${evaluadas} cuentas: no señala a ninguna.`,
    };
  }

  if (positivas === evaluadas) {
    return {
      positivas,
      evaluadas,
      vale: false,
      motivo:
        `La central da por caídas a las ${evaluadas}. Una señal que da positiva para todas no separa ` +
        "a ninguna del resto, así que no se cuenta como evidencia.",
    };
  }

  return {
    positivas,
    evaluadas,
    vale: true,
    motivo: `La central tiene inhabilitadas o sin reportar a ${positivas} de las ${evaluadas} cuentas.`,
  };
}

function diagnosticarPagos(
  crudas: { cuenta: CuentaEvaluable; senales: SenalesCuenta }[],
): DiagnosticoSenal {
  const evaluadas = crudas.length;
  const positivas = crudas.filter((c) => c.senales.sinPagosRecientes).length;

  if (evaluadas === 0) {
    return { positivas, evaluadas, vale: false, motivo: "No hay ninguna cuenta sospechosa para mirar." };
  }

  const conHistorial = crudas.filter((c) => c.cuenta.ultimoPagoPeriodo !== null).length;
  if (conHistorial === 0) {
    return {
      positivas,
      evaluadas,
      vale: false,
      motivo:
        `Ninguna de las ${evaluadas} cuentas tiene un pago acreditado en el portal, así que la señal da ` +
        "positiva para todas y no distingue nada. Va a servir cuando haya unos meses de cobros.",
    };
  }

  if (positivas === 0) {
    return {
      positivas,
      evaluadas,
      vale: false,
      motivo: `Las ${evaluadas} pagaron en los últimos ${MESES_SIN_PAGAR} meses: no señala a ninguna.`,
    };
  }

  if (positivas === evaluadas) {
    return {
      positivas,
      evaluadas,
      vale: false,
      motivo:
        `Las ${evaluadas} llevan ${MESES_SIN_PAGAR} meses o más sin pagar. Una señal que da positiva para ` +
        "todas no separa a ninguna del resto, así que no se cuenta como evidencia.",
    };
  }

  return {
    positivas,
    evaluadas,
    vale: true,
    motivo: `${positivas} de las ${evaluadas} llevan ${MESES_SIN_PAGAR} meses o más sin pagar.`,
  };
}

// ── Subfacturación ───────────────────────────────────────────────────────────

/**
 * Las cuentas que existen y el cierre mensual no cobra.
 *
 * `facturadosEnTreinta` son los `perfil_id` con vínculo FIRME: es lo único que
 * prueba que Treinta le factura al titular. Que no esté no prueba lo contrario
 * —el export es de deudas— y por eso el campo se llama
 * `titularFacturadoEnTreinta` y no `noFacturado`.
 */
export function armarSubfacturacion(
  cuentas: CuentaDelPadron[],
  facturadosEnTreinta: ReadonlySet<string>,
): InformeSubfacturacion {
  const noCobradas: CuentaNoCobrada[] = cuentas
    .filter((c) => c.estado !== ESTADO_QUE_COBRA && c.estado !== ESTADO_DADA_DE_BAJA)
    .map((c) => ({
      softguard_ref: c.softguard_ref,
      perfil_id: c.perfil_id,
      titular: c.titular,
      descripcion: c.descripcion,
      estado: c.estado,
      importeMensual: c.importeMensual,
      delPadron: esCuentaDelPadron(c.softguard_ref),
      titularFacturadoEnTreinta: facturadosEnTreinta.has(c.perfil_id),
    }))
    .sort(
      (a, b) =>
        Number(b.delPadron) - Number(a.delPadron) ||
        b.importeMensual - a.importeMensual ||
        a.softguard_ref.localeCompare(b.softguard_ref, "es"),
    );

  const delPadron = noCobradas.filter((c) => c.delPadron);

  return {
    cuentas: noCobradas,
    importeMensual: noCobradas.reduce((a, c) => a + c.importeMensual, 0),
    cuentasDelPadron: delPadron.length,
    importeDelPadron: delPadron.reduce((a, c) => a + c.importeMensual, 0),
    conTitularEnTreinta: noCobradas.filter((c) => c.titularFacturadoEnTreinta).length,
  };
}

// ── Armado ───────────────────────────────────────────────────────────────────

export interface EntradaBrecha {
  /** TODAS las cuentas vivas del portal, del padrón real y de fuera. */
  cuentas: CuentaDelPadron[];
  /** Padrón vivo COMPLETO: acá adentro se filtra a los clientes reales. */
  titulares: TitularBase[];
  /** Las propuestas con las decisiones humanas YA aplicadas. */
  propuestas: PropuestaVinculo[];
  /** Momento de referencia: decide si la proyección de SoftGuard sirve. */
  ahora: Date;
}

/**
 * Descompone lo que el portal cobra en los tres grupos que lo explican, y arma
 * la lista de candidatas con su evidencia.
 *
 * LOS TRES GRUPOS SE CLASIFICAN POR TITULAR, NO POR CUENTA, y no es un atajo:
 * Treinta dice cuántas cuentas tiene un cliente, nunca cuáles. Repartir las
 * cuentas de un titular entre "la que Treinta factura" y "la que sobra" sería
 * inventar un dato que el archivo no trae. Por eso el desajuste de cantidad
 * dentro de un titular facturado se informa aparte (`cuentasQueNoCuadran`) y se
 * resuelve en la sección de Diferencias, que es la que sí sabe mirarlo.
 *
 * Y por eso mismo las candidatas salen SÓLO del tercer grupo: de un titular que
 * ningún contacto de Treinta reclama sí se puede nombrar cuenta por cuenta, que
 * es lo que hace falta para levantar el teléfono.
 */
export function armarBrecha(entrada: EntradaBrecha): InformeBrecha {
  const { cuentas, titulares, propuestas, ahora } = entrada;

  const delPadron = titulares.filter(esTitularDelPadron);
  const idsPadron = new Set(delPadron.map((t) => t.perfil_id));

  // Un vínculo firme sobre un titular del padrón es la única prueba positiva de
  // que Treinta le factura a ese cliente.
  const facturados = new Set(
    propuestas
      .filter((p) => esVinculoFirme(p) && idsPadron.has(p.elegido!.perfil_id))
      .map((p) => p.elegido!.perfil_id),
  );

  // Los sueltos y sus reclamantes salen de la MISMA función que alimenta la
  // sección "Clientes del portal que no aparecen en la planilla". Con dos
  // definiciones de "lo reclama un contacto", la pantalla mostraría dos listas
  // distintas del mismo conjunto y ninguna sería falsa.
  const sueltos = titularesSinVinculo(delPadron, propuestas);
  const reclamados = new Set(sueltos.filter((s) => s.reclamantes.length > 0).map((s) => s.titular.perfil_id));
  const sinRastro = new Set(sueltos.filter((s) => s.reclamantes.length === 0).map((s) => s.titular.perfil_id));

  const claseDe = (perfilId: string): ClaseBrecha | null => {
    if (facturados.has(perfilId)) return "FACTURADAS";
    if (reclamados.has(perfilId)) return "RECLAMADAS";
    if (sinRastro.has(perfilId)) return "SIN_RASTRO";
    return null;
  };

  // Los grupos cubren lo que el portal COBRA: cuentas ACTIVA de titulares del
  // padrón real. Lo que no se cobra tiene su propia sección y no puede sumar
  // acá sin inflar el techo con plata que nadie está facturando.
  const cobradas = cuentas.filter((c) => idsPadron.has(c.perfil_id) && c.estado === ESTADO_QUE_COBRA);

  const acumulado = new Map<ClaseBrecha, { titulares: Set<string>; cuentas: number; importeMensual: number }>([
    ["FACTURADAS", { titulares: new Set(), cuentas: 0, importeMensual: 0 }],
    ["RECLAMADAS", { titulares: new Set(), cuentas: 0, importeMensual: 0 }],
    ["SIN_RASTRO", { titulares: new Set(), cuentas: 0, importeMensual: 0 }],
  ]);

  for (const cuenta of cobradas) {
    const clase = claseDe(cuenta.perfil_id);
    if (!clase) continue;
    const grupo = acumulado.get(clase)!;
    grupo.titulares.add(cuenta.perfil_id);
    grupo.cuentas += 1;
    grupo.importeMensual += cuenta.importeMensual;
  }

  const grupos: GrupoBrecha[] = (["FACTURADAS", "RECLAMADAS", "SIN_RASTRO"] as const).map((clase) => {
    const grupo = acumulado.get(clase)!;
    return {
      clase,
      titulares: grupo.titulares.size,
      cuentas: grupo.cuentas,
      importeMensual: grupo.importeMensual,
    };
  });

  // ── Candidatas: el tercer grupo, cuenta por cuenta ──
  const crudas = cobradas
    .filter((c) => sinRastro.has(c.perfil_id))
    .map((cuenta) => {
      const evaluable: CuentaEvaluable = { ...cuenta, ausenteEnTreinta: true };
      return { cuenta: evaluable, senales: evaluarSenales(evaluable, ahora) };
    });

  const senalSoftguard = diagnosticarSoftguard(crudas, ahora);
  const senalPagos = diagnosticarPagos(crudas);

  const candidatas: CandidataBrecha[] = crudas
    .map(({ cuenta, senales }) => {
      // Una señal que no discrimina se APAGA, no se muestra atenuada: si
      // siguiera prendida sumaría a la fuerza de todas las filas por igual y
      // convertiría una lista de sospechas en una lista de condenas.
      const efectivas: SenalesCuenta = {
        ausenteEnTreinta: senales.ausenteEnTreinta,
        softguardInactiva: senalSoftguard.vale && senales.softguardInactiva,
        sinPagosRecientes: senalPagos.vale && senales.sinPagosRecientes,
      };

      return {
        softguard_ref: cuenta.softguard_ref,
        titular: cuenta.titular,
        perfil_id: cuenta.perfil_id,
        descripcion: cuenta.descripcion,
        importeMensual: cuenta.importeMensual,
        senales: efectivas,
        fuerza: fuerzaDeEvidencia(efectivas),
        detalleSoftguard: detalleDeSoftguard(cuenta, ahora),
        mesesSinPagar: mesesSinPagar(cuenta, ahora),
      };
    })
    .sort(
      (a, b) =>
        b.importeMensual - a.importeMensual ||
        a.titular.localeCompare(b.titular, "es") ||
        a.softguard_ref.localeCompare(b.softguard_ref, "es"),
    );

  const diferencias = diferenciasPorTitular(propuestas).filter(
    (d) => idsPadron.has(d.perfil_id) && d.discrepancia !== 0,
  );

  const brecha = reconciliarBrecha(delPadron, propuestas);

  return {
    cuentasPortal: brecha.cuentasPortal,
    cuentasTreinta: brecha.cuentasTreinta,
    diferencia: brecha.diferencia,
    importeCobrado: grupos.reduce((a, g) => a + g.importeMensual, 0),
    grupos,
    titularesQueNoCuadran: diferencias.length,
    cuentasQueNoCuadran: diferencias.reduce((a, d) => a + Math.abs(d.discrepancia), 0),
    candidatas,
    techoMensual: candidatas.reduce((a, c) => a + c.importeMensual, 0),
    senalSoftguard,
    senalPagos,
    subfacturacion: armarSubfacturacion(cuentas, facturados),
  };
}
