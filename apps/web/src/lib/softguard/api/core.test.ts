import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  s,
  num,
  fecha,
  refCuenta,
  readConfig,
  restGet,
  restGetTodo,
  invalidateWebApiSession,
  softguardWebApiConfigured,
} from "./core";
import { fakeRes, restList, mockSoftguardFetch, stubSoftguardEnv } from "./fixtures";

// ── Normalización (las rarezas de los datos de SoftGuard) ─────────────────────

describe("s — string con trim", () => {
  it("recorta el padding de espacios de SoftGuard", () => {
    expect(s("0175      ")).toBe("0175");
    expect(s("  ESI ")).toBe("ESI");
  });

  it("null/undefined → cadena vacía", () => {
    expect(s(null)).toBe("");
    expect(s(undefined)).toBe("");
  });

  it("números → string", () => {
    expect(s(481223)).toBe("481223");
  });
});

describe("num — número o null", () => {
  it("parsea números que vienen como string", () => {
    expect(num("2")).toBe(2);
    expect(num("15000.50")).toBe(15000.5);
    expect(num(7)).toBe(7);
  });

  it("basura no numérica → null", () => {
    expect(num("N/A")).toBeNull();
    expect(num(undefined)).toBeNull();
  });

  it("documenta el edge actual: '' y null coercionan a 0 (Number('') === 0)", () => {
    // Comportamiento vigente del ACL — si algún día molesta, cambiarlo es
    // una decisión de mapeo, no un accidente.
    expect(num("")).toBe(0);
    expect(num(null)).toBe(0);
  });
});

describe("fecha — ISO, US y sentinel 1900", () => {
  it("parsea ISO sin zona", () => {
    const d = fecha("2026-06-10T18:21:33");
    expect(d).toBeInstanceOf(Date);
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(5);
    expect(d?.getDate()).toBe(10);
  });

  it("parsea el formato US de SoftGuard (M/D/YYYY h:mm:ss AM/PM)", () => {
    const d = fecha("8/27/2025 1:01:41 PM");
    expect(d?.getFullYear()).toBe(2025);
    expect(d?.getMonth()).toBe(7); // agosto — mes 8, NO día 8
    expect(d?.getDate()).toBe(27);
    expect(d?.getHours()).toBe(13);
  });

  it("el sentinel 1/1/1900 ('sin dato') → null", () => {
    expect(fecha("1/1/1900 12:00:00 AM")).toBeNull();
    expect(fecha("1900-01-01T00:00:00")).toBeNull();
  });

  it("vacío, inválida o null → null", () => {
    expect(fecha("")).toBeNull();
    expect(fecha("   ")).toBeNull();
    expect(fecha("no es fecha")).toBeNull();
    expect(fecha(null)).toBeNull();
    expect(fecha(undefined)).toBeNull();
  });
});

describe("refCuenta — formato del portal 'LINEA-CUENTA'", () => {
  it("compone línea y número recortando el padding", () => {
    expect(refCuenta("ESI", "0175      ")).toBe("ESI-0175");
    expect(refCuenta("ESI  ", " 0042")).toBe("ESI-0042");
  });

  it("sin línea devuelve solo el número (no antepone guión)", () => {
    expect(refCuenta("", "0175")).toBe("0175");
    expect(refCuenta(undefined, "0042")).toBe("0042");
  });
});

// ── Config ────────────────────────────────────────────────────────────────────

describe("readConfig / softguardWebApiConfigured", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("recorta la barra final de la base y aplica el timeout default", () => {
    vi.stubEnv("SOFTGUARD_API_BASE", "http://sg.test:8080/");
    const c = readConfig();
    expect(c.base).toBe("http://sg.test:8080");
    expect(c.timeoutMs).toBe(15000);
  });

  it("configurado solo cuando hay base + usuario + clave", () => {
    vi.stubEnv("SOFTGUARD_API_BASE", "http://sg.test:8080");
    vi.stubEnv("SOFTGUARD_API_USER", "portal");
    vi.stubEnv("SOFTGUARD_API_PASS", "");
    expect(softguardWebApiConfigured()).toBe(false);
    vi.stubEnv("SOFTGUARD_API_PASS", "secreto");
    expect(softguardWebApiConfigured()).toBe(true);
  });
});

// ── restGet: login, cache de sesión y retry ───────────────────────────────────

describe("restGet — sesión y auto-recuperación", () => {
  beforeEach(() => {
    stubSoftguardEnv();
    invalidateWebApiSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    invalidateWebApiSession();
  });

  it("hace el login completo una vez y manda la cookie OAuth_Token", async () => {
    const { fetchMock, getLogins } = mockSoftguardFetch({
      "/Rest/Search/Cosa": () => restList([{ a: 1 }]),
    });

    const res = await restGet<{ a: number }>(readConfig(), "/Rest/Search/Cosa");

    expect(res.rows).toEqual([{ a: 1 }]);
    expect(getLogins()).toBe(1);

    const dataCall = fetchMock.mock.calls.find(([u]) => String(u).includes("/Rest/Search/Cosa"));
    const headers = (dataCall?.[1]?.headers ?? {}) as Record<string, string>;
    expect(headers.Cookie).toContain("OAuth_Token=tok-1");
    expect(headers["X-Requested-With"]).toBe("XMLHttpRequest");
  });

  it("reutiliza la cookie cacheada entre llamadas (no re-loguea)", async () => {
    const { fetchMock, getLogins } = mockSoftguardFetch({
      "/Rest/Search/Cosa": () => restList([{ a: 1 }]),
    });

    await restGet(readConfig(), "/Rest/Search/Cosa");
    await restGet(readConfig(), "/Rest/Search/Cosa");

    expect(getLogins()).toBe(1);
    // 3 requests de login + 2 de datos
    expect(fetchMock.mock.calls).toHaveLength(5);
  });

  it("ante HTTP de error invalida la sesión y reintenta UNA vez con login fresco", async () => {
    const { getLogins, fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Cosa": (_url, n) =>
        n === 1 ? fakeRes({ status: 500 }) : restList([{ ok: true }]),
    });

    const res = await restGet(readConfig(), "/Rest/Search/Cosa");

    expect(res.rows).toEqual([{ ok: true }]);
    expect(getLogins()).toBe(2);

    const dataCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/Rest/Search/Cosa"));
    const headersRetry = (dataCalls[1]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(headersRetry.Cookie).toContain("OAuth_Token=tok-2");
  });

  it("una respuesta no-JSON (sesión expirada → HTML de login) también dispara el retry", async () => {
    const { getLogins } = mockSoftguardFetch({
      "/Rest/Search/Cosa": (_url, n) =>
        n === 1
          ? fakeRes({ status: 200, contentType: "text/html" })
          : restList([{ ok: true }]),
    });

    const res = await restGet(readConfig(), "/Rest/Search/Cosa");

    expect(res.rows).toEqual([{ ok: true }]);
    expect(getLogins()).toBe(2);
  });

  it("si el reintento también falla, lanza con el detalle del path", async () => {
    mockSoftguardFetch({
      "/Rest/Search/Cosa": () => fakeRes({ status: 503 }),
    });

    await expect(restGet(readConfig(), "/Rest/Search/Cosa")).rejects.toThrow(
      /GET \/Rest\/Search\/Cosa → HTTP 503/,
    );
  });

  it("el login sin redirect (credenciales malas) falla con error explícito", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.pathname === "/") return fakeRes({ setCookie: ["ASP.NET_SessionId=s"] }) as unknown as Response;
        // OAuthLogin sin header Location → credenciales inválidas
        return fakeRes({ status: 200 }) as unknown as Response;
      }),
    );

    await expect(restGet(readConfig(), "/Rest/Search/Cosa")).rejects.toThrow(
      /login sin redirect/,
    );
  });
});

// ── restGetTodo: paginación real de las grillas ExtJS ─────────────────────────

describe("restGetTodo — paginación y guardas", () => {
  beforeEach(() => {
    stubSoftguardEnv();
    invalidateWebApiSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    invalidateWebApiSession();
  });

  /** Filas sintéticas distinguibles entre sí ({id:0}, {id:1}, …). */
  const filas = (n: number, desde = 0) =>
    Array.from({ length: n }, (_, i) => ({ id: desde + i }));

  /** Grilla que se porta bien: respeta `start`/`limit` y declara el total real. */
  const grillaBienPortada = (todas: { id: number }[]) => (url: URL) => {
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    return restList(todas.slice(start, start + limit), todas.length);
  };

  const urlsDeDatos = (fetchMock: { mock: { calls: unknown[][] } }) =>
    fetchMock.mock.calls
      .map(([u]) => new URL(String(u)))
      .filter((u) => u.pathname.includes("/Rest/Search/Cosa"));

  it("una sola página: un request y la lista se declara completa", async () => {
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Cosa": grillaBienPortada(filas(3)),
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa");

    expect(res.rows).toHaveLength(3);
    expect(res.total).toBe(3);
    expect(res.completo).toBe(true);
    expect(res.paginas).toBe(1);
    expect(urlsDeDatos(fetchMock)).toHaveLength(1);
  });

  it("manda page/start/limit como los espera ExtJS y conserva los params del llamador", async () => {
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Cosa": grillaBienPortada(filas(7)),
    });

    await restGetTodo(readConfig(), "/Rest/Search/Cosa", { sort: "fecha" }, { tamanioPagina: 3 });

    const urls = urlsDeDatos(fetchMock);
    expect(urls.map((u) => u.searchParams.get("page"))).toEqual(["1", "2", "3"]);
    expect(urls.map((u) => u.searchParams.get("start"))).toEqual(["0", "3", "6"]);
    expect(urls.every((u) => u.searchParams.get("limit") === "3")).toBe(true);
    // los params del adaptador (filtros, orden) viajan en TODAS las páginas
    expect(urls.every((u) => u.searchParams.get("sort") === "fecha")).toBe(true);
  });

  it("tres páginas exactas: junta todas las filas en orden y corta al llegar al total", async () => {
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Cosa": grillaBienPortada(filas(9)),
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 3,
    });

    expect(res.rows.map((r) => r.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(res.total).toBe(9);
    expect(res.completo).toBe(true);
    // 3 páginas y NI UNA más: al juntar `total` filas no pide la cuarta vacía.
    expect(res.paginas).toBe(3);
    expect(urlsDeDatos(fetchMock)).toHaveLength(3);
  });

  it("el total supera lo que el endpoint entrega: corta y declara la lista INCOMPLETA", async () => {
    // La grilla informa 250 filas pero capea server-side en 2 y no avanza con
    // `start`: es exactamente la respuesta parcial que llega con HTTP 200.
    mockSoftguardFetch({
      "/Rest/Search/Cosa": () => restList(filas(2), 250),
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa");

    expect(res.rows).toHaveLength(2);
    expect(res.total).toBe(250);
    expect(res.completo).toBe(false);
  });

  it("endpoint que ignora `start` y repite la primera página: se detecta y corta sin duplicar", async () => {
    const { fetchMock } = mockSoftguardFetch({
      // Siempre las MISMAS 3 filas, diga lo que diga `start`. Sin detección,
      // con total=1000 esto pediría páginas hasta agotar el tope.
      "/Rest/Search/Cosa": () => restList(filas(3), 1000),
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 3,
      maxPaginas: 20,
    });

    // Se corta en la segunda página (la primera sin filas nuevas), sin
    // acumular duplicados y sin mentir sobre la integridad.
    expect(res.paginas).toBe(2);
    expect(urlsDeDatos(fetchMock)).toHaveLength(2);
    expect(res.rows.map((r) => r.id)).toEqual([0, 1, 2]);
    expect(res.completo).toBe(false);
    expect(res.total).toBe(1000);
  });

  it("total en 0 con filas: se ignora como objetivo y se pagina hasta el fin real de los datos", async () => {
    // total=0 contradice las filas que la propia respuesta trae: no sirve de
    // objetivo. El corte lo da la página vacía, y el total se corrige a lo traído.
    mockSoftguardFetch({
      "/Rest/Search/Cosa": (url) => {
        const start = Number(url.searchParams.get("start"));
        return restList(filas(3).slice(start, start + 3), 0);
      },
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 3,
    });

    expect(res.rows.map((r) => r.id)).toEqual([0, 1, 2]);
    expect(res.total).toBe(3);
    expect(res.completo).toBe(true);
    expect(res.paginas).toBe(2); // la segunda página vacía es la que confirma el final
  });

  it("total negativo o ausente tampoco se toma por objetivo", async () => {
    mockSoftguardFetch({
      "/Rest/Search/Cosa": (url) => {
        const start = Number(url.searchParams.get("start"));
        return { success: true, total: -1, rows: filas(2).slice(start, start + 2) };
      },
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 2,
    });

    expect(res.rows).toHaveLength(2);
    expect(res.total).toBe(2); // corregido a las filas en mano
    expect(res.completo).toBe(true);
  });

  it("tope de páginas alcanzado: devuelve lo juntado con completo:false", async () => {
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Cosa": grillaBienPortada(filas(100)),
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 10,
      maxPaginas: 3,
    });

    expect(res.rows).toHaveLength(30);
    expect(res.total).toBe(100);
    expect(res.completo).toBe(false);
    expect(res.paginas).toBe(3);
    expect(urlsDeDatos(fetchMock)).toHaveLength(3); // el tope se respeta
  });

  it("una grilla vacía es una lista completa, no un error", async () => {
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Cosa": () => restList([], 0),
    });

    const res = await restGetTodo(readConfig(), "/Rest/Search/Cosa");

    expect(res.rows).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.completo).toBe(true);
    expect(urlsDeDatos(fetchMock)).toHaveLength(1);
  });

  it("la lista SE ACHICA entre páginas: el contador cierra pero sale incompleta", async () => {
    // Cola de 250 alarmas, páginas de 200. Entre la página 1 y la 2 un operador
    // atiende la primera alarma: la lista queda en 249 y todo se corre un lugar
    // hacia arriba, así que `start=200` ya no apunta a la fila 201 — esa fila
    // NUNCA se pide. El acumulado (200+49) igual empata con el nuevo total.
    const cola = filas(250, 1); // {id:1} … {id:250}
    let atendidas = 0;
    mockSoftguardFetch({
      "/Rest/Search/Cosa": (url) => {
        const start = Number(url.searchParams.get("start"));
        const limit = Number(url.searchParams.get("limit"));
        const viva = cola.slice(atendidas); // la cola que queda sin atender
        const page = restList(viva.slice(start, start + limit), viva.length);
        atendidas = 1; // un operador atiende la primera entre request y request
        return page;
      },
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 200,
    });

    expect(res.rows).toHaveLength(249);
    expect(res.total).toBe(249);
    // El corte por conteo daría "completo": el que manda es el hecho de que la
    // lista se movió bajo el offset.
    expect(res.completo).toBe(false);
    expect(res.motivo).toBe("conjunto-movido");
    // Y efectivamente falta una alarma: la 201 del conjunto original.
    expect(res.rows.some((r) => r.id === 201)).toBe(false);
  });

  it("solapamiento parcial entre páginas (orden inestable): la lista no se declara completa", async () => {
    // Grilla sin ORDER BY estable: la página 2 repite una fila de la página 1.
    // Las repetidas se ven; las salteadas no dejan rastro.
    const paginas: { id: number }[][] = [
      [{ id: 0 }, { id: 1 }, { id: 2 }],
      [{ id: 2 }, { id: 3 }, { id: 4 }],
    ];
    mockSoftguardFetch({
      "/Rest/Search/Cosa": (_url, n) => restList(paginas[n - 1] ?? [], 6),
    });

    const res = await restGetTodo<{ id: number }>(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 3,
      maxPaginas: 2,
    });

    expect(res.rows.map((r) => r.id)).toEqual([0, 1, 2, 3, 4]); // la repetida no se duplica
    expect(res.completo).toBe(false);
  });

  it("filas idénticas en la MISMA página son registros distintos: no se descartan", async () => {
    // /Rest/Search/Telefonos no proyecta clave primaria: un contacto cargado
    // dos veces en la central son dos filas idénticas y las DOS son reales.
    // Descartar una dejaba la lista corta para siempre (completo:false eterno).
    const contacto = { tel_cnombre: "Ana", tel_ctelefono: "414325", tel_norden: "" };
    const otro     = { tel_cnombre: "Beto", tel_ctelefono: "445566", tel_norden: "" };
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Cosa": () => restList([contacto, { ...contacto }, otro], 3),
    });

    const res = await restGetTodo(readConfig(), "/Rest/Search/Cosa", {}, { tamanioPagina: 50 });

    expect(res.rows).toHaveLength(3);
    expect(res.completo).toBe(true);
    expect(res.motivo).toBeNull();
    expect(urlsDeDatos(fetchMock)).toHaveLength(1); // y ni un request de más
  });

  it("motivo: distingue por qué quedó incompleta", async () => {
    mockSoftguardFetch({ "/Rest/Search/Cosa": () => restList(filas(2), 250) });
    const cortada = await restGetTodo(readConfig(), "/Rest/Search/Cosa", {}, { tamanioPagina: 500 });
    expect(cortada.motivo).toBe("sin-progreso");

    vi.unstubAllGlobals();
    invalidateWebApiSession();
    mockSoftguardFetch({ "/Rest/Search/Cosa": grillaBienPortada(filas(100)) });
    const tope = await restGetTodo(readConfig(), "/Rest/Search/Cosa", {}, {
      tamanioPagina: 10, maxPaginas: 3,
    });
    expect(tope.motivo).toBe("tope-paginas");

    vi.unstubAllGlobals();
    invalidateWebApiSession();
    mockSoftguardFetch({
      "/Rest/Search/Cosa": (url) => {
        const start = Number(url.searchParams.get("start"));
        return restList(filas(2).slice(start, start + 2), 10);
      },
    });
    const menos = await restGetTodo(readConfig(), "/Rest/Search/Cosa", {}, { tamanioPagina: 2 });
    expect(menos.motivo).toBe("entrego-menos");
  });

  it("un fallo que sobrevive al reintento de restGet propaga (no devuelve media lista)", async () => {
    mockSoftguardFetch({
      "/Rest/Search/Cosa": (url) => {
        const start = Number(url.searchParams.get("start"));
        return start === 0 ? restList(filas(2), 10) : fakeRes({ status: 503 });
      },
    });

    await expect(
      restGetTodo(readConfig(), "/Rest/Search/Cosa", {}, { tamanioPagina: 2 }),
    ).rejects.toThrow(/HTTP 503/);
  });
});
