import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { invalidateWebApiSession } from "./core";
import { fetchCuentasDealer, fetchCuentasCount, fetchContactosCuenta } from "./crm";
import {
  restList,
  mockSoftguardFetch,
  stubSoftguardEnv,
  FILA_CUENTA_DEALER,
  FILA_TELEFONO,
} from "./fixtures";

describe("adaptador crm", () => {
  beforeEach(() => {
    stubSoftguardEnv();
    invalidateWebApiSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    invalidateWebApiSession();
  });

  it("fetchCuentasDealer proyecta la fila real del CRM a WebCuenta", async () => {
    mockSoftguardFetch({ "/Rest/Search/CuentaByDealer": () => restList([FILA_CUENTA_DEALER]) });

    const { datos: [cta] } = await fetchCuentasDealer();

    expect(cta.softguard_ref).toBe("ESI-0175");
    expect(cta.titular).toBe("CLIENTE DEMO SRL");
    expect(cta.situacion).toBe("Habilitado");
    expect(cta.calle).toBe("Av. Siempreviva 742");
    expect(cta.tipo).toBe("Comercial");

    // fallo de TST: viene "1" como string → true, con su fecha en formato US
    expect(cta.en_fallo_tst).toBe(true);
    expect(cta.fallo_tst_desde?.getFullYear()).toBe(2025);
    expect(cta.fallo_tst_desde?.getMonth()).toBe(7); // agosto

    // último test OK en ISO (asserts en hora local para no depender de la TZ)
    expect(cta.ultimo_tst?.getFullYear()).toBe(2026);
    expect(cta.ultimo_tst?.getMonth()).toBe(5);
    expect(cta.ultimo_tst?.getDate()).toBe(9);

    // fallo de AC: 0 numérico → false
    expect(cta.en_fallo_ac).toBe(false);

    // último evento compone código + descripción del catálogo
    expect(cta.ultimo_evento).toBe("V21 — Falla 220v");

    // el typo real de SoftGuard (sta_dfechautimaalarma) con sentinel 1900 → null
    expect(cta.ultimo_evento_at).toBeNull();
  });

  it("campos vacíos u omitidos quedan en null/false (no strings vacíos)", async () => {
    mockSoftguardFetch({
      "/Rest/Search/CuentaByDealer": () =>
        restList([{ cue_ncuenta: "0042", cue_cnombre: "OTRO CLIENTE" }]),
    });

    const { datos: [cta] } = await fetchCuentasDealer();

    expect(cta.softguard_ref).toBe("0042"); // sin línea → sin guión
    expect(cta.situacion).toBeNull();
    expect(cta.calle).toBeNull();
    expect(cta.en_fallo_tst).toBe(false);
    expect(cta.en_fallo_ac).toBe(false);
    expect(cta.ultimo_evento).toBeNull();
    expect(cta.ultimo_tst).toBeNull();
  });

  it("marca la lista como incompleta cuando la grilla informa más filas de las que entrega", async () => {
    // La grilla capea server-side el limit pedido: 2 filas de 250, y no avanza
    // con `start`. La lista vino cortada, y ese hecho tiene que viajar al
    // recorrido inverso — si no, las 248 que faltan se leen como bajas.
    mockSoftguardFetch({
      "/Rest/Search/CuentaByDealer": () =>
        restList([{ cue_clinea: "ESI", cue_ncuenta: "0001" }, { cue_clinea: "ESI", cue_ncuenta: "0002" }], 250),
    });

    const res = await fetchCuentasDealer();

    expect(res.completo).toBe(false);
    expect(res.total).toBe(250);
    expect(res.datos).toHaveLength(2);
  });

  it("no marca incompleta cuando la grilla devuelve todo lo que informa", async () => {
    mockSoftguardFetch({
      "/Rest/Search/CuentaByDealer": () => restList([{ cue_clinea: "ESI", cue_ncuenta: "0001" }]),
    });

    const res = await fetchCuentasDealer();

    expect(res.completo).toBe(true);
    expect(res.total).toBe(1);
  });

  it("pagina el padrón: junta las 5 cuentas que la grilla sirve de a 2", async () => {
    const padron = ["0001", "0002", "0003", "0004", "0005"].map((n) => ({
      cue_clinea: "ESI", cue_ncuenta: n,
    }));
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/CuentaByDealer": (url) => {
        const start = Number(url.searchParams.get("start"));
        const limit = Number(url.searchParams.get("limit"));
        return restList(padron.slice(start, start + limit), padron.length);
      },
    });

    const res = await fetchCuentasDealer(2);

    expect(res.completo).toBe(true);
    expect(res.total).toBe(5);
    expect(res.datos.map((c) => c.softguard_ref)).toEqual([
      "ESI-0001", "ESI-0002", "ESI-0003", "ESI-0004", "ESI-0005",
    ]);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("CuentaByDealer"))).toHaveLength(3);
  });

  it("fetchCuentasCount devuelve el total que reporta la grilla (chequeo de permisos)", async () => {
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/CuentaByDealer": () => restList([{ cue_ncuenta: "0001" }], 203),
    });

    expect(await fetchCuentasCount()).toBe(203);

    // El count NO pagina: pide UNA fila y se queda con el encabezado `total`.
    // Traerse 203 cuentas para contarlas sería martillar la central de gusto.
    const llamadas = fetchMock.mock.calls.filter(([u]) => String(u).includes("CuentaByDealer"));
    expect(llamadas).toHaveLength(1);
    expect(new URL(String(llamadas[0][0])).searchParams.get("limit")).toBe("1");
  });

  it("fetchContactosCuenta declara incompleta la lista de llamados cortada", async () => {
    // A quién se avisa y en qué orden: media lista se ve igual que la entera.
    mockSoftguardFetch({
      "/Rest/Search/Telefonos": () => restList([FILA_TELEFONO], 9),
    });

    const res = await fetchContactosCuenta(16);

    expect(res.completo).toBe(false);
    expect(res.total).toBe(9);
    expect(res.datos).toHaveLength(1);
  });

  it("un contacto cargado dos veces en la central NO deja la lista incompleta para siempre", async () => {
    // /Rest/Search/Telefonos no proyecta clave primaria (ver FILA_TELEFONO):
    // un contacto duplicado en la carga produce dos filas idénticas campo por
    // campo, y las dos son reales. Si el ACL descartara una, la lista quedaría
    // en completo:false eterno y /portal/cuentas/[id] no mostraría NUNCA los
    // contactos de aviso de esa cuenta.
    const { fetchMock } = mockSoftguardFetch({
      "/Rest/Search/Telefonos": () =>
        restList([FILA_TELEFONO, { ...FILA_TELEFONO }, { ...FILA_TELEFONO, tel_cnombre: "Otro" }], 3),
    });

    const res = await fetchContactosCuenta(16);

    expect(res.completo).toBe(true);
    expect(res.datos).toHaveLength(3);
    // y sin pedir una página de más para "confirmar" el final
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("Telefonos"))).toHaveLength(1);
  });

  it("fetchContactosCuenta mapea los teléfonos de la cuenta y ordena por orden", async () => {
    mockSoftguardFetch({
      "/Rest/Search/Telefonos": () =>
        restList([
          { tel_cnombre: "Ana López", tel_cpredigito: "343", tel_ctelefono: "4112233", tel_cobservacion: "Vecino", tel_norden: "2" },
          FILA_TELEFONO, // Carlos, orden 7
        ]),
    });

    const { datos: contactos } = await fetchContactosCuenta(16);

    expect(contactos).toHaveLength(2);
    // ordenado por `orden` ascendente: Ana (2) antes que Carlos (7)
    expect(contactos.map((c) => c.nombre)).toEqual(["Ana López", "Carlos Adrián Muñoz"]);
    expect(contactos[0].telefono).toBe("3434112233"); // predigito + telefono
    // el nombre sale del CONTACTO (tel_cnombre), el número de predigito+telefono normalizado
    expect(contactos[1].telefono).toBe("3436414325");
    expect(contactos[1].rol).toBe("Encargado");
    expect(contactos[1].orden).toBe(7);
  });

  it("teléfono ilegible queda en null y el rol cae a la lista", async () => {
    mockSoftguardFetch({
      "/Rest/Search/Telefonos": () =>
        restList([{ tel_cnombre: "Sin Tel", tel_ctelefono: "n/d", lis_cdescripcion: "Emergencia" }]),
    });

    const { datos: [c] } = await fetchContactosCuenta(1);

    expect(c.telefono).toBeNull();
    expect(c.rol).toBe("Emergencia"); // sin observación → cae a la lista
    expect(c.orden).toBeNull();
  });
});
