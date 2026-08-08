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
 *                                   está fresca Y el último sync trajo la
 *                                   cuenta.
 *   3. Hace meses que no paga     — sólo vale si el portal le viene emitiendo
 *                                   cuota desde hace esos meses.
 *
 * UNA SEÑAL QUE DA POSITIVA PARA TODOS NO ES EVIDENCIA. Si las 52 candidatas
 * cumplen la misma señal, esa señal no separa nada y marcarlas a todas sólo
 * infla la fuerza de la evidencia. Por eso cada señal se DIAGNOSTICA antes de
 * contarla (`DiagnosticoSenal`) y, si no discrimina, se descarta y se dice.
 *
 * "SIN DATO" NO ES "NO". La tercera cosa que cada señal tiene que poder decir
 * —además de sí y de no— es que de ESA cuenta no sabe nada. Un diagnóstico que
 * habla de las 52 candidatas cuando sólo pudo mirar 3 no es un resumen
 * optimista: es una afirmación falsa sobre 49 clientes. Por eso `evaluadas`
 * cuenta las que tienen dato y `sinDato` las que no, y cada candidata dice fila
 * por fila de cuáles señales tiene dato.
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
  type BrechaConciliada,
} from "./informe";
import { etiquetaPeriodo, type PeriodoAuditoria } from "./parseo-treinta";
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
 * Cuántos días tiene que llevar un panel sin reportar su test periódico para que
 * el silencio se pueda leer como "acá ya no hay instalación".
 *
 * NO es el umbral de `fallo-sostenido.ts` (`UMBRAL_FALLO_HORAS_DEFAULT`, 24 h) y
 * la diferencia está en la pregunta que contesta cada uno. Aquel decide cuándo
 * un fallo se convierte en TRABAJO —pasadas 24 h hay que mandar un técnico— y
 * por eso es corto. Éste decide cuándo el mismo fallo se puede leer como una
 * BAJA, que es la conclusión más cara de todo el informe. Una tormenta, un
 * router apagado o una fuente quemada tiran el test periódico durante horas: son
 * clientes a los que hay que ir a VISITAR, no a llamar para darlos de baja. Con
 * el booleano instantáneo, un corte de las tres de la mañana ponía al cliente en
 * la lista de llamados de esa misma mañana.
 */
export const DIAS_FALLO_TST_SOSTENIDO = 7;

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
  /** El teléfono del titular: la lista de candidatas se ejecuta llamando. */
  telefono: string | null;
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
  /**
   * Período de la PRIMERA cuota que el portal le emitió, en cualquier estado.
   * null = nunca se le emitió nada.
   *
   * Es lo que convierte "nunca pagó" en un dato con escala. Sin esto, el cliente
   * que se fue hace dos años y el que se dio de alta el mes pasado son la misma
   * fila: los dos tienen cero pagos acreditados.
   */
  primerPeriodoFacturado: PeriodoAuditoria | null;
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

/**
 * De qué señales se tiene dato para ESTA cuenta.
 *
 * Va por fila y no sólo por señal porque las dos preguntas son distintas: el
 * diagnóstico dice si la señal sirve para el conjunto, esto dice si sirve para
 * esta cuenta. Sin el corte por fila, una cuenta cuya proyección está vencida se
 * pinta "No · Caída en la central" —que se lee como "la central confirma que
 * está viva"— apenas otra cuenta de la lista tenga la proyección fresca.
 */
export interface DatosDeSenal {
  /** La central dice algo de esta cuenta hoy: proyección fresca y traída por el último sync. */
  softguard: boolean;
  /** El portal le emitió alguna cuota: hay contra qué medir si dejó de pagar. */
  pagos: boolean;
}

export interface CandidataBrecha {
  softguard_ref: string;
  titular: string;
  perfil_id: string;
  /** Del titular, para poder llamar sin salir de la pantalla. null = no cargado. */
  telefono: string | null;
  descripcion: string;
  importeMensual: number;
  senales: SenalesCuenta;
  /** De qué señales hay dato en esta fila. "Sin dato" no es "no". */
  datos: DatosDeSenal;
  /**
   * Cuántas candidatas tiene el MISMO titular, contándose a sí misma.
   *
   * La lista se cuenta en cuentas y se ejecuta en clientes: hay titulares con 7
   * cuentas seguidas y son UNA llamada, no siete.
   */
  cuentasDelTitular: number;
  fuerza: FuerzaEvidencia;
  /** Por qué se la considera (o no) inactiva en la central, en criollo. */
  detalleSoftguard: string;
  /** Qué se sabe de sus pagos, con la misma honestidad que `detalleSoftguard`. */
  detallePagos: string;
  /**
   * El último sync de la central NO trajo esta cuenta.
   *
   * Es un dato, no una señal: la grilla del CRM deja de listar a la cuenta que
   * dieron de baja, pero también a la que falló en esa corrida. El portal no
   * puede distinguir las dos cosas, así que lo dice y no lo cuenta.
   */
  sgDejoDeListarla: boolean;
}

/**
 * Si una señal aporta algo en ESTA corrida.
 *
 * Existe porque las tres señales tienen días malos por motivos distintos —la
 * proyección de SoftGuard puede estar vieja, el ciclo de cobros puede estar
 * recién arrancado— y en los dos casos el síntoma es el mismo: la señal da igual
 * para todas las candidatas de las que se sabe algo. Sin este diagnóstico, una
 * señal rota se lee como una acusación unánime.
 */
export interface DiagnosticoSenal {
  /** Cuántas de las que tienen dato la dieron positiva, antes de decidir si vale. */
  positivas: number;
  /**
   * De cuántas candidatas esta señal tiene dato HOY.
   *
   * No es el total de candidatas: las que no tienen dato no son negativas, son
   * desconocidas, y contarlas como evaluadas hace que el motivo afirme cosas
   * sobre cuentas que nadie miró.
   */
  evaluadas: number;
  /** Cuántas quedaron sin dato. `evaluadas + sinDato` = total de candidatas. */
  sinDato: number;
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
  /** Treinta le factura al titular en firme. Al TITULAR: nunca a esta cuenta. */
  titularFacturadoEnTreinta: boolean;
  /** Cuántas cuentas le factura Treinta al titular. 0 = no figura en la planilla. */
  cuentasEnTreinta: number;
  /** Cuántas cuentas del mismo titular SÍ cobra el portal. */
  cuentasCobradasDelTitular: number;
  /**
   * Cuántas cuentas le factura Treinta POR ENCIMA de las que el portal cobra.
   *
   * Es lo ÚNICO que convierte "esta cuenta no se cobra" en plata que se pierde.
   * Que el titular figure en Treinta no alcanza: la planilla dice cuántas
   * cuentas le factura, nunca cuáles (ver `armarBrecha`), así que un cliente de
   * 9 cuentas al que Treinta le factura 7 puede tener una suspendida y seguir
   * emitiendo 8 cuotas — no se pierde un peso. Con 0 acá no hay nada que
   * reclamar; con 1 o más, esa cantidad de cuotas se está facturando en Treinta
   * sin que el portal las cobre.
   */
  treintaFacturaDeMas: number;
}

/**
 * El reverso de la brecha: cuentas que existen y no se cobran.
 *
 * No es una curiosidad de estado: el cierre mensual sólo emite cuotas de cuentas
 * ACTIVA. Una cuenta SUSPENDIDA_PAGO o EN_MANTENIMIENTO sigue en el padrón, se
 * sigue monitoreando y no genera un peso. Si Treinta le factura al titular MÁS
 * cuentas de las que el portal le cobra, la plata se está perdiendo del lado
 * contrario al que mira todo el resto de este informe.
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
  /** Cuántas están en un titular al que Treinta le factura más de lo que el portal cobra. */
  conTreintaDeMas: number;
}

export interface InformeBrecha {
  /** Las tres cifras del encuadre, recalculadas con `reconciliarBrecha`. */
  cuentasPortal: number;
  cuentasTreinta: number;
  diferencia: number;
  /**
   * Cómo se rearma esa diferencia término a término.
   *
   * Va entera y no en tres números sueltos porque la sección se llama "de dónde
   * sale la diferencia" y los tres grupos NO la contestan: los grupos parten el
   * lado del portal, no el delta. Sin la descomposición, la pantalla publica un
   * +37 que no se puede rearmar con nada de lo que imprime.
   */
  reconciliacion: BrechaConciliada;
  /**
   * Las cuentas que el cierre mensual COBRA: exactamente lo que reparten los
   * tres grupos.
   *
   * No es `cuentasPortal`, y la diferencia importa: `cuentasPortal` cuenta TODAS
   * las cuentas vivas del padrón (también las suspendidas y las que están en
   * mantenimiento), porque es lo que se compara contra Treinta. Los grupos sólo
   * reparten las ACTIVA. Pegar el conteo de una población a la plata de la otra
   * deja un encabezado que afirma un total que las tarjetas de abajo no suman.
   */
  cuentasCobradas: number;
  /** Σ de los tres grupos: lo que el portal cobra por mes del padrón real. */
  importeCobrado: number;
  /** Los tres grupos, siempre los tres y en este orden. */
  grupos: GrupoBrecha[];
  /** Titulares facturados a los que no les cuadra la cantidad — van a Diferencias. */
  titularesQueNoCuadran: number;
  cuentasQueNoCuadran: number;
  /** Las cuentas sospechosas, de mayor a menor plata en riesgo. */
  candidatas: CandidataBrecha[];
  /** Cuántos CLIENTES distintos cubren esas candidatas: la lista se ejecuta llamando. */
  clientesCandidatos: number;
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
 * El sync más nuevo de TODO el padrón: cuándo fue la última vez que la central
 * contestó.
 *
 * `syncCuentasWebApi` calcula `const ahora = new Date()` UNA vez, antes del
 * bucle, y estampa ese mismo instante en cada cuenta que actualiza
 * (`src/lib/softguard/sync.ts`). Entonces todas las cuentas que entraron en una
 * corrida comparten el timestamp exacto y el máximo del padrón ES la fecha de la
 * última corrida.
 */
export function ultimoSyncDelPadron(cuentas: CuentaDelPadron[]): Date | null {
  let ultimo: Date | null = null;
  for (const cuenta of cuentas) {
    if (cuenta.sgSyncedAt && (!ultimo || cuenta.sgSyncedAt.getTime() > ultimo.getTime())) {
      ultimo = cuenta.sgSyncedAt;
    }
  }
  return ultimo;
}

/**
 * ¿El último sync dejó a esta cuenta atrás?
 *
 * `syncCuentasWebApi` sólo recorre las filas que devuelve `fetchCuentasDealer()`
 * —las cuentas VISIBLES en la grilla del CRM— y no tiene recorrido inverso: la
 * cuenta que la central dejó de listar conserva su `sg_synced_at` viejo para
 * siempre. Que la central deje de listarla es exactamente lo que pasa cuando la
 * dan de baja… y también lo que pasa cuando esa corrida falla sobre esa fila
 * (`errors++` en el `catch`). El portal no puede distinguir las dos cosas, así
 * que esto NO prende ninguna señal: apaga el dato (lo que la proyección diga es
 * de otra época) y se imprime para que alguien lo mire en SoftGuard.
 */
function dejoDeListarla(cuenta: CuentaDelPadron, ultimoSync: Date | null): boolean {
  if (!cuenta.sgSyncedAt || !ultimoSync) return false;
  return cuenta.sgSyncedAt.getTime() < ultimoSync.getTime();
}

/**
 * ¿La central dice algo de ESTA cuenta hoy?
 *
 * Dos condiciones y las dos son necesarias: que la proyección esté fresca y que
 * la haya traído la última corrida. Sin la segunda, una cuenta que desapareció
 * de la grilla hace tres días sigue mostrando el "Habilitado" que trajo la
 * corrida anterior, que es justo lo contrario de lo que pasó.
 */
function hayDatoDeLaCentral(cuenta: CuentaDelPadron, ahora: Date, ultimoSync: Date | null): boolean {
  if (dejoDeListarla(cuenta, ultimoSync)) return false;
  return proyeccionVigente(cuenta.sgSyncedAt, ahora);
}

/**
 * ¿El panel lleva sin reportar su test periódico lo suficiente como para que el
 * silencio signifique una baja?
 *
 * Sin fecha de inicio no se cuenta: `sg_en_fallo_tst` es el booleano de ESTE
 * instante y solo dice que el panel no reportó, no cuánto hace. Ver
 * `DIAS_FALLO_TST_SOSTENIDO` para por qué el umbral es más alto que el que manda
 * al técnico.
 */
function falloTstSostenido(cuenta: CuentaDelPadron, ahora: Date): boolean {
  if (!cuenta.sgEnFalloTst || !cuenta.sgFalloTstDesde) return false;
  const dias = (ahora.getTime() - cuenta.sgFalloTstDesde.getTime()) / MS_POR_DIA;
  return dias >= DIAS_FALLO_TST_SOSTENIDO;
}

/**
 * Qué dice la central de esta cuenta, escrito para que se pueda leer sin saber
 * qué es una proyección.
 *
 * Las frases se arman acá y no en `presentacion.ts` porque todas interpolan la
 * fecha de sincronización, que es un dato de ESTA evaluación y no un rótulo fijo
 * que se pueda tabular por estado.
 */
export function detalleDeSoftguard(
  cuenta: CuentaDelPadron,
  ahora: Date,
  ultimoSync: Date | null,
): string {
  const dias = diasDesdeSync(cuenta.sgSyncedAt, ahora);

  if (dias === null) {
    return "Esta cuenta nunca se sincronizó con SoftGuard: la central no dice nada de ella.";
  }

  if (dejoDeListarla(cuenta, ultimoSync)) {
    return (
      `El último sync con la central (${fechaAR(ultimoSync!)}) NO trajo esta cuenta: la grilla del CRM la ` +
      `listaba el ${fechaAR(cuenta.sgSyncedAt!)} y ya no. Puede ser que la hayan sacado de la línea —lo que ` +
      "pasa cuando se da de baja— o que esa corrida haya fallado sobre ella. Miralo en SoftGuard: el portal " +
      "no puede distinguir las dos cosas, así que esta señal no cuenta."
    );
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
    if (falloTstSostenido(cuenta, ahora)) {
      return (
        `El panel no reporta su test periódico desde el ${fechaAR(cuenta.sgFalloTstDesde!)}: pasó ` +
        `${DIAS_FALLO_TST_SOSTENIDO} días callado, así que la central lo da por caído.`
      );
    }
    const desde = cuenta.sgFalloTstDesde ? ` desde el ${fechaAR(cuenta.sgFalloTstDesde)}` : "";
    return (
      `El panel no reporta su test periódico${desde}, pero todavía no llega a ${DIAS_FALLO_TST_SOSTENIDO} ` +
      "días: eso es una falla técnica para ir a ver —un corte, un router, una fuente—, no una baja. Esta " +
      "señal no cuenta."
    );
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
 * Dos criterios, los dos de la propia central y los dos condicionados a que haya
 * dato de hoy: la situación INHABILITADA (la baja explícita) y el fallo de test
 * periódico SOSTENIDO (el panel dejó de reportar hace días, no hace horas). El
 * silencio del último evento NO cuenta: una casa tranquila es una casa normal.
 */
function softguardInactiva(cuenta: CuentaDelPadron, ahora: Date, ultimoSync: Date | null): boolean {
  if (!hayDatoDeLaCentral(cuenta, ahora, ultimoSync)) return false;
  return normalizarSituacion(cuenta.sgSituacion) === SITUACION_INHABILITADA || falloTstSostenido(cuenta, ahora);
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

/** Meses de calendario entre un período y el de `ahora`, nunca negativo. */
function mesesHasta(periodo: PeriodoAuditoria, ahora: Date): number {
  const hoy = periodoAR(ahora);
  return Math.max(0, (hoy.anio - periodo.anio) * 12 + (hoy.mes - periodo.mes));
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
  return mesesHasta(cuenta.ultimoPagoPeriodo, ahora);
}

/**
 * Cuántos meses lleva el portal sin cobrarle un peso a esta cuenta. `null` = el
 * portal nunca le emitió una cuota, así que no hay con qué medirlo.
 *
 * ES ESTA —y no `mesesSinPagar`— LA QUE DECIDE LA SEÑAL 3, y la diferencia es
 * la que separa a un cliente que se fue de uno que acaba de entrar. "Nunca pagó"
 * cubre dos poblaciones opuestas: el que dejó de pagar hace años y el que se dio
 * de alta el mes pasado y todavía tiene su primera cuota en PENDIENTE. Contando
 * desde la PRIMERA cuota emitida, el primero acumula meses y el segundo no, que
 * es exactamente la distinción que hace falta para levantar el teléfono.
 *
 * En un portal que recién arranca el ciclo de cobros esto da 0 para todos, y la
 * señal se apaga sola sin depender de ningún contador en cero.
 */
export function mesesSinCobrar(cuenta: CuentaDelPadron, ahora: Date): number | null {
  const desde = cuenta.ultimoPagoPeriodo ?? cuenta.primerPeriodoFacturado;
  if (!desde) return null;
  return mesesHasta(desde, ahora);
}

/**
 * Qué se sabe de los pagos de esta cuenta, con la misma honestidad que
 * `detalleDeSoftguard`.
 *
 * Vive acá y no en `presentacion.ts` por el mismo motivo que aquella: interpola
 * el período de la primera cuota, que es un dato de esta evaluación. Y existe
 * porque el rótulo tabulable —"Nunca registró un pago en el portal"— es cierto y
 * a la vez engañoso: dicho sin la antigüedad de la facturación, 52 filas
 * idénticas se leen como 52 clientes que nunca pagaron, cuando lo que pasa es
 * que el portal recién empezó a emitir cuotas.
 */
export function detalleDePagos(cuenta: CuentaDelPadron, ahora: Date): string {
  const meses = mesesSinPagar(cuenta, ahora);

  if (meses !== null) {
    if (meses <= 0) return "Pagó este mes.";
    if (meses === 1) return "Último pago: el mes pasado.";
    return `Último pago: hace ${meses} meses.`;
  }

  if (!cuenta.primerPeriodoFacturado) {
    return "El portal todavía no le emitió ninguna cuota: no hay con qué juzgar sus pagos.";
  }

  const desde = etiquetaPeriodo(cuenta.primerPeriodoFacturado);
  const emitiendo = mesesSinCobrar(cuenta, ahora)!;

  if (emitiendo < MESES_SIN_PAGAR) {
    return (
      `Nunca registró un pago, pero el portal le viene emitiendo cuota desde ${desde}: es muy pronto para ` +
      "leerlo como que dejó de pagar."
    );
  }

  return `Nunca registró un pago y el portal le viene emitiendo cuota desde ${desde} (${emitiendo} meses).`;
}

// ── Evaluación ───────────────────────────────────────────────────────────────

/**
 * Las tres señales EN CRUDO, antes de descartar las que no discriminan.
 *
 * "En crudo" importa: cada señal se prende con lo que ella sabe, y quien decide
 * si esa positiva significa algo es `armarBrecha`, mirando el conjunto. Lo que
 * NO pasa acá es que la falta de dato se cuente como positiva: una cuenta sin
 * cuotas emitidas no "lleva meses sin pagar", y una cuenta de la que la central
 * no dice nada no está caída.
 */
export function evaluarSenales(
  cuenta: CuentaEvaluable,
  ahora: Date,
  ultimoSync: Date | null,
): SenalesCuenta {
  const meses = mesesSinCobrar(cuenta, ahora);
  return {
    ausenteEnTreinta: cuenta.ausenteEnTreinta,
    softguardInactiva: softguardInactiva(cuenta, ahora, ultimoSync),
    sinPagosRecientes: meses !== null && meses >= MESES_SIN_PAGAR,
  };
}

/** De qué señales hay dato para esta cuenta. */
export function datosDeSenal(
  cuenta: CuentaDelPadron,
  ahora: Date,
  ultimoSync: Date | null,
): DatosDeSenal {
  return {
    softguard: hayDatoDeLaCentral(cuenta, ahora, ultimoSync),
    pagos: mesesSinCobrar(cuenta, ahora) !== null,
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

/** Una candidata con sus señales y de qué señales hay dato. */
interface Cruda {
  cuenta: CuentaEvaluable;
  senales: SenalesCuenta;
  datos: DatosDeSenal;
}

/** "No hay ninguna cuenta sospechosa": el diagnóstico de la lista vacía. */
const SIN_CANDIDATAS: DiagnosticoSenal = {
  positivas: 0,
  evaluadas: 0,
  sinDato: 0,
  vale: false,
  motivo: "No hay ninguna cuenta sospechosa para mirar.",
};

function diagnosticarSoftguard(crudas: Cruda[], ahora: Date): DiagnosticoSenal {
  if (crudas.length === 0) return SIN_CANDIDATAS;

  const conDato = crudas.filter((c) => c.datos.softguard);
  const evaluadas = conDato.length;
  const sinDato = crudas.length - evaluadas;
  const positivas = conDato.filter((c) => c.senales.softguardInactiva).length;

  if (evaluadas === 0) {
    const ultima = crudas
      .map((c) => c.cuenta.sgSyncedAt)
      .filter((f): f is Date => f !== null)
      .sort((a, b) => b.getTime() - a.getTime())[0];
    return {
      positivas,
      evaluadas,
      sinDato,
      vale: false,
      motivo: ultima
        ? `La proyección de SoftGuard es del ${fechaAR(ultima)} (hace ${diasDesdeSync(ultima, ahora)} días) y ` +
          `se considera vencida a los ${DIAS_PROYECCION_VIGENTE}: no dice cómo está la central hoy. ` +
          "La señal no se cuenta hasta que vuelva a correr el sync."
        : "Ninguna de estas cuentas se sincronizó nunca con SoftGuard: la central no dice nada de ellas.",
    };
  }

  // El resto de los motivos habla SÓLO de las que tienen dato, y dice cuántas
  // quedaron afuera. Sin esta coletilla, "no señala a ninguna" se lee como un
  // parte de salud de todas las candidatas cuando de la mayoría no se miró nada.
  const sinDatoDicho =
    sinDato === 0
      ? ""
      : ` De las otras ${sinDato} la central no dice nada hoy: no son cuentas sanas, son cuentas sin dato.`;

  if (positivas === 0) {
    return {
      positivas,
      evaluadas,
      sinDato,
      vale: false,
      motivo: `La central tiene habilitadas y reportando a las ${evaluadas} cuentas de las que hoy dice algo: no señala a ninguna.${sinDatoDicho}`,
    };
  }

  if (positivas === evaluadas) {
    return {
      positivas,
      evaluadas,
      sinDato,
      vale: false,
      motivo:
        `La central da por caídas a las ${evaluadas} de las que hoy dice algo. Una señal que da positiva para ` +
        `todas las que se pueden mirar no separa a ninguna del resto, así que no se cuenta como evidencia.${sinDatoDicho}`,
    };
  }

  return {
    positivas,
    evaluadas,
    sinDato,
    vale: true,
    motivo: `La central tiene inhabilitadas o sin reportar a ${positivas} de las ${evaluadas} cuentas de las que hoy dice algo.${sinDatoDicho}`,
  };
}

function diagnosticarPagos(crudas: Cruda[]): DiagnosticoSenal {
  if (crudas.length === 0) return SIN_CANDIDATAS;

  const conDato = crudas.filter((c) => c.datos.pagos);
  const evaluadas = conDato.length;
  const sinDato = crudas.length - evaluadas;
  const positivas = conDato.filter((c) => c.senales.sinPagosRecientes).length;

  if (evaluadas === 0) {
    return {
      positivas,
      evaluadas,
      sinDato,
      vale: false,
      motivo:
        `El portal todavía no le emitió una sola cuota a ninguna de las ${crudas.length} cuentas, así que no ` +
        "hay contra qué medir si dejaron de pagar. Va a servir cuando el ciclo de cobros lleve unos meses.",
    };
  }

  const sinDatoDicho =
    sinDato === 0
      ? ""
      : ` A las otras ${sinDato} el portal todavía no les emitió ninguna cuota: no hay con qué juzgarlas.`;

  if (positivas === 0) {
    // El portal recién arrancado y el portal con todos al día se ven igual en el
    // contador —cero positivas— y significan cosas opuestas. La diferencia la
    // marca cuántas de las que tienen cuota emitida no registraron NUNCA un pago.
    const nuncaPagaron = conDato.filter((c) => c.cuenta.ultimoPagoPeriodo === null).length;
    return {
      positivas,
      evaluadas,
      sinDato,
      vale: false,
      motivo:
        (nuncaPagaron === evaluadas
          ? `El portal le viene emitiendo cuota a las ${evaluadas} hace menos de ${MESES_SIN_PAGAR} meses: ` +
            "ninguna llega a acumular los meses que hacen falta para decir que dejó de pagar."
          : `Ninguna de las ${evaluadas} llega a ${MESES_SIN_PAGAR} meses sin pagar: no señala a ninguna.`) +
        sinDatoDicho,
    };
  }

  if (positivas === evaluadas) {
    return {
      positivas,
      evaluadas,
      sinDato,
      vale: false,
      motivo:
        `Las ${evaluadas} llevan ${MESES_SIN_PAGAR} meses o más sin pagar. Una señal que da positiva para ` +
        `todas no separa a ninguna del resto, así que no se cuenta como evidencia.${sinDatoDicho}`,
    };
  }

  return {
    positivas,
    evaluadas,
    sinDato,
    vale: true,
    motivo: `${positivas} de las ${evaluadas} llevan ${MESES_SIN_PAGAR} meses o más sin pagar.${sinDatoDicho}`,
  };
}

// ── Subfacturación ───────────────────────────────────────────────────────────

/** Lo que hace falta saber del TITULAR de una cuenta que el portal no cobra. */
export interface FacturacionDelTitular {
  /** Cuentas que Treinta le factura en firme. 0 = no figura en la planilla. */
  cuentasEnTreinta: number;
  /** Cuentas ACTIVA que el portal sí le cobra. */
  cuentasCobradas: number;
}

/**
 * Las cuentas que existen y el cierre mensual no cobra.
 *
 * `facturacionPorTitular` sale de los vínculos FIRMES: es lo único que prueba
 * que Treinta le factura al titular. Que no esté no prueba lo contrario —el
 * export es de deudas— y por eso el campo se llama `titularFacturadoEnTreinta` y
 * no `noFacturado`.
 *
 * Y NO ALCANZA CON QUE EL TITULAR FIGURE. La planilla dice cuántas cuentas le
 * factura, nunca cuáles: de un cliente con 9 cuentas al que Treinta le factura 7
 * se puede suspender una y seguir emitiendo 8 cuotas sin perder un peso. Lo que
 * prueba una pérdida es la CANTIDAD: `treintaFacturaDeMas`.
 */
export function armarSubfacturacion(
  cuentas: CuentaDelPadron[],
  facturacionPorTitular: ReadonlyMap<string, FacturacionDelTitular>,
): InformeSubfacturacion {
  const noCobradas: CuentaNoCobrada[] = cuentas
    .filter((c) => c.estado !== ESTADO_QUE_COBRA && c.estado !== ESTADO_DADA_DE_BAJA)
    .map((c) => {
      const facturacion = facturacionPorTitular.get(c.perfil_id);
      const cuentasEnTreinta = facturacion?.cuentasEnTreinta ?? 0;
      const cuentasCobradasDelTitular = facturacion?.cuentasCobradas ?? 0;
      return {
        softguard_ref: c.softguard_ref,
        perfil_id: c.perfil_id,
        titular: c.titular,
        descripcion: c.descripcion,
        estado: c.estado,
        importeMensual: c.importeMensual,
        delPadron: esCuentaDelPadron(c.softguard_ref),
        titularFacturadoEnTreinta: cuentasEnTreinta > 0,
        cuentasEnTreinta,
        cuentasCobradasDelTitular,
        treintaFacturaDeMas: Math.max(0, cuentasEnTreinta - cuentasCobradasDelTitular),
      };
    })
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
    conTreintaDeMas: noCobradas.filter((c) => c.treintaFacturaDeMas > 0).length,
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
  const ultimoSync = ultimoSyncDelPadron(cuentas);

  const crudas: Cruda[] = cobradas
    .filter((c) => sinRastro.has(c.perfil_id))
    .map((cuenta) => {
      const evaluable: CuentaEvaluable = { ...cuenta, ausenteEnTreinta: true };
      return {
        cuenta: evaluable,
        senales: evaluarSenales(evaluable, ahora, ultimoSync),
        datos: datosDeSenal(evaluable, ahora, ultimoSync),
      };
    });

  const senalSoftguard = diagnosticarSoftguard(crudas, ahora);
  const senalPagos = diagnosticarPagos(crudas);

  // Cuántas candidatas aporta cada titular: la lista se cuenta en cuentas y se
  // ejecuta en clientes, y hay titulares que ocupan siete filas seguidas.
  const candidatasPorTitular = new Map<string, number>();
  for (const { cuenta } of crudas) {
    candidatasPorTitular.set(cuenta.perfil_id, (candidatasPorTitular.get(cuenta.perfil_id) ?? 0) + 1);
  }

  const candidatas: CandidataBrecha[] = crudas
    .map(({ cuenta, senales, datos }) => {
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
        telefono: cuenta.telefono,
        descripcion: cuenta.descripcion,
        importeMensual: cuenta.importeMensual,
        senales: efectivas,
        datos,
        cuentasDelTitular: candidatasPorTitular.get(cuenta.perfil_id) ?? 1,
        fuerza: fuerzaDeEvidencia(efectivas),
        detalleSoftguard: detalleDeSoftguard(cuenta, ahora, ultimoSync),
        detallePagos: detalleDePagos(cuenta, ahora),
        sgDejoDeListarla: dejoDeListarla(cuenta, ultimoSync),
      };
    })
    .sort(
      (a, b) =>
        b.importeMensual - a.importeMensual ||
        a.titular.localeCompare(b.titular, "es") ||
        a.softguard_ref.localeCompare(b.softguard_ref, "es"),
    );

  const porTitular = diferenciasPorTitular(propuestas).filter((d) => idsPadron.has(d.perfil_id));
  const diferencias = porTitular.filter((d) => d.discrepancia !== 0);

  // Cuánto le factura Treinta a cada titular y cuánto le cobra el portal: las
  // dos cantidades juntas son lo único que distingue una cuenta suspendida que
  // cuesta plata de una que no.
  const cobradasPorTitular = new Map<string, number>();
  for (const cuenta of cobradas) {
    cobradasPorTitular.set(cuenta.perfil_id, (cobradasPorTitular.get(cuenta.perfil_id) ?? 0) + 1);
  }
  const facturacionPorTitular = new Map<string, FacturacionDelTitular>();
  for (const perfilId of new Set([...facturados, ...cobradasPorTitular.keys()])) {
    facturacionPorTitular.set(perfilId, {
      cuentasEnTreinta: porTitular.find((d) => d.perfil_id === perfilId)?.cuentas_en_excel ?? 0,
      cuentasCobradas: cobradasPorTitular.get(perfilId) ?? 0,
    });
  }

  const reconciliacion = reconciliarBrecha(delPadron, propuestas);

  return {
    cuentasPortal: reconciliacion.cuentasPortal,
    cuentasTreinta: reconciliacion.cuentasTreinta,
    diferencia: reconciliacion.diferencia,
    reconciliacion,
    cuentasCobradas: grupos.reduce((a, g) => a + g.cuentas, 0),
    importeCobrado: grupos.reduce((a, g) => a + g.importeMensual, 0),
    grupos,
    titularesQueNoCuadran: diferencias.length,
    cuentasQueNoCuadran: diferencias.reduce((a, d) => a + Math.abs(d.discrepancia), 0),
    candidatas,
    clientesCandidatos: candidatasPorTitular.size,
    techoMensual: candidatas.reduce((a, c) => a + c.importeMensual, 0),
    senalSoftguard,
    senalPagos,
    subfacturacion: armarSubfacturacion(cuentas, facturacionPorTitular),
  };
}
