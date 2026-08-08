import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { invalidateWebApiSession } from "./core";
import {
  fetchCodigosAlarma,
  fetchEventosHistoricoMM,
  fetchEventosPendientes,
  fetchEventosPendientesCount,
} from "./monitoreo";
import {
  restList,
  mockSoftguardFetch,
  stubSoftguardEnv,
  FILA_HISTORICO_MM,
  FILA_EVENTO_PENDIENTE,
  FILAS_CODIGOS,
} from "./fixtures";

describe("adaptador monitoreo", () => {
  beforeEach(() => {
    stubSoftguardEnv();
    invalidateWebApiSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    invalidateWebApiSession();
  });

  it("fetchCodigosAlarma arma el catálogo con códigos recortados y prioridad numérica", async () => {
    mockSoftguardFetch({ "/rest/search/codigosalarmas": () => restList(FILAS_CODIGOS) });

    const { datos: cat } = await fetchCodigosAlarma();

    // "COF " viene con padding del lado de SoftGuard → la clave queda limpia
    expect(cat.get("COF")).toEqual({ descripcion: "CORTE 220V", prioridad: 1, tipo: 2 });
    expect(cat.get("A11")?.prioridad).toBe(3);
  });

  it("fetchEventosHistoricoMM normaliza la fila real del ReporteHistoricoMM", async () => {
    mockSoftguardFetch({ "/Rest/Search/ReporteHistoricoMM": () => restList([FILA_HISTORICO_MM]) });

    const { datos: [ev] } = await fetchEventosHistoricoMM(10);

    expect(ev.id_evento).toBe("481223");
    expect(ev.iid_cuenta).toBe(175);
    // padding "0175      " + línea → ref compuesta del portal
    expect(ev.softguard_ref).toBe("ESI-0175");
    expect(ev.titular).toBe("CLIENTE DEMO SRL");
    expect(ev.fecha_evento.getFullYear()).toBe(2026);
    expect(ev.fecha_evento.getHours()).toBe(18);
    expect(ev.codigo).toBe("A11");
    // la descripción legible viene en la misma fila (sin catálogo)
    expect(ev.descripcion).toBe("APERTURA");
    expect(ev.zona).toBe("Cocina"); // zon_cdescripcion (nombre) gana sobre el número
    expect(ev.prioridad).toBe(2); // rec_iPrioridad como string "2"
    expect(ev.operador_id).toBe("4");
    expect(ev.observacion).toBeNull();
    expect(ev.estado_raw).toBe("0");
  });

  it("fetchEventosHistoricoMM cae al número de zona si no hay nombre", async () => {
    mockSoftguardFetch({
      "/Rest/Search/ReporteHistoricoMM": () =>
        restList([{ ...FILA_HISTORICO_MM, zon_cdescripcion: "", rec_czona: "303" }]),
    });

    const { datos: [ev] } = await fetchEventosHistoricoMM(10);
    expect(ev.zona).toBe("303");
  });

  it("fetchEventosPendientes usa el catálogo para la descripción y prefiere zon_cdescripcion", async () => {
    mockSoftguardFetch({ "/Rest/search/EventosPendientes": () => restList([FILA_EVENTO_PENDIENTE]) });
    const catalogo = new Map([["COF", { descripcion: "CORTE 220V", prioridad: 1, tipo: 2 }]]);

    const { datos: [ev] } = await fetchEventosPendientes(catalogo, 200);

    expect(ev.softguard_ref).toBe("ESI-0175");
    expect(ev.codigo).toBe("COF");
    // rec_ccontenido vacío → gana la descripción del catálogo
    expect(ev.descripcion).toBe("CORTE 220V");
    // zon_cdescripcion legible gana sobre el código de zona rec_czona
    expect(ev.zona).toBe("Tablero principal");
    expect(ev.prioridad).toBe(1);
    expect(ev.observacion).toBe("Sin atender");
    // rec_ioperador ausente en la cola de pendientes → null
    expect(ev.operador_id).toBeNull();
  });

  it("fetchEventosPendientes sin catálogo cae al código como descripción", async () => {
    mockSoftguardFetch({ "/Rest/search/EventosPendientes": () => restList([FILA_EVENTO_PENDIENTE]) });

    const { datos: [ev] } = await fetchEventosPendientes();

    expect(ev.descripcion).toBe("COF");
  });

  it("fetchEventosPendientes DRENA la cola entera: pagina hasta juntar el total", async () => {
    const cola = Array.from({ length: 5 }, (_, i) => ({
      ...FILA_EVENTO_PENDIENTE,
      rec_iid: String(900 + i),
    }));
    mockSoftguardFetch({
      "/Rest/search/EventosPendientes": (url) => {
        const start = Number(url.searchParams.get("start"));
        const limit = Number(url.searchParams.get("limit"));
        return restList(cola.slice(start, start + limit), cola.length);
      },
    });

    const res = await fetchEventosPendientes(undefined, 2);

    expect(res.completo).toBe(true);
    expect(res.datos.map((e) => e.id_evento)).toEqual(["900", "901", "902", "903", "904"]);
  });

  it("fetchEventosPendientes con maxPaginas=1 hace UN request y avisa que la cola no entró", async () => {
    // Es como lo llama el feed que se pollea cada 10 s: acota el gasto contra
    // la central sin mentir — lo que no entra sale como completo:false.
    const cola = Array.from({ length: 6 }, (_, i) => ({
      ...FILA_EVENTO_PENDIENTE,
      rec_iid: String(900 + i),
    }));
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/search/EventosPendientes": (url) => {
        const start = Number(url.searchParams.get("start"));
        const limit = Number(url.searchParams.get("limit"));
        return restList(cola.slice(start, start + limit), cola.length);
      },
    });

    const res = await fetchEventosPendientes(undefined, 2, 1);

    expect(res.datos).toHaveLength(2);
    expect(res.total).toBe(6);
    expect(res.completo).toBe(false);
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes("EventosPendientes")),
    ).toHaveLength(1);
  });

  it("fetchEventosPendientes marca la cola INCOMPLETA cuando la central entrega menos alarmas de las que declara", async () => {
    // El caso más grave del ACL: alarmas sin atender que el portal no vio.
    // Tiene que salir con completo:false, nunca como una cola vacía y sana.
    mockSoftguardFetch({
      "/Rest/search/EventosPendientes": () => restList([FILA_EVENTO_PENDIENTE], 37),
    });

    const res = await fetchEventosPendientes();

    expect(res.completo).toBe(false);
    expect(res.total).toBe(37);
    expect(res.datos).toHaveLength(1);
  });

  it("fetchEventosHistoricoMM es 'los últimos N': un histórico enorme NO lo vuelve incompleto", async () => {
    // `total` acá es el tamaño del histórico entero de la central. Que sea
    // mayor que el limit pedido es lo normal, no una lista cortada.
    mockSoftguardFetch({
      "/Rest/Search/ReporteHistoricoMM": () => restList([FILA_HISTORICO_MM], 48_000),
    });

    const res = await fetchEventosHistoricoMM(1);

    expect(res.datos).toHaveLength(1);
    expect(res.completo).toBe(true);
    expect(res.total).toBe(48_000);
  });

  it("fetchEventosHistoricoMM marca incompleto si la central entrega menos de las N pedidas", async () => {
    mockSoftguardFetch({
      "/Rest/Search/ReporteHistoricoMM": () => restList([FILA_HISTORICO_MM], 48_000),
    });

    const res = await fetchEventosHistoricoMM(10);

    expect(res.datos).toHaveLength(1);
    expect(res.completo).toBe(false);
  });

  it("fetchEventosPendientesCount cuenta sin drenar la cola: un request de una fila", async () => {
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/search/EventosPendientes": () => restList([FILA_EVENTO_PENDIENTE], 37),
    });

    expect(await fetchEventosPendientesCount()).toBe(37);

    const llamadas = fetchMock.mock.calls.filter(([u]) => String(u).includes("EventosPendientes"));
    expect(llamadas).toHaveLength(1);
    expect(new URL(String(llamadas[0][0])).searchParams.get("limit")).toBe("1");
  });

  it("fetchCodigosAlarma propaga un catálogo cortado (códigos sin descripción legible)", async () => {
    mockSoftguardFetch({ "/rest/search/codigosalarmas": () => restList(FILAS_CODIGOS, 400) });

    const res = await fetchCodigosAlarma();

    expect(res.completo).toBe(false);
    expect(res.datos.size).toBe(2);
  });
});
