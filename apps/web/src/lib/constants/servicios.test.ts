import { describe, it, expect } from "vitest";
import {
  errorDeMetadataServicio,
  parseMetadataServicio,
  proximoInicioDeMes,
} from "./servicios";

/**
 * La ficha comercial es texto libre editable desde /admin/servicios y se
 * renderiza en Server Components del portal: cualquier valor que el componente
 * no sepa mostrar es un 500 para TODOS los clientes de ese servicio, no un
 * error de quien la editó. Por eso el parseo normaliza tipos y la acción avisa.
 */
describe("parseMetadataServicio", () => {
  it("devuelve los campos bien tipados tal cual", () => {
    const ficha = parseMetadataServicio(
      JSON.stringify({
        dispositivos: 8,
        funciones: ["Geocercas", "Cámaras"],
        a_cotizar: true,
        operado_por: "SoftGuard",
      }),
    );

    expect(ficha).toEqual({
      dispositivos: 8,
      funciones: ["Geocercas", "Cámaras"],
      a_cotizar: true,
      operado_por: "SoftGuard",
    });
  });

  it("descarta un campo de lista que no es lista, sin perder el resto", () => {
    const ficha = parseMetadataServicio(JSON.stringify({ dispositivos: 8, funciones: 3 }));

    expect(ficha.funciones).toBeUndefined();
    expect(ficha.dispositivos).toBe(8);
    // Lo que rompía: el spread de un número dentro del render.
    expect(() => [...(ficha.funciones ?? [])]).not.toThrow();
  });

  it("descarta un string donde se espera una lista (no lo recorre carácter por carácter)", () => {
    const ficha = parseMetadataServicio(JSON.stringify({ funciones: "Geocercas y cámaras" }));
    expect(ficha.funciones).toBeUndefined();
  });

  it("descarta una lista con elementos que no son texto", () => {
    const ficha = parseMetadataServicio(JSON.stringify({ incluye: ["Monitoreo", { a: 1 }] }));
    expect(ficha.incluye).toBeUndefined();
  });

  it("descarta un objeto donde se espera un número (no llega como hijo de React)", () => {
    const ficha = parseMetadataServicio(JSON.stringify({ dispositivos: { max: 8 } }));
    expect(ficha.dispositivos).toBeUndefined();
  });

  it("ignora campos desconocidos y JSON que no es un objeto", () => {
    expect(parseMetadataServicio(JSON.stringify({ inventado: "x" }))).toEqual({});
    expect(parseMetadataServicio("[1,2,3]")).toEqual({});
    expect(parseMetadataServicio("no es json")).toEqual({});
    expect(parseMetadataServicio(null)).toEqual({});
  });
});

describe("errorDeMetadataServicio", () => {
  it("no se queja de una ficha bien formada ni de campos ausentes", () => {
    expect(errorDeMetadataServicio({ dispositivos: 8, funciones: ["SOS"] })).toBeNull();
    expect(errorDeMetadataServicio({})).toBeNull();
  });

  it("nombra el campo y el tipo esperado", () => {
    const error = errorDeMetadataServicio({ dispositivos: 8, funciones: 3 });
    expect(error).toContain("funciones");
    expect(error).toContain("lista");
  });

  it("deja pasar campos desconocidos: la ficha puede crecer sin bloquear al admin", () => {
    expect(errorDeMetadataServicio({ inventado: { a: 1 } })).toBeNull();
  });
});

describe("proximoInicioDeMes", () => {
  it("devuelve el 1° del mes siguiente a medianoche UTC", () => {
    expect(proximoInicioDeMes(new Date("2026-08-07T18:00:00Z")).toISOString()).toBe(
      "2026-09-01T00:00:00.000Z",
    );
  });

  it("cruza el año en diciembre", () => {
    expect(proximoInicioDeMes(new Date("2026-12-20T03:00:00Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });
});
