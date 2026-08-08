/**
 * Lo que la pantalla `/admin/padron` muestra, armado de una vez y sin decidir
 * nada nuevo.
 *
 * Este módulo NO matchea ni concilia: llama a las mismas funciones puras que
 * usa `scripts/auditar-padron.ts` y las acomoda en las tres listas que la
 * pantalla necesita —lo que pide decisión, lo ya resuelto y lo que no tiene
 * candidato— más las cifras del tablero. Si acá se recalculara algo, la consola
 * y la pantalla podrían decir cosas distintas sobre el mismo archivo.
 *
 * PURO: recibe las filas ya leídas de la base y devuelve datos serializables.
 * Sin Prisma, sin I/O y sin `new Date()`, así se puede testear entero.
 *
 * SIN `import "server-only"`: vive en `src/lib/padron/`, que el script carga
 * bajo tsx.
 */

import { conciliar } from "./conciliacion";
import { diferenciasPorTitular, esTitularDelPadron, reconciliarBrecha, titularesSinVinculo } from "./informe";
import { normalizarContacto, type DecisionPrevia } from "./decisiones";
import {
  agruparPorContacto,
  clasificarProducto,
  esDelPeriodo,
  type FilaTreinta,
  type PeriodoAuditoria,
} from "./parseo-treinta";
import { etiquetaCandidato, fechaDeExport } from "./presentacion";
import type {
  CandidatoTitular,
  ConfianzaMatch,
  EstadoDecision,
  PropuestaVinculo,
  TitularBase,
  VinculoGuardado,
} from "./tipos";

// ── Formas que viajan a la pantalla ──────────────────────────────────────────

/** Una línea cruda del export, la evidencia de por qué un contacto tiene N cuentas. */
export interface FilaExportVista {
  fila: number;
  fecha: string;
  descripcion: string;
  producto: string;
  cantidad: number;
  importe: number;
  /**
   * ¿Esta línea es una de las que suman cuentas EN EL PERÍODO auditado? Las
   * demás se muestran igual —deuda vieja, ventas sueltas— porque la pregunta
   * que el detalle contesta es "¿por qué decís que tiene 3 cuentas?", y para
   * contestarla hay que poder ver también lo que no se contó.
   */
  cuentaEnPeriodo: boolean;
}

export interface CandidatoVista {
  perfil_id: string;
  nombre: string;
  cuentasEnPortal: number;
  /** Cómo se lee en el desplegable. */
  etiqueta: string;
  /** El porqué detallado, para quien quiera abrir el caso. */
  detalle: string;
}

/** Qué decidió una persona, y quién y cuándo. */
export interface DecisionVista {
  vinculoId: string;
  estado: EstadoDecision;
  titular: string | null;
  notas: string | null;
  por: string | null;
  cuando: string | null;
}

/** Un contacto de Treinta con todo lo que hace falta para resolverlo. */
export interface CasoPadron {
  /** Nombre en Treinta. Es la identidad del caso y lo que viaja en el formulario. */
  contacto: string;
  cuentasEnTreinta: number;
  importeEnTreinta: number;
  confianza: ConfianzaMatch;
  elegido: CandidatoVista | null;
  candidatos: CandidatoVista[];
  /** Cuentas en Treinta menos cuentas del titular elegido. Null si no hay elegido. */
  diferencia: number | null;
  /** Los códigos del contacto caen en titulares distintos: hallazgo, no error. */
  conflictoTitular: boolean;
  /** El sistema lo da por firme: se preselecciona. */
  firme: boolean;
  filas: FilaExportVista[];
  decision: DecisionVista | null;
  /**
   * La nota que quedó guardada en el vínculo, esté decidido o no.
   *
   * Existe por el camino de Deshacer: deshacer conserva la nota a propósito
   * —es lo único que explica el razonamiento— pero el contacto vuelve a la cola
   * SIN decisión, así que sin este campo la nota no se ve en ninguna parte y la
   * siguiente decisión la pisa con null. Se muestra y se precarga en el campo de
   * la fila, así vuelve a viajar con lo que se guarde.
   */
  notaGuardada: string | null;
}

/** Un titular del portal al que ningún contacto de Treinta reclama en firme. */
export interface TitularSinContactoVista {
  perfil_id: string;
  nombre: string;
  cuentas: number;
  refs: string[];
  /** Contactos sin resolver que lo tienen entre sus candidatos. */
  reclamantes: string[];
}

/** Una cuenta del portal, para poder explicar por qué un titular tiene de más. */
export interface CuentaPortalVista {
  ref: string;
  /** `EstadoCuenta` de Prisma tal cual: la vista lo traduce a criollo. */
  estado: string;
  descripcion: string;
}

/**
 * Un titular cuyo número de cuentas NO coincide entre los dos sistemas.
 *
 * Se calcula AGRUPADO POR TITULAR y no por contacto: dos fichas de Treinta del
 * mismo cliente ("Lucio" y "Lucio Galpon") se comparan cada una contra el total
 * de cuentas del titular, así que sueltas inventan una diferencia que no existe.
 * Es exactamente lo que hace `diferenciasPorTitular` para el informe de consola.
 */
export interface DiferenciaVista {
  perfil_id: string;
  /** Nombre en el portal. */
  titular: string;
  /** Nombres con los que Treinta le factura. Puede haber más de uno. */
  contactos: string[];
  cuentasEnTreinta: number;
  cuentasEnPortal: number;
  /** `cuentasEnTreinta − cuentasEnPortal`. Nunca 0 en esta lista. */
  diferencia: number;
  /** Las cuentas que el titular tiene HOY en el portal, con su estado. */
  cuentasPortal: CuentaPortalVista[];
}

export interface ResumenPadron {
  cuentasPortal: number;
  cuentasTreinta: number;
  diferencia: number;
  titularesPortal: number;
  contactosTreinta: number;
  aResolver: number;
  resueltos: number;
  sinCandidato: number;
  titularesSinContacto: number;
  /** Titulares vinculados en firme a los que no les cuadra la cantidad de cuentas. */
  titularesConDiferencia: number;
  /**
   * Contactos cerrados como "hay que darlo de alta" (SIN_CLIENTE).
   *
   * Tiene contador propio porque NO es un caso cerrado: Treinta le factura y en
   * el portal el cliente no existe. Archivado entre los resueltos —que dicen
   * "estos no vuelven a preguntar"— el alta pendiente se pierde de vista, que es
   * exactamente el agujero que `decididosSinTitular` documenta como el caso caro.
   */
  altasPendientes: number;
}

/** De qué archivo y de qué mes viene lo que se está mirando. */
export interface ImportacionVista {
  archivo: string;
  /** "2026-08": la clave con la que se guardó. */
  periodo: string;
  /** "agosto 2026": cómo se lee. */
  periodoLargo: string;
  importadoPor: string;
  importadoEl: string;
  filas: number;
}

/**
 * Una decisión que quedó apuntando a un titular que ya no está en el padrón
 * vivo. No se puede aplicar, así que el contacto vuelve a la cola — pero el
 * trabajo hecho sigue guardado y hay que cerrarlo a mano.
 */
export interface HuerfanoVista {
  vinculoId: string;
  contacto: string;
  titular: string | null;
}

/**
 * Una decisión firme sobre un contacto que NO viene en la planilla que se está
 * mirando.
 *
 * No es un error ni una alarma: la planilla es de DEUDAS, así que el cliente que
 * pagó el mes simplemente no figura. Pero la decisión sigue viva y va a mandar
 * sobre el matcheo el mes que vuelva a aparecer, y esta pantalla es el único
 * lugar donde se puede deshacer. Sin esta lista, una decisión equivocada tomada
 * en agosto es invisible e intocable durante todos los meses en que el cliente
 * esté al día.
 */
export interface DecisionFueraDelExport {
  vinculoId: string;
  contacto: string;
  estado: EstadoDecision;
  titular: string | null;
  notas: string | null;
  por: string | null;
  cuando: string | null;
}

export interface VistaPadron {
  /** Lo que pide una decisión y tiene al menos un candidato. */
  cola: CasoPadron[];
  /** Lo que ya resolvió una persona. */
  resueltos: CasoPadron[];
  /** Contactos que no se parecen a nadie del portal. Sólo lectura en esta fase. */
  sinCandidato: CasoPadron[];
  /** Decisiones firmes cuyo contacto no aparece en esta planilla. */
  fueraDelExport: DecisionFueraDelExport[];
  titularesSinContacto: TitularSinContactoVista[];
  /** Vínculos firmes en los que no coincide la cantidad de cuentas. */
  diferencias: DiferenciaVista[];
  resumen: ResumenPadron;
}

export interface EntradaVista {
  periodo: PeriodoAuditoria;
  /** TODAS las filas guardadas de la importación, de todos los períodos. */
  filas: FilaTreinta[];
  /** Padrón vivo COMPLETO, incluidos los perfiles que no son del padrón real. */
  titulares: TitularBase[];
  decisiones: DecisionPrevia[];
  vinculos: VinculoGuardado[];
  /**
   * Cuentas vivas de cada titular, indexadas por `perfil_id`.
   *
   * Opcional porque el matcheo no las necesita: sólo hacen falta para explicar
   * el caso "el portal tiene MÁS cuentas que las que Treinta factura", donde la
   * única salida es mirar cuáles son y decidir a mano. Sin ellas la sección de
   * diferencias sigue funcionando, con la lista de cuentas vacía.
   */
  cuentasPorTitular?: Record<string, CuentaPortalVista[]>;
}

// ── Armado ───────────────────────────────────────────────────────────────────

function aCandidatoVista(candidato: CandidatoTitular): CandidatoVista {
  return {
    perfil_id: candidato.perfil_id,
    nombre: candidato.nombre,
    cuentasEnPortal: candidato.cuentas_en_base,
    etiqueta: etiquetaCandidato(candidato),
    detalle: candidato.detalle,
  };
}

/** Un vínculo es firme cuando lo cerró una persona; PENDIENTE es una propuesta. */
function esFirme(vinculo: VinculoGuardado): boolean {
  return vinculo.estado !== "PENDIENTE";
}

/**
 * Orden de la cola: PRIMERO lo que pide trabajo humano.
 *
 * Las propuestas firmes ya vienen tildadas y se aceptan de un saque; los
 * ambiguos son la razón por la que existe la pantalla. Ponerlos abajo obliga a
 * scrollear 70 filas resueltas para llegar a las 32 que hay que pensar.
 */
const ORDEN_CONFIANZA: Record<ConfianzaMatch, number> = {
  MEDIA: 0,
  BAJA: 1,
  MEDIA_CONFIRMADA: 2,
  ALTA: 3,
  DECIDIDA: 4,
  SIN_CANDIDATO: 5,
};

function porConfianzaYNombre(a: CasoPadron, b: CasoPadron): number {
  const orden = ORDEN_CONFIANZA[a.confianza] - ORDEN_CONFIANZA[b.confianza];
  return orden !== 0 ? orden : a.contacto.localeCompare(b.contacto, "es");
}

/**
 * El nombre del contacto se normaliza UNA vez y acá, no en cada uso. Es la
 * identidad con la que se agrupan las cuentas, con la que se guardan los
 * vínculos y con la que se buscan las líneas del detalle: si dos de esos tres
 * usaran una clave apenas distinta —"Cudini Marcelo" contra "Cudini Marcelo "
 * con espacio final, que conviven en el export real— el contacto aparecería
 * partido en dos, o el detalle no encontraría sus propias líneas.
 */
function filasNormalizadas(entrada: EntradaVista): FilaTreinta[] {
  return entrada.filas.map((f) => ({ ...f, contacto: normalizarContacto(f.contacto) }));
}

/**
 * El cruce Treinta ↔ portal, con las decisiones humanas ya aplicadas.
 *
 * Se expone aparte porque la pantalla necesita las MISMAS propuestas dos veces:
 * para armar la vista y para explicar de dónde sale la brecha (`brecha.ts`).
 * Conciliar dos veces daría el mismo resultado —es una función pura— pero
 * duplicaría el matcheo de 104 contactos contra 138 titulares en cada carga, así
 * que se calcula una sola vez y se pasa.
 */
export function propuestasDeEntrada(entrada: EntradaVista): PropuestaVinculo[] {
  const contactos = agruparPorContacto(filasNormalizadas(entrada), entrada.periodo);
  return conciliar(contactos, entrada.titulares, entrada.decisiones).propuestas;
}

export function armarVista(entrada: EntradaVista, propuestasPrecalculadas?: PropuestaVinculo[]): VistaPadron {
  const { periodo, titulares, vinculos } = entrada;

  const filas = filasNormalizadas(entrada);
  const propuestas = propuestasPrecalculadas ?? propuestasDeEntrada(entrada);

  const filasPorContacto = new Map<string, FilaExportVista[]>();
  const ordenadas = filas
    .slice()
    // De la más nueva a la más vieja: las que sostienen el período auditado
    // quedan arriba y la deuda arrastrada, abajo.
    .sort((a, b) => b.fecha.getTime() - a.fecha.getTime() || a.fila - b.fila);

  for (const fila of ordenadas) {
    const clave = fila.contacto;
    const vista: FilaExportVista = {
      fila: fila.fila,
      fecha: fechaDeExport(fila.fecha),
      descripcion: fila.descripcion,
      producto: fila.producto,
      cantidad: fila.cantidad,
      importe: fila.total,
      cuentaEnPeriodo: esDelPeriodo(fila, periodo) && clasificarProducto(fila.producto, periodo),
    };
    const previas = filasPorContacto.get(clave);
    if (previas) previas.push(vista);
    else filasPorContacto.set(clave, [vista]);
  }

  const decisionPorContacto = new Map<string, VinculoGuardado>();
  /**
   * Contactos con una decisión firme guardada, esté o no aplicada.
   *
   * Un VINCULADO cuyo titular se cayó del padrón vivo VUELVE a la cola (no hay a
   * quién apuntar, así que la lógica pura no lo da por resuelto) pero sigue
   * siendo trabajo humano: guardar encima no se puede, y la acción lo saltea. Si
   * viniera tildado, el lote por defecto chocaría contra esa guarda todos los
   * meses. Se resuelve con Deshacer, que es lo que dice su propia tarjeta.
   */
  const yaDecididos = new Set<string>();
  // Las notas se indexan aparte y sin mirar el estado: una nota de un vínculo
  // que volvió a PENDIENTE por Deshacer sigue siendo la explicación de por qué
  // se había decidido así, y es justo la que hay que tener a la vista al
  // volverlo a decidir.
  const notaPorContacto = new Map<string, string>();
  for (const vinculo of vinculos) {
    const clave = normalizarContacto(vinculo.contacto_externo);
    if (vinculo.notas && !notaPorContacto.has(clave)) notaPorContacto.set(clave, vinculo.notas);
    if (!esFirme(vinculo)) continue;
    yaDecididos.add(clave);
    if (!decisionPorContacto.has(clave)) decisionPorContacto.set(clave, vinculo);
  }

  const casos: CasoPadron[] = propuestas.map((propuesta) => {
    const clave = propuesta.contacto;
    // La decisión se adjunta SÓLO cuando la lógica pura la dio por aplicada. Un
    // VINCULADO cuyo titular ya no está en el padrón vivo no llega en DECIDIDA
    // —no hay a quién apuntar— y mostrarlo como resuelto lo sacaría de la cola
    // justo cuando hay que rehacerlo. Ese caso se avisa aparte.
    const vinculo = propuesta.confianza === "DECIDIDA" ? decisionPorContacto.get(clave) : undefined;

    return {
      contacto: propuesta.contacto,
      cuentasEnTreinta: propuesta.cuentas_en_excel,
      importeEnTreinta: propuesta.importe_en_excel,
      confianza: propuesta.confianza,
      elegido: propuesta.elegido ? aCandidatoVista(propuesta.elegido) : null,
      candidatos: propuesta.candidatos.map(aCandidatoVista),
      diferencia: propuesta.discrepancia,
      conflictoTitular: propuesta.conflicto_titular,
      firme: vienePreseleccionado(propuesta) && !yaDecididos.has(clave),
      filas: filasPorContacto.get(clave) ?? [],
      notaGuardada: notaPorContacto.get(clave) ?? null,
      decision: vinculo
        ? {
            vinculoId: vinculo.id,
            estado: vinculo.estado,
            titular: vinculo.perfil_nombre,
            notas: vinculo.notas,
            por: vinculo.decidido_por,
            cuando: vinculo.decidido_en,
          }
        : null,
    };
  });

  const resueltos = casos.filter((c) => c.confianza === "DECIDIDA");
  const sinCandidato = casos.filter((c) => c.confianza === "SIN_CANDIDATO");
  const cola = casos.filter((c) => c.confianza !== "DECIDIDA" && c.confianza !== "SIN_CANDIDATO");

  const delPadron = titulares.filter(esTitularDelPadron);
  const brecha = reconciliarBrecha(delPadron, propuestas);
  const sueltos = titularesSinVinculo(delPadron, propuestas);

  const enElExport = new Set(propuestas.map((p) => normalizarContacto(p.contacto)));
  const titularesVivos = new Set(titulares.map((t) => t.perfil_id));
  const fueraDelExport: DecisionFueraDelExport[] = vinculos
    .filter((vinculo) => {
      if (!esFirme(vinculo)) return false;
      if (enElExport.has(normalizarContacto(vinculo.contacto_externo))) return false;
      // Los huérfanos —VINCULADO apuntando a un titular que ya no está en el
      // padrón vivo— tienen su propia tarjeta con su Deshacer. Listarlos también
      // acá sólo confunde sobre cuántas decisiones hay que revisar.
      return !(vinculo.estado === "VINCULADO" && (!vinculo.perfil_id || !titularesVivos.has(vinculo.perfil_id)));
    })
    .map((vinculo) => ({
      vinculoId: vinculo.id,
      contacto: vinculo.contacto_externo,
      estado: vinculo.estado,
      titular: vinculo.perfil_nombre,
      notas: vinculo.notas,
      por: vinculo.decidido_por,
      cuando: vinculo.decidido_en,
    }))
    .sort((a, b) => a.contacto.localeCompare(b.contacto, "es"));

  // Las diferencias salen de los vínculos FIRMES y agrupadas por titular: es la
  // misma función que imprime el informe de consola, así la pantalla y la
  // consola no pueden decir dos cosas sobre el mismo archivo.
  const diferencias: DiferenciaVista[] = diferenciasPorTitular(propuestas)
    .filter((d) => d.discrepancia !== 0)
    .map((d) => ({
      perfil_id: d.perfil_id,
      titular: d.titular,
      contactos: d.contactos,
      cuentasEnTreinta: d.cuentas_en_excel,
      cuentasEnPortal: d.cuentas_en_base,
      diferencia: d.discrepancia,
      cuentasPortal: entrada.cuentasPorTitular?.[d.perfil_id] ?? [],
    }));

  // El alta pendiente no depende de que el contacto venga en la planilla de este
  // mes: se cuenta acá y allá, porque lo que reclama es una carga en el portal.
  const altasPendientes =
    resueltos.filter((c) => c.decision?.estado === "SIN_CLIENTE").length +
    fueraDelExport.filter((d) => d.estado === "SIN_CLIENTE").length;

  return {
    cola: cola.sort(porConfianzaYNombre),
    resueltos: resueltos.sort((a, b) => a.contacto.localeCompare(b.contacto, "es")),
    sinCandidato: sinCandidato.sort(
      (a, b) => b.cuentasEnTreinta - a.cuentasEnTreinta || a.contacto.localeCompare(b.contacto, "es"),
    ),
    fueraDelExport,
    titularesSinContacto: sueltos
      .map(({ titular, reclamantes }) => ({
        perfil_id: titular.perfil_id,
        nombre: titular.nombre,
        cuentas: titular.cuentas,
        refs: titular.refs,
        reclamantes,
      }))
      // Primero los que NADIE reclama: los otros lo más probable es que Treinta
      // ya los facture bajo otro nombre y sólo falte confirmar el vínculo.
      .sort(
        (a, b) =>
          a.reclamantes.length - b.reclamantes.length ||
          b.cuentas - a.cuentas ||
          a.nombre.localeCompare(b.nombre, "es"),
      ),
    diferencias,
    resumen: {
      cuentasPortal: brecha.cuentasPortal,
      cuentasTreinta: brecha.cuentasTreinta,
      diferencia: brecha.diferencia,
      titularesPortal: delPadron.length,
      contactosTreinta: propuestas.length,
      aResolver: cola.length,
      resueltos: resueltos.length,
      sinCandidato: sinCandidato.length,
      titularesSinContacto: sueltos.length,
      titularesConDiferencia: diferencias.length,
      altasPendientes,
    },
  };
}

/**
 * ¿Esta propuesta entra a la pantalla ya tildada?
 *
 * Sólo ALTA y MEDIA_CONFIRMADA: son las que el matcheo aplica sin preguntar. Lo
 * ambiguo entra SIN tildar — tildarlo por defecto convierte "revisar" en
 * "apretar guardar", que es justo lo que esta pantalla viene a evitar.
 *
 * Y con la MISMA lógica queda afuera el conflicto de titular, aunque venga en
 * ALTA: que los códigos de un contacto caigan en titulares distintos es un
 * HALLAZGO —o el contacto de Treinta junta dos clientes, o las cuentas están mal
 * atribuidas en el portal—, no una propuesta lista para aceptar. El matcher
 * elige al mayoritario para tener algo que ofrecer, no porque esté resuelto.
 * Pre-tildado, el botón que acepta el bloque seguro de un saque escribiría un
 * vínculo firme sobre el único caso que el sistema mismo marcó como ambiguo, y a
 * partir de ahí esa decisión gana sobre toda señal del matcher en cada corrida
 * futura.
 */
function vienePreseleccionado(propuesta: PropuestaVinculo): boolean {
  if (propuesta.elegido === null) return false;
  if (propuesta.conflicto_titular) return false;
  return propuesta.confianza === "ALTA" || propuesta.confianza === "MEDIA_CONFIRMADA";
}
