/**
 * Qué cuentas le faltan al portal, y cuáles son.
 *
 * EL PROBLEMA QUE RESUELVE ESTE MÓDULO
 * La conciliación con Treinta contesta CUÁNTAS cuentas tiene cada cliente: si
 * Treinta le factura 2 y el portal tiene 1, falta una. Lo que Treinta NO dice
 * nunca es CUÁL falta, y sin eso no se puede dar de alta nada: `Cuenta` exige
 * `softguard_ref` (único, sin default) y una dirección, y ninguno de los dos
 * viene en la planilla de deudas.
 *
 * La otra mitad del dato está en SoftGuard, que es el sistema donde las cuentas
 * existen de verdad: el reporte de cuentas trae el código `ESI-####`, el nombre
 * y la dirección de cada una. Cruzando las dos fuentes —Treinta dice cuántas,
 * SoftGuard dice cuáles— el alta deja de ser un tipeo a ciegas y pasa a ser una
 * confirmación.
 *
 * NUNCA SE INVENTA UN CÓDIGO. Si una cuenta faltante no tiene candidata en el
 * reporte de SoftGuard, este módulo lo dice y ahí se termina: un `softguard_ref`
 * sintético ("MAN-0001") rompería para siempre el cruce con la central, que es
 * exactamente lo que se está construyendo.
 *
 * PURO: sin I/O, sin Prisma, sin `new Date()`. Se importa desde componentes de
 * cliente y desde acciones de servidor.
 *
 * SIN `import "server-only"`: vive en `src/lib/padron/`, que `scripts/` carga
 * bajo tsx.
 */

import { compararTokens } from "./matcheo";
import { normalizarNombre, tokens } from "./normalizar";

/**
 * Una cuenta tal como figura en el reporte de cuentas de SoftGuard.
 *
 * El tipo vive ACÁ y no junto al lector del archivo a propósito: es la entrada
 * del dominio, y así el bundle de cliente puede importar la lógica de propuesta
 * sin arrastrar la librería de planillas.
 */
export interface CuentaSoftguard {
  /** `Dealer/Cuenta` del reporte: "ESI-0147". Es la identidad. */
  ref: string;
  nombre: string;
  calle: string | null;
  localidad: string | null;
  provincia: string | null;
  codigoPostal: string | null;
}

/** Qué tan segura es la propuesta de alta para un titular. */
export type ConfianzaFaltante = "ALTA" | "MEDIA" | "SIN_CANDIDATA";

/**
 * Lo mínimo que se necesita saber de un titular con cuentas faltantes.
 *
 * Es una forma propia y no `DiferenciaTitular` de `informe.ts` para que este
 * módulo no dependa de cómo se calcula la diferencia: quien la calcule —el
 * informe de consola, la pantalla— la traduce a esto y listo.
 */
export interface TitularConFaltantes {
  perfil_id: string;
  /** Nombre del titular EN EL PORTAL. */
  titular: string;
  /** Nombres con los que Treinta le factura. Puede haber más de uno. */
  contactos: string[];
  /** Cuántas cuentas le factura Treinta de más que las que tiene el portal. */
  faltan: number;
}

/** Qué se propone hacer con las cuentas que le faltan a un titular. */
export interface PropuestaCuenta {
  perfil_id: string;
  titular: string;
  contactos: string[];
  faltan: number;
  confianza: ConfianzaFaltante;
  /**
   * Cuentas del reporte de SoftGuard que parecen ser de este titular y que el
   * portal no tiene. Una cuenta NUNCA se ofrece a dos titulares distintos.
   */
  candidatas: CuentaSoftguard[];
}

/**
 * Lo que se sacó en limpio del reporte de cuentas de SoftGuard.
 *
 * NO SE GUARDA EN NINGUNA TABLA, y es una decisión, no un olvido: el reporte es
 * una foto de la central que envejece en horas, y persistirlo obligaría a
 * mantener sincronizadas dos copias del mismo padrón. Vive lo que dura la
 * pantalla abierta; al recargar hay que volver a subirlo. Lo único que queda
 * escrito es lo que se DECIDE con él —el alta de una cuenta—, que sí es
 * transaccional y auditado.
 *
 * Los tipos del contrato de la acción viven acá y no en `tipos.ts` porque
 * `tipos.ts` es el que consume el matcheo, y hacerlo depender de este módulo
 * cerraría un ciclo de imports entre los dos.
 */
export interface AnalisisSoftguard {
  /** Nombre del archivo subido, para saber qué se está mirando. */
  archivo: string;
  /** Cuentas leídas del reporte, sin contar las internas de la central. */
  cuentasEnReporte: number;
  /** Cuántas de esas el portal no tiene. */
  cuentasNoImportadas: number;
  /** Cuentas internas de SoftGuard que se saltearon (ESI-0000 y compañía). */
  excluidas: number;
  /** Qué cuentas le corresponden a cada titular al que le faltan. */
  propuestas: PropuestaCuenta[];
}

/** Lo que devuelve la acción que lee el reporte de SoftGuard. */
export interface EstadoAnalisisSoftguard {
  error?: string;
  ok?: string;
  analisis?: AnalisisSoftguard;
}

/** Los agregados del tablero de la sección de diferencias. */
export interface ResumenDiferencias {
  /** Titulares con cualquier diferencia, en más o en menos. */
  titulares: number;
  /** Titulares a los que el portal les debe cuentas. */
  titularesConFaltantes: number;
  /** Cuántas cuentas le faltan al portal en total. */
  cuentasFaltantes: number;
  /** Titulares con más cuentas en el portal que en la planilla de Treinta. */
  titularesConSobrantes: number;
  /** Cuántas cuentas cobra el portal de más, en total. */
  cuentasSobrantes: number;
  /** Cuántas de las faltantes tienen una cuenta real de SoftGuard para dar de alta. */
  cuentasConCandidata: number;
  /** Cuántas faltantes NO tienen candidata: hace falta el código de abonado. */
  cuentasSinCandidata: number;
}

// ── Qué cuentas de SoftGuard no están en el portal ───────────────────────────

/**
 * Las cuentas que SoftGuard tiene y el portal no.
 *
 * La comparación es por `softguard_ref` exacto y no por nombre: la ref es la
 * identidad en los dos sistemas y es lo único que no se puede confundir. Se
 * normaliza a mayúsculas y sin espacios porque el reporte de SoftGuard baja como
 * HTML y arrastra espacios finos y `&nbsp;` en las celdas.
 *
 * Conserva el ORDEN del archivo y descarta las refs repetidas: un reporte con la
 * misma cuenta dos veces (pasa cuando se exporta con filtros encimados) no puede
 * terminar proponiendo dos altas del mismo código, que la base rechazaría por
 * `@unique` recién al guardar la segunda.
 */
export function cuentasNoImportadas(
  cuentasSoftguard: CuentaSoftguard[],
  refsEnPortal: Iterable<string>,
): CuentaSoftguard[] {
  const enPortal = new Set<string>();
  for (const ref of refsEnPortal) enPortal.add(normalizarRef(ref));

  const vistas = new Set<string>();
  const faltantes: CuentaSoftguard[] = [];

  for (const cuenta of cuentasSoftguard) {
    const ref = normalizarRef(cuenta.ref);
    if (!ref || enPortal.has(ref) || vistas.has(ref)) continue;
    vistas.add(ref);
    faltantes.push(cuenta);
  }

  return faltantes;
}

function normalizarRef(ref: string): string {
  return ref.replace(/\s+/g, "").toUpperCase();
}

// ── Propuesta de alta ────────────────────────────────────────────────────────

/**
 * Containment mínimo para dar por candidata a una cuenta de SoftGuard.
 *
 * Es el mismo umbral con el que `matcheo.ts` considera fuerte un parecido de
 * nombre (`UMBRAL_MEDIA`). No se afloja: acá el resultado NO es "mirá este
 * candidato" sino "este es el código que vas a dar de alta", y un código
 * equivocado ata la cuenta de otro cliente a este titular.
 */
const UMBRAL_CANDIDATA = 0.75;

/** Un parecido sostenido por una sola palabra APROXIMADA no alcanza. */
function evidenciaFragil(comparacion: { comunes: number; aproximados: unknown[] }): boolean {
  return comparacion.comunes === 1 && comparacion.aproximados.length === 1;
}

/**
 * Cuánto se parece el nombre de una cuenta de SoftGuard a alguno de los nombres
 * con los que se conoce a un titular. 0 = no se parece lo suficiente.
 *
 * Se compara contra el nombre del portal Y contra los de Treinta porque la
 * cuenta que falta es, por definición, la que NUNCA se importó: su nombre en
 * SoftGuard puede parecerse a cualquiera de los dos. "Julio Andres" en el portal
 * y "Andres Julio" en Treinta normalizan igual, pero "División Ruedas Nogoya" y
 * "Diaz Cesar" no, y la cuenta de SoftGuard puede estar a nombre de cualquiera
 * de las dos.
 */
function parecido(nombreCuenta: string, nombres: string[]): number {
  const tokensCuenta = tokens(nombreCuenta);
  if (tokensCuenta.length === 0) return 0;

  const normCuenta = normalizarNombre(nombreCuenta);
  let mejor = 0;

  for (const nombre of nombres) {
    const norm = normalizarNombre(nombre);
    if (norm && norm === normCuenta) return 1;

    const comparacion = compararTokens(tokensCuenta, tokens(nombre));
    if (comparacion.score < UMBRAL_CANDIDATA) continue;
    if (evidenciaFragil(comparacion)) continue;
    mejor = Math.max(mejor, comparacion.score);
  }

  return mejor;
}

/**
 * Para cada titular con cuentas faltantes, qué cuentas del reporte de SoftGuard
 * le corresponden.
 *
 * UNA CUENTA SE OFRECE A UN SOLO TITULAR. El reparto se resuelve por score
 * descendente y, a igual score, por ref: si "ESI-0190" se parece a dos titulares,
 * gana el parecido más fuerte y el otro queda como si no tuviera candidata. Sin
 * este reparto, dos altas distintas usarían el mismo código y la segunda moriría
 * contra el índice único DESPUÉS de que alguien la confirmó.
 *
 * NO SE RECORTA la lista de candidatas al número de faltantes. Que SoftGuard
 * tenga 3 cuentas sin importar de un titular al que le falta 1 es información,
 * no ruido: significa que hay que mirar cuál de las tres, y esa es justamente la
 * diferencia entre `ALTA` (cuadra exacto) y `MEDIA` (hay que elegir).
 *
 * `faltan <= 0` se ignora: el portal con cuentas de más no se arregla dando de
 * alta nada.
 */
export function proponerCuentasFaltantes(
  diferencias: TitularConFaltantes[],
  noImportadas: CuentaSoftguard[],
): PropuestaCuenta[] {
  const conFaltantes = diferencias.filter((d) => d.faltan > 0);

  // Todos los pares (titular, cuenta) que superan el umbral, del más parecido al
  // menos. El desempate por ref y por perfil_id hace el reparto DETERMINISTA:
  // la misma entrada da siempre la misma propuesta, corrida tras corrida.
  const pares: { perfil_id: string; cuenta: CuentaSoftguard; score: number }[] = [];
  for (const diferencia of conFaltantes) {
    const nombres = [diferencia.titular, ...diferencia.contactos];
    for (const cuenta of noImportadas) {
      const score = parecido(cuenta.nombre, nombres);
      if (score > 0) pares.push({ perfil_id: diferencia.perfil_id, cuenta, score });
    }
  }

  pares.sort(
    (a, b) =>
      b.score - a.score ||
      a.cuenta.ref.localeCompare(b.cuenta.ref, "es") ||
      a.perfil_id.localeCompare(b.perfil_id),
  );

  const tomadas = new Set<string>();
  const porTitular = new Map<string, CuentaSoftguard[]>();
  for (const par of pares) {
    const ref = normalizarRef(par.cuenta.ref);
    if (tomadas.has(ref)) continue;
    tomadas.add(ref);
    const previas = porTitular.get(par.perfil_id);
    if (previas) previas.push(par.cuenta);
    else porTitular.set(par.perfil_id, [par.cuenta]);
  }

  return conFaltantes.map((diferencia) => {
    const candidatas = (porTitular.get(diferencia.perfil_id) ?? [])
      .slice()
      .sort((a, b) => a.ref.localeCompare(b.ref, "es"));

    return {
      perfil_id: diferencia.perfil_id,
      titular: diferencia.titular,
      contactos: diferencia.contactos,
      faltan: diferencia.faltan,
      confianza: confianzaDe(candidatas.length, diferencia.faltan),
      candidatas,
    };
  });
}

/**
 * ALTA sólo cuando la cantidad CUADRA EXACTO: SoftGuard tiene tantas cuentas sin
 * importar de este titular como las que Treinta factura de más. Ahí no hay nada
 * que elegir y el alta es una confirmación.
 *
 * Con candidatas pero sin cuadrar es MEDIA: alguien tiene que decidir cuál de
 * las tres, o aceptar que falta una que SoftGuard tampoco tiene.
 */
function confianzaDe(candidatas: number, faltan: number): ConfianzaFaltante {
  if (candidatas === 0) return "SIN_CANDIDATA";
  return candidatas === faltan ? "ALTA" : "MEDIA";
}

// ── Renombrar el titular ─────────────────────────────────────────────────────

/**
 * Le saca a un nombre de Treinta los códigos de abonado que arrastra.
 *
 * En el export real varios contactos vienen como "Diaz Cesar 0145-0168-0169":
 * el nombre y, pegados, los códigos de sus cuentas. Proponer ESO como nombre del
 * cliente en el portal sería empeorar el dato en vez de arreglarlo — y encima el
 * matcheo lee esos números como códigos de abonado, así que dejarlos escritos en
 * el padrón los volvería permanentes.
 *
 * El corte de 3 dígitos es el mismo que usa `matcheo.ts` para reconocer un
 * código: con 2 dígitos "Ruta 11" perdería el 11, que es parte del nombre.
 */
function sinCodigos(nombre: string): string {
  return (
    nombre
      .replace(/(?<!\d)\d{3,4}(?!\d)/g, "")
      // Guiones que quedaron colgando entre códigos borrados ("Cesar --").
      .replace(/\s*[-–—]\s*(?=[-–—]|$)/g, " ")
      .replace(/[\s,;]+/g, " ")
      .replace(/^[\s\-–—,;]+|[\s\-–—,;]+$/g, "")
      .trim()
  );
}

/**
 * El nombre de Treinta con el que convendría renombrar al titular del portal, o
 * `null` si no hay nada que ganar.
 *
 * Para qué sirve: cuando el portal guarda el nombre de la sucursal ("División
 * Ruedas Nogoya") y Treinta el de la persona ("Diaz Cesar"), los dos sistemas
 * hablan idiomas distintos y el vínculo del mes que viene vuelve a depender de
 * una decisión guardada a mano. Con los dos nombres iguales se resuelve solo.
 *
 * Devuelve null cuando:
 *   · algún contacto de Treinta YA significa lo mismo que el titular ("Andres
 *     Julio" contra "Julio Andres"): renombrar no cambiaría nada;
 *   · hay más de un contacto: no hay UN nombre para proponer, y elegir uno sería
 *     adivinar cuál de las dos fichas de Treinta es la buena;
 *   · lo que queda del contacto, sin los códigos, no tiene ninguna palabra
 *     significativa.
 */
export function renombreSugerido(titular: string, contactos: string[]): string | null {
  if (contactos.length !== 1) return null;

  const contacto = sinCodigos(contactos[0]);
  const normContacto = normalizarNombre(contacto);
  if (!normContacto) return null;
  if (normContacto === normalizarNombre(titular)) return null;

  return contacto;
}

// ── Agregados ────────────────────────────────────────────────────────────────

/** Un titular con diferencia, en cualquiera de los dos sentidos. */
export interface DiferenciaContada {
  /** `cuentas en Treinta − cuentas en el portal`. Nunca 0 en esta lista. */
  diferencia: number;
}

/**
 * Los números que resumen la sección: cuántos titulares no cuadran, cuántas
 * cuentas hay en juego, y de las que faltan cuántas se pueden resolver con el
 * reporte de SoftGuard y cuántas necesitan que alguien traiga el código.
 *
 * `propuestas` vacío (todavía no se subió el reporte de SoftGuard) da
 * `cuentasConCandidata: 0`: es literalmente cierto —no hay ninguna candidata—, y
 * la pantalla es la que tiene que decir que el motivo es que falta el archivo y
 * no que los datos no existan.
 */
export function resumirDiferencias(
  diferencias: DiferenciaContada[],
  propuestas: PropuestaCuenta[],
): ResumenDiferencias {
  const faltantes = diferencias.filter((d) => d.diferencia > 0);
  const sobrantes = diferencias.filter((d) => d.diferencia < 0);

  const cuentasFaltantes = faltantes.reduce((a, d) => a + d.diferencia, 0);
  // Una candidata de más no tapa una faltante que no existe: si SoftGuard trae 3
  // cuentas sin importar de un titular al que le falta 1, resuelta hay 1.
  const cuentasConCandidata = propuestas.reduce((a, p) => a + Math.min(p.candidatas.length, p.faltan), 0);

  return {
    titulares: diferencias.length,
    titularesConFaltantes: faltantes.length,
    cuentasFaltantes,
    titularesConSobrantes: sobrantes.length,
    cuentasSobrantes: sobrantes.reduce((a, d) => a - d.diferencia, 0),
    cuentasConCandidata,
    cuentasSinCandidata: cuentasFaltantes - cuentasConCandidata,
  };
}
