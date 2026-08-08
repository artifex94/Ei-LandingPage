/**
 * Tipos compartidos de la auditoría del padrón (Treinta ↔ portal).
 *
 * Viven en un archivo aparte a propósito: un archivo `"use server"` no puede
 * re-exportar tipos (`export type { X }` compila con tsc y eslint pero rompe
 * `next build` con Turbopack), así que la pantalla de decisiones va a importar
 * los tipos DESDE ACÁ y las acciones desde su propio módulo.
 *
 * SIN `import "server-only"`: lo importa `scripts/auditar-padron.ts` bajo tsx.
 */

/**
 * Por qué se propuso un titular. Ordenadas de más a menos confiable.
 *
 * `decision_previa` NO la produce el matcher: la agrega `aplicarDecisiones`
 * cuando un contacto nuevo normaliza igual que otro que un humano YA vinculó
 * ("Perez Juan" después de haber decidido "Juan Perez"). Es una sugerencia para
 * el humano, no una señal de parecido de nombre contra el padrón.
 */
export type SenalMatch = "codigo_abonado" | "nombre_exacto" | "acronimo" | "tokens" | "decision_previa";

/**
 * Qué tan seguro es el vínculo propuesto.
 * - DECIDIDA: lo resolvió un humano y quedó guardado; gana sobre toda señal.
 * - ALTA: se puede aplicar sin preguntar (código de abonado o nombre idéntico).
 * - MEDIA_CONFIRMADA: parecido fuerte Y la cantidad de cuentas coincide.
 * - MEDIA / BAJA: hay candidatos, decide un humano.
 * - SIN_CANDIDATO: no se parece a nadie del padrón del portal.
 */
export type ConfianzaMatch = "DECIDIDA" | "ALTA" | "MEDIA_CONFIRMADA" | "MEDIA" | "BAJA" | "SIN_CANDIDATO";

/**
 * En qué quedó la revisión humana de un contacto externo.
 *
 * Es un espejo LITERAL del enum `EstadoVinculoExterno` de Prisma, escrito a
 * mano para que `src/lib/padron/` no dependa del cliente generado: estos
 * módulos los carga `scripts/auditar-padron.ts` bajo tsx y tienen que poder
 * testearse sin base. La sincronización no queda librada a la disciplina: el
 * script asigna el enum de Prisma a este tipo al leer las filas, así que un
 * estado nuevo en la base rompe el typecheck hasta que se agregue acá.
 */
export type EstadoDecision = "PENDIENTE" | "VINCULADO" | "DESCARTADO" | "SIN_CLIENTE" | "IGNORADO";

/** Un contacto tal como lo factura Treinta, ya agrupado por período. */
export interface ContactoExterno {
  contacto: string;
  cuentas: number;
  importe: number;
  /** Números de fila en la planilla, para poder rastrear el origen. */
  filas: number[];
}

/** Un titular del portal con lo mínimo para poder matchearlo. */
export interface TitularBase {
  perfil_id: string;
  nombre: string;
  telefono: string | null;
  /** `softguard_ref` de sus cuentas no dadas de baja (ej. "ESI-0147"). */
  refs: string[];
  cuentas: number;
}

/** Un titular propuesto para un contacto, con el porqué. */
export interface CandidatoTitular {
  perfil_id: string;
  nombre: string;
  cuentas_en_base: number;
  score: number;
  senal: SenalMatch;
  detalle: string;
  /**
   * Todo el parecido se apoya en UNA sola palabra y encima aproximada
   * ("malvina" ≈ "malvinas", "martin" ≈ "martinez"). Sirve para ofrecer el
   * candidato, NO para confirmarlo solo: un titular del portal con un único
   * token significativo ("Martinez", "Andres", "Las Malvinas") da containment
   * 1.00 contra cualquier contacto que traiga una palabra parecida.
   */
  evidencia_fragil: boolean;
}

/**
 * Lo que una decisión humana YA se llevó, para que el matcher no lo reparta de
 * nuevo en esta corrida.
 *
 * Existe porque el matcher corre ANTES que las decisiones y su asignación
 * estable (un titular no se ofrece a dos contactos) se calculaba a ciegas: si un
 * humano descartaba el contacto que había ganado un titular, el titular quedaba
 * igual de bloqueado para el contacto que sí correspondía, corrida tras corrida.
 * Con estas dos listas el matcher reparte sabiendo qué está tomado y qué se
 * liberó, sin que el módulo de matcheo tenga que saber qué es una decisión.
 */
export interface ReservasPrevias {
  /**
   * `perfil_id` que una decisión VINCULADO ya reclamó. Frena la CONFIRMACIÓN
   * AUTOMÁTICA de otro contacto sobre ese titular (MEDIA_CONFIRMADA), que se
   * apoya justamente en que "nadie más lo reclama" — y una decisión humana es
   * el reclamo más fuerte que hay. No frena las señales duras: un código de
   * abonado o un nombre idéntico son evidencia sobre ESE contacto y no dejan de
   * serlo porque otro contacto haya sido decidido.
   */
  titulares: ReadonlySet<string>;
  /**
   * `ContactoExterno.contacto` con decisión firme: no compite por ningún
   * titular. Su vínculo lo pone la decisión, no el parecido de nombre.
   */
  contactos: ReadonlySet<string>;
}

/**
 * Un vínculo tal como está guardado, con lo que la pantalla necesita mostrar y
 * lo que necesita para poder deshacerlo.
 *
 * `decidido_en` viaja como texto YA FORMATEADO y no como `Date`: lo arma el
 * servidor con el huso de Argentina fijo, así el cliente no vuelve a formatear
 * con el huso del navegador y no hay dos versiones de la misma hora.
 */
export interface VinculoGuardado {
  id: string;
  contacto_externo: string;
  estado: EstadoDecision;
  perfil_id: string | null;
  /** Nombre del titular vinculado, o null si el vínculo no apunta a ninguno. */
  perfil_nombre: string | null;
  notas: string | null;
  decidido_por: string | null;
  decidido_en: string | null;
}

/** La propuesta completa para un contacto de Treinta. */
export interface PropuestaVinculo {
  contacto: string;
  contacto_norm: string;
  cuentas_en_excel: number;
  importe_en_excel: number;
  confianza: ConfianzaMatch;
  /** Sólo se completa en ALTA y MEDIA_CONFIRMADA; en el resto decide un humano. */
  elegido: CandidatoTitular | null;
  /** Top candidatos por score descendente (vacío si no hay ninguno). */
  candidatos: CandidatoTitular[];
  /** `cuentas_en_excel - cuentas_en_base` del elegido; null si no hay elegido. */
  discrepancia: number | null;
  /** Los códigos del contacto resuelven a titulares DISTINTOS: hallazgo de auditoría. */
  conflicto_titular: boolean;
}

// ── Contrato de las acciones de la pantalla ──────────────────────────────────
//
// Viven acá y no en `src/app/admin/padron/actions.ts` por lo mismo que explica
// el encabezado de este archivo: un módulo `"use server"` sólo puede exportar
// funciones asíncronas.

/**
 * Lo que devuelve cualquier acción del padrón, para `useActionState`.
 *
 * Se llena UNO de los dos campos: `error` con lo que salió mal en criollo, u
 * `ok` con lo que efectivamente se guardó. Nunca los dos.
 */
export interface EstadoAccionPadron {
  error?: string;
  ok?: string;
}

/** Qué se resolvió sobre un contacto. `vincular` es la única que pide titular. */
export type AccionDecision = "vincular" | "descartar" | "sin_cliente" | "ignorar";
