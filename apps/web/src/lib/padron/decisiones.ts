/**
 * Decisiones humanas sobre el padrón externo: memoria del trabajo manual.
 *
 * EL PROBLEMA QUE RESUELVE
 * El matcher (`matcheo.ts`) resuelve solo lo inequívoco. Sobre el export real
 * deja 32 contactos ambiguos y 5 sin ningún candidato: ahí un humano abre ficha
 * por ficha y decide. Ese trabajo, sin persistencia, se TIRA en cada corrida —
 * el mes que viene el matcher vuelve a ofrecer los mismos candidatos y hay que
 * volver a descartarlos uno por uno, para siempre.
 *
 * Este módulo es la mitad PURA de esa memoria: recibe las propuestas del
 * matcher y las decisiones ya guardadas, y devuelve las propuestas corregidas.
 * Quien lee la base es el script; acá no hay Prisma ni I/O ni fecha actual.
 *
 * SIN `import "server-only"`: lo importa `scripts/auditar-padron.ts` bajo tsx.
 *
 * REGLA CENTRAL: una decisión guardada GANA SOBRE CUALQUIER SEÑAL del matcher.
 * Si Rami dijo que "Panadería Zaragoza" no es ningún cliente del portal, da lo
 * mismo que el matcher encuentre después un containment de 1.00 contra
 * "Zaragoza Hnos": la decisión manda y el contacto deja de preguntar.
 */

import { limpiarContacto } from "./parseo-treinta";
import { normalizarNombre } from "./normalizar";
import type {
  CandidatoTitular,
  EstadoDecision,
  PropuestaVinculo,
  TitularBase,
} from "./tipos";

/**
 * Identidad de un contacto externo: el nombre CRUDO con las puntas recortadas y
 * los espacios internos colapsados.
 *
 * Es la MISMA función con la que el parser agrupa las filas del export
 * (`limpiarContacto`), y tiene que seguir siéndolo: si la clave de agrupación y
 * la clave de persistencia se separaran aunque sea en un espacio, el upsert
 * crearía un vínculo nuevo para un contacto que ya tenía decisión y el trabajo
 * manual se perdería igual. Se re-exporta con el nombre del dominio en vez de
 * duplicar la implementación.
 *
 * No es cosmético: en el export real conviven "Cudini Marcelo" y
 * "Cudini Marcelo " (con espacio final) — la misma persona.
 */
export function normalizarContacto(raw: string): string {
  return limpiarContacto(raw);
}

/** Una decisión ya tomada y guardada, tal como la necesita la lógica pura. */
export interface DecisionPrevia {
  /** Nombre crudo del contacto, ya pasado por `normalizarContacto`. */
  contacto_externo: string;
  estado: EstadoDecision;
  /**
   * Titular decidido. Sólo tiene sentido en VINCULADO; en los demás estados
   * viene en null (lo garantiza un CHECK en la base). Se pasa el titular
   * COMPLETO y no un id porque la propuesta necesita su nombre y su cantidad de
   * cuentas para armar el elegido y calcular la discrepancia, y esta función
   * tiene que poder hacerlo sin consultar nada.
   */
  titular: TitularBase | null;
  /** Por qué se decidió así. Se muestra en el informe. */
  notas: string | null;
}

/**
 * Un contacto del export que normaliza igual que otro YA decidido, pero con
 * otra grafía. Es la sospecha de que a un cliente lo renombraron en Treinta.
 */
export interface ContactoRenombrado {
  /** Contacto tal como viene en el export de ahora. */
  contacto: string;
  /** Contacto sobre el que ya existe la decisión. */
  contacto_decidido: string;
  /** Titular al que apunta esa decisión. */
  titular: TitularBase;
}

/** Contadores de decisiones, para el informe. */
export interface ResumenDecisiones {
  total: number;
  porEstado: Record<EstadoDecision, number>;
  /** Decisiones firmes que pisaron una propuesta de esta corrida. */
  aplicadas: number;
  /**
   * Decisiones firmes cuyo contacto NO aparece en este export. No es un error:
   * el export es de DEUDA, así que el que pagó no figura.
   */
  sinContactoEnExport: number;
  /** Sospechas de contacto renombrado, para que las confirme un humano. */
  renombrados: ContactoRenombrado[];
}

/** Una decisión PENDIENTE es una propuesta guardada, no una decisión humana. */
function esFirme(decision: DecisionPrevia): boolean {
  return decision.estado !== "PENDIENTE";
}

interface IndiceDecisiones {
  /** Por nombre crudo: la identidad. */
  porCrudo: Map<string, DecisionPrevia>;
  /**
   * Por nombre normalizado, SÓLO las que apuntan a un titular. Es la llave de
   * búsqueda para detectar renombres, nunca de identidad: el token-sort
   * colapsa "Juan Perez" y "Perez Juan", que pueden ser dos personas.
   */
  porNorm: Map<string, DecisionPrevia[]>;
}

function indexar(decisiones: DecisionPrevia[]): IndiceDecisiones {
  const porCrudo = new Map<string, DecisionPrevia>();
  const porNorm = new Map<string, DecisionPrevia[]>();

  for (const decision of decisiones) {
    if (!esFirme(decision)) continue;

    const crudo = normalizarContacto(decision.contacto_externo);
    // Gana la primera: dos filas con el mismo crudo son imposibles en la base
    // (@@unique), así que esto sólo protege de un llamador descuidado.
    if (!porCrudo.has(crudo)) porCrudo.set(crudo, decision);

    if (!decision.titular) continue;
    const norm = normalizarNombre(crudo);
    if (!norm) continue;
    const previas = porNorm.get(norm);
    if (previas) previas.push(decision);
    else porNorm.set(norm, [decision]);
  }

  return { porCrudo, porNorm };
}

/** Arma el candidato/elegido que representa una decisión ya tomada. */
function candidatoDeDecision(titular: TitularBase, detalle: string): CandidatoTitular {
  return {
    perfil_id: titular.perfil_id,
    nombre: titular.nombre,
    cuentas_en_base: titular.cuentas,
    score: 1,
    senal: "decision_previa",
    detalle,
    evidencia_fragil: false,
  };
}

/**
 * Decisiones firmes que apuntan a un titular y cuyo nombre normalizado coincide
 * con el de esta propuesta, PERO con otro nombre crudo.
 *
 * Se devuelven para OFRECER, no para aplicar. Heredar la decisión sola sería
 * exactamente el error que el `@@unique` sobre el crudo evita en la base:
 * "Juan Perez" y "Perez Juan" normalizan igual y pueden ser dos clientes
 * distintos. Que lo confirme un humano cuesta un segundo; equivocarse cuesta un
 * cliente facturado a nombre de otro.
 */
function renombresDe(propuesta: PropuestaVinculo, indice: IndiceDecisiones): DecisionPrevia[] {
  const crudo = normalizarContacto(propuesta.contacto);
  if (indice.porCrudo.has(crudo)) return []; // ya tiene decisión propia: no hay nada que sugerir

  const norm = normalizarNombre(crudo);
  if (!norm) return [];

  return (indice.porNorm.get(norm) ?? []).filter(
    (decision) => normalizarContacto(decision.contacto_externo) !== crudo,
  );
}

/** Sugerencias de contacto renombrado sobre toda la corrida, en orden de entrada. */
export function detectarRenombrados(
  propuestas: PropuestaVinculo[],
  decisiones: DecisionPrevia[],
): ContactoRenombrado[] {
  const indice = indexar(decisiones);
  const salida: ContactoRenombrado[] = [];

  for (const propuesta of propuestas) {
    for (const decision of renombresDe(propuesta, indice)) {
      // `titular` no puede ser null: `porNorm` sólo indexa las que lo tienen.
      if (!decision.titular) continue;
      salida.push({
        contacto: propuesta.contacto,
        contacto_decidido: decision.contacto_externo,
        titular: decision.titular,
      });
    }
  }

  return salida;
}

/** Nota que se le muestra al humano cuando huele a contacto renombrado. */
function notaRenombre(decision: DecisionPrevia): string {
  return `mismo nombre normalizado que «${decision.contacto_externo}», que ya vinculaste — ¿es el mismo cliente?`;
}

/**
 * Aplica las decisiones guardadas sobre las propuestas del matcher.
 *
 * PURA: mismas entradas, misma salida. No muta las propuestas recibidas.
 *
 * Qué hace, por caso:
 *
 * 1. Hay decisión firme para este contacto crudo → la propuesta pasa a
 *    `DECIDIDA`, gane lo que gane el matcher.
 *    - VINCULADO: el titular decidido queda como `elegido` y encabeza los
 *      candidatos; la discrepancia se recalcula contra sus cuentas.
 *    - DESCARTADO / SIN_CLIENTE / IGNORADO: `elegido` en null y la lista de
 *      candidatos se VACÍA. Ese vaciado es el valor entero de la memoria
 *      negativa: sin él, el contacto vuelve a aparecer en la sección de
 *      ambiguos con los mismos candidatos que un humano ya rechazó, y encima
 *      sigue "reclamando" a esos titulares en el informe.
 *
 * 2. No hay decisión para este crudo pero sí para otro que normaliza igual → NO
 *    se hereda. Se agrega el titular como candidato con la pregunta escrita en
 *    el detalle, y si el contacto no tenía ningún candidato sube a MEDIA para
 *    que la sección de ambiguos lo muestre (en SIN_CANDIDATO nadie vería la
 *    sugerencia).
 *
 * 3. Ni una cosa ni la otra → la propuesta vuelve TAL CUAL. Con la tabla vacía
 *    el informe es idéntico al de la Fase 0.
 *
 * Las decisiones en PENDIENTE se ignoran a propósito: son propuestas guardadas
 * por `--aplicar`, no decisiones humanas. Si pisaran al matcher, el informe
 * quedaría congelado en la primera corrida y ninguna mejora del matcheo se
 * vería nunca.
 */
export function aplicarDecisiones(
  propuestas: PropuestaVinculo[],
  decisiones: DecisionPrevia[],
): PropuestaVinculo[] {
  if (decisiones.length === 0) return propuestas;

  const indice = indexar(decisiones);
  if (indice.porCrudo.size === 0) return propuestas;

  return propuestas.map((propuesta) => {
    const crudo = normalizarContacto(propuesta.contacto);
    const decision = indice.porCrudo.get(crudo);

    if (decision) {
      if (decision.titular) {
        const elegido = candidatoDeDecision(
          decision.titular,
          decision.notas ? `decisión guardada: ${decision.notas}` : "decisión guardada por un humano",
        );
        return {
          ...propuesta,
          confianza: "DECIDIDA",
          elegido,
          candidatos: [elegido, ...propuesta.candidatos.filter((c) => c.perfil_id !== elegido.perfil_id)],
          discrepancia: propuesta.cuentas_en_excel - elegido.cuentas_en_base,
        };
      }

      return {
        ...propuesta,
        confianza: "DECIDIDA",
        elegido: null,
        candidatos: [],
        discrepancia: null,
      };
    }

    const renombres = renombresDe(propuesta, indice);
    if (renombres.length === 0) return propuesta;

    let candidatos = propuesta.candidatos;
    for (const previa of renombres) {
      const titular = previa.titular;
      if (!titular) continue;
      const nota = notaRenombre(previa);
      const yaEsta = candidatos.some((c) => c.perfil_id === titular.perfil_id);
      candidatos = yaEsta
        ? candidatos.map((c) =>
            c.perfil_id === titular.perfil_id ? { ...c, detalle: `${c.detalle} — ${nota}` } : c,
          )
        : [candidatoDeDecision(titular, nota), ...candidatos];
    }

    // Un contacto SIN_CANDIDATO no se imprime con su lista de candidatos: la
    // sugerencia quedaría escrita y nadie la vería. Con un candidato encima de
    // la mesa, el rótulo honesto es "hay candidatos, decide un humano".
    const confianza = propuesta.confianza === "SIN_CANDIDATO" ? "MEDIA" : propuesta.confianza;

    return { ...propuesta, confianza, candidatos };
  });
}

const ESTADOS: EstadoDecision[] = ["PENDIENTE", "VINCULADO", "DESCARTADO", "SIN_CLIENTE", "IGNORADO"];

/**
 * Contadores de decisiones para el informe: cuántas hay de cada estado, cuántas
 * pisaron una propuesta de esta corrida y cuántas quedaron sin contacto.
 *
 * `sinContactoEnExport` no es una alarma: el export es de DEUDA, así que un
 * cliente vinculado que pagó simplemente no aparece este mes.
 */
export function resumirDecisiones(
  propuestas: PropuestaVinculo[],
  decisiones: DecisionPrevia[],
): ResumenDecisiones {
  const porEstado = Object.fromEntries(ESTADOS.map((estado) => [estado, 0])) as Record<EstadoDecision, number>;
  for (const decision of decisiones) porEstado[decision.estado]++;

  const contactosDelExport = new Set(propuestas.map((p) => normalizarContacto(p.contacto)));
  const firmes = decisiones.filter(esFirme);
  const aplicadas = firmes.filter((d) => contactosDelExport.has(normalizarContacto(d.contacto_externo))).length;

  return {
    total: decisiones.length,
    porEstado,
    aplicadas,
    sinContactoEnExport: firmes.length - aplicadas,
    renombrados: detectarRenombrados(propuestas, decisiones),
  };
}
