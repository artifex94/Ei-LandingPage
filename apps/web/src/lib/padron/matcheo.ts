/**
 * Matcheo entre los contactos que factura Treinta y los titulares del portal.
 *
 * PURO y DETERMINISTA: mismas entradas, misma salida, sin I/O ni fecha actual.
 * Es la pieza que la Fase 2 va a volver a correr desde la UI, así que no puede
 * depender de nada del entorno.
 *
 * SIN `import "server-only"`: lo importa `scripts/auditar-padron.ts` bajo tsx.
 *
 * LO QUE ESTE MÓDULO **NO** DECIDE
 * No da de alta ni de baja a nadie. Propone, ordena y clasifica por confianza;
 * todo lo que no sea inequívoco vuelve con `elegido: null` y la lista de
 * candidatos para que decida un humano.
 */

import { acronimo, distanciaLevenshtein, normalizarNombre, tokens } from "./normalizar";
import type {
  CandidatoTitular,
  ConfianzaMatch,
  ContactoExterno,
  PropuestaVinculo,
  ReservasPrevias,
  SenalMatch,
  TitularBase,
} from "./tipos";

// ── Parámetros del matcheo ───────────────────────────────────────────────────

/**
 * Números de 3 o 4 dígitos embebidos en el nombre del contacto: en Treinta
 * varios contactos arrastran el código de abonado ("Garcia Ebenezer 0147").
 *
 * El corte en 3 dígitos es deliberado: con 2 dígitos, "Aceitera ruta 12" y
 * "CBC ruta 11" leerían "12" y "11" como códigos, y ESI-0012 y ESI-0011
 * existen — dos vínculos ALTA a titulares que no tienen nada que ver.
 */
const RE_CODIGO = /(?<!\d)(\d{3,4})(?!\d)/g;

/**
 * Palabras que EXPLICAN el número que viene después y por lo tanto lo
 * descalifican como código de abonado.
 *
 * El padrón del portal usa esta convención en los nombres: "Lote 51", "Las
 * Tipas - Lote 14", "Gaston Giorgini Lote 42" y "Reynoso Ricardo Lote 142
 * Solar". El piso de 3 dígitos frena "ruta 12" pero NO frena "Lote 142": ese
 * número existe como ESI-0142 y es de otro titular, así que sin este filtro el
 * contacto se ata al cliente equivocado con confianza ALTA — el nivel que el
 * informe rotula "aplicable sin preguntar" y que no vuelve a aparecer en
 * ninguna sección de revisión.
 */
const PALABRAS_QUE_NO_SON_CODIGO = new Set([
  "lote",
  "lotes",
  "ruta",
  "km",
  "casa",
  "chacra",
  "parcela",
  "manzana",
  "mza",
  "depto",
  "dpto",
  "piso",
  "local",
  "calle",
]);

/** Prefijo de las refs de SoftGuard en el portal. */
const PREFIJO_REF = "ESI-";

/** Containment mínimo para considerar el parecido fuerte (MEDIA). */
const UMBRAL_MEDIA = 0.75;

/** Containment mínimo para siquiera ofrecer el candidato (BAJA). */
const UMBRAL_BAJA = 0.4;

/** Cuántos candidatos se devuelven para la revisión humana. */
const MAX_CANDIDATOS = 5;

/** Largo mínimo para tolerar un error de tipeo (Levenshtein ≤1). */
const LARGO_MINIMO_LEVENSHTEIN = 5;

/** Largo mínimo del prefijo común para dar dos tokens por iguales. */
const LARGO_MINIMO_PREFIJO = 5;

/** Un acrónimo de 2 letras matchea cualquier cosa; se exige 3. */
const LARGO_MINIMO_ACRONIMO = 3;

/**
 * Score fijo por señal. `tokens` usa el containment calculado y
 * `decision_previa` no la produce este módulo (la agrega `aplicarDecisiones`).
 */
const SCORE_POR_SENAL: Record<Exclude<SenalMatch, "tokens" | "decision_previa">, number> = {
  codigo_abonado: 1,
  nombre_exacto: 1,
  acronimo: 0.9,
};

/**
 * Desempate estable cuando dos señales dan el mismo score.
 *
 * `decision_previa` va en -1 —por encima de todo— porque es lo único que ya
 * miró un humano. Este módulo nunca la genera, pero la lista de candidatos se
 * vuelve a ordenar con este criterio río abajo.
 */
const PRIORIDAD_SENAL: Record<SenalMatch, number> = {
  decision_previa: -1,
  codigo_abonado: 0,
  nombre_exacto: 1,
  acronimo: 2,
  tokens: 3,
};

// ── Comparación de tokens ────────────────────────────────────────────────────

function largoPrefijoComun(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}

/**
 * Igualdad tolerante entre dos tokens: exacta, un error de tipeo en palabras
 * de ≥5 letras, o un prefijo común largo.
 *
 * El caso que la motiva es real: en Treinta figura "Conrado Balllestena" con
 * triple L y en el portal "Ballestena". Levenshtein da 1 y el vínculo se
 * salva. El piso de 5 letras evita que "Ana" matchee "Ema".
 *
 * ES TOLERANTE, Y POR ESO SE EQUIVOCA. Las mismas reglas dan por iguales
 * "martin"/"martinez" (prefijo 6), "gonzalez"/"gonzalo", "malvina"/"malvinas"
 * (Levenshtein 1). Alcanza para OFRECER un candidato —el humano ve el par en
 * el detalle y decide en un segundo—, no para confirmarlo solo. Quién puede
 * confirmarse solo lo decide `proponerVinculos` con `compararTokens`.
 */
export function mismoToken(a: string, b: string): boolean {
  if (a === b) return true;
  const corto = Math.min(a.length, b.length);
  if (corto >= LARGO_MINIMO_LEVENSHTEIN && distanciaLevenshtein(a, b) <= 1) return true;
  return largoPrefijoComun(a, b) >= LARGO_MINIMO_PREFIJO;
}

/** Qué tanto y con qué calidad se parecen dos listas de tokens. */
export interface ComparacionTokens {
  /** Containment: |A ∩ B| / min(|A|, |B|). */
  score: number;
  /** Tokens en común (exactos + aproximados). */
  comunes: number;
  /** Tamaño del conjunto chico: el denominador del containment. */
  minimo: number;
  /** Pares que sólo coincidieron por tolerancia, para poder mostrarlos. */
  aproximados: [string, string][];
}

/**
 * Compara dos listas de tokens por CONTAINMENT: |A ∩ B| / min(|A|, |B|).
 *
 * No es Jaccard a propósito. "Ballestena" (1 token) contra "Conrado
 * Balllestena" (2 tokens) da 0.33 en Jaccard —descartado— y 1.0 en
 * containment. El nombre corto contenido en el largo es el caso DOMINANTE
 * entre estos dos padrones: Treinta guarda el nombre completo y el portal el
 * apellido o el apodo con el que lo conoce la central.
 *
 * La intersección se calcula con emparejamiento voraz y sin reutilizar tokens,
 * así "Garcia Garcia" no cuenta dos veces contra un único "garcia".
 *
 * Devuelve además CUÁNTOS tokens coincidieron y CUÁLES lo hicieron sólo por
 * tolerancia. Con el score pelado no se distingue "Botto Alberto" contra
 * "Botto" (1.00, coincidencia exacta) de "Piana Malvina" contra "Las Malvinas"
 * (1.00, "malvina" ≈ "malvinas"), y son cosas muy distintas.
 */
export function compararTokens(a: string[], b: string[]): ComparacionTokens {
  if (a.length === 0 || b.length === 0) return { score: 0, comunes: 0, minimo: 0, aproximados: [] };

  const [chico, grande] = a.length <= b.length ? [a, b] : [b, a];
  const usados = new Array<boolean>(grande.length).fill(false);
  const aproximados: [string, string][] = [];
  let comunes = 0;

  for (const token of chico) {
    const idx = grande.findIndex((otro, i) => !usados[i] && mismoToken(token, otro));
    if (idx === -1) continue;
    usados[idx] = true;
    comunes++;
    if (grande[idx] !== token) aproximados.push([token, grande[idx]]);
  }

  return { score: comunes / chico.length, comunes, minimo: chico.length, aproximados };
}

/** Containment pelado. Atajo de `compararTokens(a, b).score`. */
export function containment(a: string[], b: string[]): number {
  return compararTokens(a, b).score;
}

// ── Índices sobre el padrón del portal ───────────────────────────────────────

interface IndicePadron {
  porRef: Map<string, TitularBase>;
  porNombre: Map<string, TitularBase[]>;
  /** Tokens y acrónimo precalculados por titular (evita recalcular 104 × 144 veces). */
  derivados: Map<string, { tokens: string[]; acronimo: string; nombreNorm: string }>;
}

function indexar(titulares: TitularBase[]): IndicePadron {
  const porRef = new Map<string, TitularBase>();
  const porNombre = new Map<string, TitularBase[]>();
  const derivados = new Map<string, { tokens: string[]; acronimo: string; nombreNorm: string }>();

  for (const titular of titulares) {
    for (const ref of titular.refs) {
      // Si dos titulares compartieran ref sería un dato corrupto en la base
      // (`softguard_ref` es @unique). Gana el primero y no se pisa en silencio.
      if (!porRef.has(ref)) porRef.set(ref, titular);
    }

    const nombreNorm = normalizarNombre(titular.nombre);
    if (nombreNorm) {
      const previos = porNombre.get(nombreNorm);
      if (previos) previos.push(titular);
      else porNombre.set(nombreNorm, [titular]);
    }

    derivados.set(titular.perfil_id, {
      tokens: tokens(titular.nombre),
      acronimo: acronimo(titular.nombre),
      nombreNorm,
    });
  }

  return { porRef, porNombre, derivados };
}

// ── Señales ──────────────────────────────────────────────────────────────────

/** Última palabra (sólo letras) del texto que precede al número, sin acentos. */
function palabraPrevia(previo: string): string | null {
  const m = /([a-zA-Z\u00c0-\u024f]+)[^a-zA-Z0-9]*$/.exec(previo);
  if (!m) return null;
  return m[1]
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Códigos de 3-4 dígitos presentes en el texto, sin repetir y en orden de
 * aparición. Se saltean los que vienen precedidos por una palabra que ya
 * explica el número ("Lote 142", "Ruta 174"): ahí el número es una dirección,
 * no un código de abonado.
 */
export function codigosEmbebidos(texto: string): string[] {
  const vistos = new Set<string>();
  for (const m of texto.matchAll(RE_CODIGO)) {
    if (m.index !== undefined) {
      const previa = palabraPrevia(texto.slice(0, m.index));
      if (previa && PALABRAS_QUE_NO_SON_CODIGO.has(previa)) continue;
    }
    vistos.add(m[1].padStart(4, "0"));
  }
  return [...vistos];
}

/**
 * Códigos del contacto que además EXISTEN como ref de algún titular.
 *
 * La doble condición (formato + existencia) es obligatoria: sin la segunda,
 * cualquier número suelto en el nombre del contacto —un lote, una ruta, un
 * año— se lee como código de abonado y produce un vínculo ALTA falso.
 */
function resolverCodigos(contacto: string, indice: IndicePadron): { codigo: string; titular: TitularBase }[] {
  const resueltos: { codigo: string; titular: TitularBase }[] = [];
  for (const codigo of codigosEmbebidos(contacto)) {
    const titular = indice.porRef.get(`${PREFIJO_REF}${codigo}`);
    if (titular) resueltos.push({ codigo, titular });
  }
  return resueltos;
}

function coincidePorAcronimo(a: { tokens: string[]; acronimo: string; nombreNorm: string }, b: typeof a): boolean {
  // `nombreNorm` une los tokens con espacio, así que si es igual al acrónimo
  // (que nunca tiene espacios) es porque el otro lado es un token único.
  const aHaciaB = a.acronimo.length >= LARGO_MINIMO_ACRONIMO && a.acronimo === b.nombreNorm;
  const bHaciaA = b.acronimo.length >= LARGO_MINIMO_ACRONIMO && b.acronimo === a.nombreNorm;
  return aHaciaB || bHaciaA;
}

// ── Armado de candidatos ─────────────────────────────────────────────────────

function nuevoCandidato(
  titular: TitularBase,
  senal: SenalMatch,
  score: number,
  detalle: string,
  evidenciaFragil = false,
): CandidatoTitular {
  return {
    perfil_id: titular.perfil_id,
    nombre: titular.nombre,
    cuentas_en_base: titular.cuentas,
    score,
    senal,
    detalle,
    evidencia_fragil: evidenciaFragil,
  };
}

/**
 * Orden de candidatos: score desc, después la señal más confiable, después
 * nombre y id para que el resultado sea estable entre corridas.
 *
 * LA CANTIDAD DE CUENTAS NO ENTRA ACÁ. Si entrara, cualquier cliente de una
 * cuenta empataría con cualquier otro cliente de una cuenta y el ranking
 * dejaría de medir parecido de nombre. Las cuentas se usan DESPUÉS, sólo para
 * confirmar un candidato ya elegido.
 */
function compararCandidatos(a: CandidatoTitular, b: CandidatoTitular): number {
  if (b.score !== a.score) return b.score - a.score;
  const prio = PRIORIDAD_SENAL[a.senal] - PRIORIDAD_SENAL[b.senal];
  if (prio !== 0) return prio;
  const porNombre = a.nombre.localeCompare(b.nombre, "es");
  if (porNombre !== 0) return porNombre;
  return a.perfil_id.localeCompare(b.perfil_id);
}

/** Se queda con la mejor señal por titular (un mismo titular puede llegar por varias). */
function mejorPorTitular(candidatos: CandidatoTitular[]): CandidatoTitular[] {
  const mejores = new Map<string, CandidatoTitular>();
  for (const candidato of candidatos) {
    const previo = mejores.get(candidato.perfil_id);
    if (!previo || compararCandidatos(candidato, previo) < 0) mejores.set(candidato.perfil_id, candidato);
  }
  return [...mejores.values()].sort(compararCandidatos);
}

// ── Propuesta por contacto (antes de resolver asignaciones) ──────────────────

interface PropuestaCruda {
  contacto: ContactoExterno;
  contactoNorm: string;
  confianza: ConfianzaMatch;
  /** Titular que la señal señala; todavía sin confirmar que esté libre. */
  intencionado: CandidatoTitular | null;
  candidatos: CandidatoTitular[];
  conflictoTitular: boolean;
}

function proponerParaContacto(contacto: ContactoExterno, titulares: TitularBase[], indice: IndicePadron): PropuestaCruda {
  const contactoNorm = normalizarNombre(contacto.contacto);
  const tokensContacto = tokens(contacto.contacto);
  const acronimoContacto = acronimo(contacto.contacto);
  const derivadoContacto = { tokens: tokensContacto, acronimo: acronimoContacto, nombreNorm: contactoNorm };

  const candidatos: CandidatoTitular[] = [];

  // 1. Código de abonado ─────────────────────────────────────────────────────
  const codigos = resolverCodigos(contacto.contacto, indice);
  const cuentaPorTitular = new Map<string, { titular: TitularBase; codigos: string[] }>();
  for (const { codigo, titular } of codigos) {
    const acumulado = cuentaPorTitular.get(titular.perfil_id);
    if (acumulado) acumulado.codigos.push(codigo);
    else cuentaPorTitular.set(titular.perfil_id, { titular, codigos: [codigo] });
  }
  for (const { titular, codigos: suyos } of cuentaPorTitular.values()) {
    const refs = suyos.map((c) => `${PREFIJO_REF}${c}`).join(", ");
    candidatos.push(nuevoCandidato(titular, "codigo_abonado", SCORE_POR_SENAL.codigo_abonado, `código en el nombre → ${refs}`));
  }

  // 2. Nombre exacto ─────────────────────────────────────────────────────────
  const exactos = contactoNorm ? (indice.porNombre.get(contactoNorm) ?? []) : [];
  for (const titular of exactos) {
    candidatos.push(
      nuevoCandidato(titular, "nombre_exacto", SCORE_POR_SENAL.nombre_exacto, `nombre normalizado idéntico: "${contactoNorm}"`),
    );
  }

  // 3. Acrónimo ──────────────────────────────────────────────────────────────
  const porAcronimo: TitularBase[] = [];
  if (tokensContacto.length > 0) {
    for (const titular of titulares) {
      const derivado = indice.derivados.get(titular.perfil_id);
      if (!derivado || derivado.tokens.length === 0) continue;
      if (!coincidePorAcronimo(derivadoContacto, derivado)) continue;
      porAcronimo.push(titular);
      const sigla = acronimoContacto === derivado.nombreNorm ? acronimoContacto : derivado.acronimo;
      candidatos.push(nuevoCandidato(titular, "acronimo", SCORE_POR_SENAL.acronimo, `acrónimo "${sigla}"`));
    }
  }

  // 4. Tokens (containment) ──────────────────────────────────────────────────
  let mejorContainment = 0;
  if (tokensContacto.length > 0) {
    for (const titular of titulares) {
      const derivado = indice.derivados.get(titular.perfil_id);
      if (!derivado || derivado.tokens.length === 0) continue;

      const cmp = compararTokens(tokensContacto, derivado.tokens);
      if (cmp.score < UMBRAL_BAJA) continue;

      mejorContainment = Math.max(mejorContainment, cmp.score);

      // Los pares aproximados van en el detalle porque son la diferencia entre
      // un parecido real y una casualidad: ver `"malvina"≈"malvinas"` escrito
      // le ahorra al humano abrir la ficha del cliente.
      const aprox = cmp.aproximados.map(([a, b]) => `"${a}"≈"${b}"`).join(", ");
      const detalle =
        `containment ${cmp.score.toFixed(2)} (${cmp.comunes}/${cmp.minimo} tokens` + (aprox ? `; ${aprox})` : ")");

      candidatos.push(
        nuevoCandidato(titular, "tokens", cmp.score, detalle, cmp.comunes === 1 && cmp.aproximados.length === 1),
      );
    }
  }

  const ordenados = mejorPorTitular(candidatos);

  // ── Confianza ─────────────────────────────────────────────────────────────
  // El orden de las señales es estricto: un código válido gana siempre, y
  // recién si no hay código se mira el nombre.
  if (cuentaPorTitular.size > 0) {
    // CONFLICTO DE TITULAR: los códigos de un mismo contacto caen en titulares
    // distintos. No es un error del matcher — es un hallazgo: o el contacto de
    // Treinta junta dos clientes, o las cuentas están mal atribuidas en el
    // portal. Se elige el mayoritario y se marca la bandera.
    const porCantidad = [...cuentaPorTitular.values()].sort((a, b) => {
      if (b.codigos.length !== a.codigos.length) return b.codigos.length - a.codigos.length;
      return a.titular.perfil_id.localeCompare(b.titular.perfil_id);
    });
    const ganador = porCantidad[0].titular;
    return {
      contacto,
      contactoNorm,
      confianza: "ALTA",
      intencionado: ordenados.find((c) => c.perfil_id === ganador.perfil_id) ?? null,
      candidatos: ordenados.slice(0, MAX_CANDIDATOS),
      conflictoTitular: cuentaPorTitular.size > 1,
    };
  }

  const base = { contacto, contactoNorm, candidatos: ordenados.slice(0, MAX_CANDIDATOS), conflictoTitular: false };

  if (exactos.length === 1) {
    const elegido = ordenados.find((c) => c.perfil_id === exactos[0].perfil_id) ?? null;
    return { ...base, confianza: "ALTA", intencionado: elegido };
  }

  // Dos titulares con el mismo nombre normalizado: el nombre ya no alcanza
  // para decidir, así que baja a revisión humana en vez de elegir al azar.
  if (exactos.length > 1) return { ...base, confianza: "MEDIA", intencionado: null };

  if (porAcronimo.length > 0) return { ...base, confianza: "MEDIA", intencionado: null };

  if (mejorContainment >= UMBRAL_MEDIA) return { ...base, confianza: "MEDIA", intencionado: null };
  if (mejorContainment >= UMBRAL_BAJA) return { ...base, confianza: "BAJA", intencionado: null };

  return { ...base, confianza: "SIN_CANDIDATO", intencionado: null, candidatos: [] };
}

// ── Entrada pública ──────────────────────────────────────────────────────────

/** Sin decisiones guardadas el reparto es el de siempre: nada tomado, nada liberado. */
const SIN_RESERVAS: ReservasPrevias = { titulares: new Set(), contactos: new Set() };

/**
 * Propone un titular del portal para cada contacto de Treinta.
 *
 * ASIGNACIÓN ESTABLE — un titular no se ofrece como `elegido` de dos contactos
 * distintos. Se resuelve en pasadas de prioridad decreciente, y dentro de cada
 * pasada por `contacto_norm` alfabético (no por el orden del archivo, que
 * cambia con cada export):
 *
 *   1. ALTA por código de abonado — la señal más dura, reserva primero.
 *   2. ALTA por nombre exacto.
 *   3. MEDIA_CONFIRMADA — parecido fuerte + misma cantidad de cuentas, sólo si
 *      ningún otro contacto reclama ese titular en las mismas condiciones y
 *      siempre que el parecido no se apoye en una única palabra aproximada.
 *
 * Si el titular que le tocaba a un contacto ya está reservado, ese contacto
 * BAJA a MEDIA con `elegido: null`: el titular sigue en su lista de candidatos
 * (con el motivo en `detalle`) para que lo resuelva un humano en la Fase 2.
 * Elegir al segundo mejor automáticamente sería adivinar.
 *
 * `reservas` es lo que un humano YA decidió (lo arma `reservasDeDecisiones`).
 * Sin ellas —el default— la salida es idéntica a la de la Fase 0. Con ellas el
 * reparto deja de ser ciego, y eso es todo el punto de guardar decisiones:
 *
 *   · `reservas.contactos` NO compiten: su vínculo lo pone la decisión. Así el
 *     titular que un contacto DESCARTADO tenía reservado QUEDA LIBRE para el
 *     contacto que sí corresponde, que sube solo a ALTA en vez de volver a
 *     pedir decisión humana todos los meses. Esa liberación es la mitad cara de
 *     la memoria: sin ella el trabajo manual se guardaba pero no se capitalizaba.
 *   · `reservas.titulares` sólo frena la pasada 3. Que un humano haya vinculado
 *     "Panadería Zaragoza" a Zaragoza Hnos no borra el código de abonado ni el
 *     nombre idéntico de otro contacto: dos fichas de Treinta del mismo cliente
 *     existen, y el informe las agrupa por titular en vez de esconder una.
 *
 * Un titular puede entonces terminar reclamado en firme por dos contactos —uno
 * por decisión y otro por señal dura—. `reconciliarBrecha` lo cuenta UNA vez y
 * `diferenciasPorTitular` los muestra juntos; el informe lo señala aparte para
 * que un humano confirme que son dos fichas del mismo cliente.
 *
 * La salida respeta el orden de entrada; el orden interno de proceso sólo
 * afecta quién gana un titular disputado.
 */
export function proponerVinculos(
  contactos: ContactoExterno[],
  titulares: TitularBase[],
  reservas: ReservasPrevias = SIN_RESERVAS,
): PropuestaVinculo[] {
  const indice = indexar(titulares);
  const crudas = contactos.map((contacto) => proponerParaContacto(contacto, titulares, indice));

  const porContacto = new Map<ContactoExterno, PropuestaCruda>();
  for (const cruda of crudas) porContacto.set(cruda.contacto, cruda);

  const ordenEstable = [...crudas].sort((a, b) => {
    const porNorm = a.contactoNorm.localeCompare(b.contactoNorm, "es");
    return porNorm !== 0 ? porNorm : a.contacto.contacto.localeCompare(b.contacto.contacto, "es");
  });

  // Los contactos ya decididos no juegan ninguna pasada: su vínculo lo pone la
  // decisión, y competir liberaría o bloquearía titulares por una señal que ya
  // no manda.
  const reservados = new Set<string>();
  const decidido = (cruda: PropuestaCruda) => reservas.contactos.has(cruda.contacto.contacto);
  const elegidos = new Map<ContactoExterno, CandidatoTitular>();
  const desplazados = new Set<ContactoExterno>();

  const reservar = (cruda: PropuestaCruda, candidato: CandidatoTitular): boolean => {
    if (reservados.has(candidato.perfil_id)) {
      desplazados.add(cruda.contacto);
      return false;
    }
    reservados.add(candidato.perfil_id);
    elegidos.set(cruda.contacto, candidato);
    return true;
  };

  // Pasada 1 y 2: las ALTA, primero por código y después por nombre exacto.
  for (const senal of ["codigo_abonado", "nombre_exacto"] as const) {
    for (const cruda of ordenEstable) {
      if (decidido(cruda)) continue;
      if (cruda.confianza !== "ALTA" || !cruda.intencionado) continue;
      if (cruda.intencionado.senal !== senal) continue;
      reservar(cruda, cruda.intencionado);
    }
  }

  // Pasada 3: promoción a MEDIA_CONFIRMADA. Cuatro condiciones, todas necesarias:
  //
  //   a) un único candidato en el tope del ranking (sin empate de score) —
  //      con empate la cantidad de cuentas no desempata nada, los dos podrían
  //      tener las mismas;
  //   b) su cantidad de cuentas coincide con la que factura Treinta;
  //   c) NINGÚN OTRO contacto lo reclama en las mismas condiciones;
  //   d) el parecido no se apoya en una única palabra aproximada.
  //
  // (c) evita la decisión arbitraria cuando hay dos reclamantes. Titulares de
  // nombre corto y genérico ("Andres", una cuenta) quedan al tope de varios
  // contactos distintos ("Afranchino Santiago Andres", "Aguirre Andrea",
  // "Anca Andres"), todos con una cuenta. Sin ese chequeo el primero en orden
  // alfabético se lleva el titular: una decisión arbitraria disfrazada de
  // confirmación automática.
  //
  // (d) cubre el caso que (c) NO cubre: un único reclamante equivocado. Un
  // titular de UN solo token ("Martinez", "Las Malvinas") da containment 1.00
  // contra cualquier contacto que traiga una palabra parecida, porque el
  // denominador es min(|A|,|B|) = 1. Así "Piana Malvina" reclamaba "Las
  // Malvinas" y "Ellemberguer Martín" reclamaba "Martinez" con score 1.00 y
  // discrepancia 0: el informe los daba por conciliados, el titular
  // desaparecía de la lista de revisión y el cliente de Treinta nunca se
  // detectaba como cliente sin cuenta. Con UNA sola palabra en común, esa
  // palabra tiene que ser idéntica.
  const aspirantes = new Map<string, PropuestaCruda[]>();
  for (const cruda of ordenEstable) {
    if (decidido(cruda)) continue;
    if (cruda.confianza !== "MEDIA" || cruda.candidatos.length === 0) continue;

    const mejor = cruda.candidatos[0];
    if (cruda.candidatos.filter((c) => c.score === mejor.score).length !== 1) continue;
    if (mejor.cuentas_en_base !== cruda.contacto.cuentas) continue;
    if (mejor.evidencia_fragil) continue;
    // (c) se extiende a las decisiones: un titular que un humano ya vinculó a
    // otro contacto está reclamado, y esta pasada existe justamente para no
    // confirmar sola cuando hay otro reclamante.
    if (reservados.has(mejor.perfil_id) || reservas.titulares.has(mejor.perfil_id)) continue;

    const previos = aspirantes.get(mejor.perfil_id);
    if (previos) previos.push(cruda);
    else aspirantes.set(mejor.perfil_id, [cruda]);
  }

  const confirmadas = new Set<ContactoExterno>();
  for (const [perfilId, reclamantes] of aspirantes) {
    if (reclamantes.length !== 1) continue;

    const cruda = reclamantes[0];
    reservados.add(perfilId);
    elegidos.set(cruda.contacto, cruda.candidatos[0]);
    confirmadas.add(cruda.contacto);
  }

  return contactos.map((contacto) => {
    const cruda = porContacto.get(contacto);
    if (!cruda) {
      // Defensivo: sólo pasaría si el llamador repitiera el mismo objeto.
      throw new Error(`No se generó propuesta para el contacto "${contacto.contacto}"`);
    }

    const elegido = elegidos.get(contacto) ?? null;
    let confianza: ConfianzaMatch = cruda.confianza;
    if (confirmadas.has(contacto)) confianza = "MEDIA_CONFIRMADA";
    else if (cruda.confianza === "ALTA" && !elegido) confianza = "MEDIA";

    const candidatos = desplazados.has(contacto)
      ? cruda.candidatos.map((c) =>
          c.perfil_id === cruda.intencionado?.perfil_id
            ? { ...c, detalle: `${c.detalle} — titular ya asignado a otro contacto` }
            : c,
        )
      : cruda.candidatos;

    return {
      contacto: contacto.contacto,
      contacto_norm: cruda.contactoNorm,
      cuentas_en_excel: contacto.cuentas,
      importe_en_excel: contacto.importe,
      confianza,
      elegido,
      candidatos,
      discrepancia: elegido ? contacto.cuentas - elegido.cuentas_en_base : null,
      conflicto_titular: cruda.conflictoTitular,
    };
  });
}
