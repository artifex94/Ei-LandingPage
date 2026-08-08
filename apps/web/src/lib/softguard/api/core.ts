/**
 * Núcleo del anti-corruption layer sobre la suite web de SoftGuard (:8080).
 *
 * Este archivo es la ÚNICA pieza que conoce el dialecto de transporte de la
 * suite: login OAuth por cookies, header X-Requested-With, formato de listas
 * ExtJS {success,total,rows} y las rarezas de sus datos (fechas US/ISO,
 * padding de espacios, sentinel 1/1/1900). Los adaptadores por módulo
 * (monitoreo.ts, crm.ts, sistema.ts, …) consumen `restGetTodo` (listas
 * paginadas de verdad) o `restGet` (una sola página, para los `*Count`) y los
 * helpers de normalización, y exponen tipos limpios del dominio del portal.
 *
 * ── Flujo de login ────────────────────────────────────────────────────────────
 * GET  /                  → cookie ASP.NET_SessionId
 * POST /OAuthLogin.ashx   (username, password, ClientId, cDealer) → 302 con
 *                         Location=/OAuthCallback.ashx?...&Code=XXX (sin reCAPTCHA)
 * GET  <callback>         → Set-Cookie: OAuth_Token (bearer de sesión, ~30 min)
 * Auth por request: cookie OAuth_Token + X-Requested-With: XMLHttpRequest
 *
 * ── Config (env) ──────────────────────────────────────────────────────────────
 * SOFTGUARD_API_BASE       http://<host>:8080
 * SOFTGUARD_API_USER       usuario de la suite web
 * SOFTGUARD_API_PASS       clave
 * SOFTGUARD_API_CLIENT_ID  GUID del cliente (campo oculto ClientId del login)
 * SOFTGUARD_API_TIMEOUT_MS opcional (default 15000)
 *
 * REGLA DEL PRODUCTO: SOLO LECTURA. Ningún adaptador escribe contra SoftGuard;
 * el procesamiento de eventos y la gestión se hacen en la suite hasta nuevo aviso.
 */

// ── Configuración ──────────────────────────────────────────────────────────────

export interface WebApiConfig {
  base: string;
  user: string;
  pass: string;
  clientId: string;
  timeoutMs: number;
}

export function readConfig(): WebApiConfig {
  return {
    base:      (process.env.SOFTGUARD_API_BASE ?? "").replace(/\/$/, ""),
    user:       process.env.SOFTGUARD_API_USER ?? "",
    pass:       process.env.SOFTGUARD_API_PASS ?? "",
    clientId:   process.env.SOFTGUARD_API_CLIENT_ID ?? "",
    timeoutMs:  parseInt(process.env.SOFTGUARD_API_TIMEOUT_MS ?? "15000", 10),
  };
}

/** true cuando hay base + usuario + clave. Mientras sea false, no usar el adaptador. */
export function softguardWebApiConfigured(): boolean {
  const c = readConfig();
  return Boolean(c.base && c.user && c.pass);
}

/**
 * Descarta la sesión cacheada → el próximo request hace login fresco.
 * Usar para reconexión manual tras mantenimientos/microcortes de la central.
 */
export function invalidateWebApiSession(): void {
  globalForSgApi._sgApiCookie = undefined;
}

// ── Sesión (cookie OAuth_Token cacheada en el proceso) ───────────────────────────

const globalForSgApi = globalThis as unknown as {
  _sgApiCookie: { value: string; expiresAt: number } | undefined;
};

export function withTimeout(timeoutMs: number): { signal: AbortSignal; done: () => void } {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  return { signal: ctrl.signal, done: () => clearTimeout(t) };
}

function parseSetCookie(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  // getSetCookie() (Node 18.14+) devuelve cada Set-Cookie por separado.
  const raw = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.()
    ?? (headers.get("set-cookie") ? [headers.get("set-cookie") as string] : []);
  for (const line of raw) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return out;
}

/**
 * Hace el flujo de login completo y devuelve el header Cookie a usar en cada request.
 * Cachea la cookie ~25 min (la sesión ASP.NET suele durar 30).
 */
export async function getSessionCookie(c: WebApiConfig): Promise<string> {
  const cached = globalForSgApi._sgApiCookie;
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const cookies: Record<string, string> = {};
  const cookieHeader = () => Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");

  // 1. GET / → ASP.NET_SessionId
  {
    const { signal, done } = withTimeout(c.timeoutMs);
    try {
      const res = await fetch(`${c.base}/`, { signal, redirect: "manual" });
      Object.assign(cookies, parseSetCookie(res.headers));
    } finally { done(); }
  }

  // 2. POST /OAuthLogin.ashx → 302 con Location (?Code=...)
  let callbackPath = "";
  {
    const { signal, done } = withTimeout(c.timeoutMs);
    try {
      const body = new URLSearchParams({
        username: c.user, password: c.pass, ClientId: c.clientId, cDealer: "",
      });
      const res = await fetch(`${c.base}/OAuthLogin.ashx`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookieHeader() },
        body,
        redirect: "manual",
        signal,
      });
      Object.assign(cookies, parseSetCookie(res.headers));
      const loc = res.headers.get("location") ?? "";
      if (!loc) throw new Error("login sin redirect — credenciales inválidas o reCAPTCHA");
      callbackPath = loc.startsWith("http") ? loc : `${c.base}${loc}`;
    } finally { done(); }
  }

  // 3. GET callback → Set-Cookie: OAuth_Token
  {
    const { signal, done } = withTimeout(c.timeoutMs);
    try {
      const res = await fetch(callbackPath, {
        headers: { Cookie: cookieHeader() },
        redirect: "manual",
        signal,
      });
      Object.assign(cookies, parseSetCookie(res.headers));
    } finally { done(); }
  }

  if (!cookies.OAuth_Token) throw new Error("no se obtuvo OAuth_Token tras el login");

  const value = cookieHeader();
  globalForSgApi._sgApiCookie = { value, expiresAt: Date.now() + 25 * 60_000 };
  return value;
}

// ── Cliente REST ─────────────────────────────────────────────────────────────────

export interface RestList<T> { success: boolean; total: number; rows: T[] }

/**
 * GET autenticado con auto-recuperación: si la sesión se cayó (HTTP de error
 * o respuesta no-JSON — típico tras mantenimientos/microcortes de la central),
 * invalida la cookie cacheada y reintenta UNA vez con login fresco.
 */
export async function restGet<T>(
  c: WebApiConfig,
  path: string,
  params: Record<string, string | number> = {},
  esReintento = false,
): Promise<RestList<T>> {
  const cookie = await getSessionCookie(c);
  const qs = new URLSearchParams({ _dc: String(Date.now()), ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const { signal, done } = withTimeout(c.timeoutMs);
  let sesionCaida: string;
  try {
    const res = await fetch(`${c.base}${path}?${qs}`, {
      headers: { Cookie: cookie, "X-Requested-With": "XMLHttpRequest", Accept: "application/json" },
      signal,
    });
    const ct = res.headers.get("content-type") ?? "";
    if (res.ok && ct.includes("json")) {
      return (await res.json()) as RestList<T>;
    }
    sesionCaida = res.ok ? "respuesta no-JSON (sesión expirada?)" : `HTTP ${res.status}`;
  } finally { done(); }

  globalForSgApi._sgApiCookie = undefined;
  if (!esReintento) return restGet<T>(c, path, params, true);
  throw new Error(`SoftGuard API GET ${path} → ${sesionCaida}`);
}

// ── Paginación real de las grillas ExtJS ─────────────────────────────────────────
//
// Las grillas de la suite responden {success, total, rows}: `total` es CUÁNTAS
// FILAS HAY y `rows` la página que se pidió. Un solo request con `limit=N` que
// ignore `total` es una lista silenciosamente cortada: llega con HTTP 200 y
// JSON válido, así que `restGet` (que solo reintenta ante HTTP de error o body
// no-JSON) la da por buena. `restGetTodo` recorre las páginas y, cuando no
// puede juntar todo, LO DICE (`completo: false`) en vez de mentir.

/**
 * Filas por request cuando el llamador no fija tamaño.
 *
 * 500 es el orden de magnitud que las propias grillas de la suite manejan sin
 * demorar la respuesta más allá del timeout (15 s por default). Cada adaptador
 * puede subirlo: los que hoy entran en un solo request (catálogo de códigos,
 * padrón de cuentas) conservan su tamaño histórico para NO convertir una
 * llamada en varias contra la central de monitoreo.
 */
export const TAMANIO_PAGINA_DEFAULT = 500;

/**
 * Tope de páginas por llamada. NO es una preferencia: es la guarda que impide
 * que el portal martille la central en loop.
 *
 * Un `total` corrupto (la grilla informa 9.999.999) o un endpoint que ignora
 * `start` harían pedir páginas para siempre — contra la central de monitoreo
 * de un negocio en producción, y desde un cron que corre cada 5 minutos. 20
 * páginas acotan las dos cosas a la vez:
 *   - VOLUMEN: con los tamaños de página que usa el ACL (50–5000 filas) el
 *     techo va de 1.000 a 100.000 filas, dos o tres órdenes de magnitud por
 *     encima de lo que esta central tiene (≈200 cuentas, cientos de códigos,
 *     decenas de órdenes). Ninguna lista legítima del portal llega ahí.
 *   - LATENCIA: 20 requests secuenciales acotan el peor caso del cron aunque
 *     cada uno agote su timeout.
 * Si alguna lista real llegara al tope, el resultado sale con `completo: false`
 * y el llamador lo reporta — que es exactamente el punto de todo esto.
 */
export const MAX_PAGINAS_DEFAULT = 20;

/** Resultado crudo de recorrer todas las páginas de una grilla. */
export interface ListaPaginada<T> {
  rows: T[];
  /** Filas que la central dice tener, corregido a `rows.length` si declaró menos. */
  total: number;
  /** true solo si se juntó lo que `total` prometía. */
  completo: boolean;
  /** Páginas efectivamente pedidas (diagnóstico). */
  paginas: number;
}

/**
 * Envoltorio de TODA lista que el ACL trae de la central.
 *
 * Una sola forma para los siete adaptadores: los datos ya normalizados más el
 * metadato de integridad. El llamador decide qué hacer con una lista
 * incompleta (abortar, degradar, avisar); lo que la capa REST no hace nunca es
 * devolverla como si estuviera entera.
 */
export interface RespuestaSoftguard<T> {
  /** Datos ya normalizados por el adaptador (array, mapa, lo que exponga). */
  datos: T;
  /** Filas que la central informa tener para el pedido. */
  total: number;
  /** false = la lista vino INCOMPLETA (falta parte de lo que la central declara). */
  completo: boolean;
}

/**
 * Huella de una fila para detectar páginas repetidas.
 *
 * Las filas de estas grillas son registros con clave única (`rec_iid`,
 * `cue_ncuenta`, `stc_inumero`, `cod_ccodigo`…), así que dos filas idénticas
 * campo por campo son LA MISMA fila servida dos veces, no dos registros
 * distintos. El orden de claves viene del JSON de la respuesta y es estable
 * entre páginas, así que serializar alcanza.
 */
function huellaFila(fila: unknown): string {
  try {
    return JSON.stringify(fila) ?? "undefined";
  } catch {
    return String(fila);
  }
}

/**
 * Trae TODAS las páginas de una grilla ExtJS.
 *
 * Pide `page`/`start`/`limit` como los manda la UI oficial (y como los mandaba
 * cada fetcher del ACL: `page` en base 1, `start` en filas) hasta juntar las
 * `total` filas que la grilla informa, o hasta que alguna guarda corte.
 *
 * `params` viaja tal cual a cada request; `page`, `start` y `limit` los pone
 * esta función (si el llamador los mandara, se pisan a propósito).
 *
 * Cortes posibles:
 *   - se juntó `total`                        → completo: true
 *   - una página vino VACÍA (fin de datos)    → completo si ya se tenía `total`
 *   - una página no trajo ninguna fila nueva  → completo: false (ver abajo)
 *   - se agotó `maxPaginas`                   → completo: false
 *
 * Un error de red/sesión que sobreviva al reintento de `restGet` PROPAGA y
 * tira toda la llamada: media lista con `completo: false` sería indistinguible
 * de una lista cortada por la central, y los llamadores ya saben degradar
 * ante una excepción.
 */
export async function restGetTodo<T>(
  c: WebApiConfig,
  path: string,
  params: Record<string, string | number> = {},
  opts: { tamanioPagina?: number; maxPaginas?: number } = {},
): Promise<ListaPaginada<T>> {
  const tamanioPagina = Math.max(1, Math.trunc(opts.tamanioPagina ?? TAMANIO_PAGINA_DEFAULT));
  const maxPaginas    = Math.max(1, Math.trunc(opts.maxPaginas ?? MAX_PAGINAS_DEFAULT));

  const rows: T[] = [];
  const vistas = new Set<string>();
  let totalDeclarado: number | null = null;
  let paginas  = 0;
  let completo = false;

  /**
   * `total` sirve de objetivo SOLO si es un número no negativo que no declara
   * menos filas de las que la grilla ya entregó. Ausente, NaN, negativo o más
   * chico que lo acumulado = dato inconsistente: se descarta como objetivo (el
   * corte pasa a depender del fin real de los datos) y el `total` devuelto se
   * corrige a las filas realmente traídas.
   */
  const objetivo = (): number | null =>
    totalDeclarado !== null && totalDeclarado >= rows.length ? totalDeclarado : null;

  for (let pagina = 1; pagina <= maxPaginas; pagina++) {
    const res = await restGet<T>(c, path, {
      ...params,
      page:  pagina,
      start: (pagina - 1) * tamanioPagina,
      limit: tamanioPagina,
    });
    paginas = pagina;

    const t = Number(res?.total);
    if (Number.isFinite(t) && t >= 0) totalDeclarado = Math.trunc(t);

    const lote = Array.isArray(res?.rows) ? res.rows : [];

    // Fin real de los datos: la central no tiene más filas para este pedido.
    // Sin objetivo confiable esto ES el final; con objetivo, entregó menos de
    // lo que prometió y la lista queda incompleta.
    if (lote.length === 0) {
      const meta = objetivo();
      completo = meta === null || rows.length >= meta;
      break;
    }

    let nuevas = 0;
    for (const fila of lote) {
      const huella = huellaFila(fila);
      if (vistas.has(huella)) continue;
      vistas.add(huella);
      rows.push(fila);
      nuevas++;
    }

    // SIN PROGRESO: la página trajo filas pero TODAS ya estaban. Es la firma
    // de un endpoint que ignora `start` y sirve siempre la misma página —
    // seguir pidiendo sería martillar la central para acumular duplicados y
    // no terminar nunca. Se corta acá y la lista se declara incompleta: si
    // hubiéramos llegado al objetivo, el corte de arriba ya habría salido con
    // completo: true.
    if (nuevas === 0) {
      completo = false;
      break;
    }

    const meta = objetivo();
    if (meta !== null && rows.length >= meta) {
      completo = true;
      break;
    }
  }

  return {
    rows,
    // La grilla puede declarar menos de lo que entregó: las filas en mano son
    // un piso duro, el total nunca puede quedar por debajo.
    total: Math.max(totalDeclarado ?? 0, rows.length),
    completo,
    paginas,
  };
}

// ── Normalización (las rarezas de los datos de SoftGuard) ───────────────────────

/** String con trim; null/undefined → "". SoftGuard rellena con espacios ("0175      "). */
export function s(v: unknown): string { return v == null ? "" : String(v).trim(); }

export function num(v: unknown): number | null { const x = Number(v); return Number.isFinite(x) ? x : null; }

/**
 * Ref de cuenta en el formato del portal: "ESI-0175" (linea-cuenta).
 * SoftGuard devuelve linea y número por separado (con padding de espacios).
 */
export function refCuenta(linea: unknown, ncuenta: unknown): string {
  const l = s(linea);
  const n = s(ncuenta);
  return l ? `${l}-${n}` : n;
}

/**
 * Fechas de SoftGuard: ISO ("2026-06-10T18:21:00") o US ("8/27/2009 1:01:41 PM").
 * Vacío, inválida o el sentinel 1/1/1900 ("sin dato") → null.
 */
export function fecha(v: unknown): Date | null {
  const str = s(v);
  if (!str) return null;
  const d = new Date(str);
  if (!Number.isFinite(d.getTime()) || d.getFullYear() < 1950) return null;
  return d;
}
