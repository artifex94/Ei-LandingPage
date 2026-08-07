import { describe, expect, it } from "vitest";
import { acronimo, distanciaLevenshtein, normalizarNombre, tokens } from "./normalizar";

describe("normalizarNombre", () => {
  it("iguala el mismo nombre escrito en distinto orden", () => {
    // El caso más frecuente entre los dos padrones: Treinta escribe
    // "Apellido Nombre" y el portal "Nombre Apellido".
    expect(normalizarNombre("Leiza Juan Alberto")).toBe(normalizarNombre("Juan Alberto Leiza"));
  });

  it("saca acentos, la eñe y las mayúsculas", () => {
    expect(normalizarNombre("Diana Algaraña")).toBe(normalizarNombre("DIANA ALGARANA"));
    expect(normalizarNombre("Andrés Morán")).toBe("andres moran");
  });

  it("descarta emoji, dígitos y puntuación", () => {
    expect(normalizarNombre("Arturo Enriquez ⭐⭐⭐, 0061")).toBe(normalizarNombre("Arturo Enriquez"));
    expect(normalizarNombre("Diaz Cesar 0145-0168-0169")).toBe("cesar diaz");
  });

  it("descarta conectores y formas societarias", () => {
    expect(normalizarNombre("El Molino S.A.")).toBe(normalizarNombre("El Molino"));
    expect(normalizarNombre("Agroinsumos Victoria S.A.")).toBe(normalizarNombre("Agroinsumos Victoria"));
  });

  it("colapsa las siglas con puntos en un único token", () => {
    // "C.e.c." tiene que quedar en "cec" y no en tres tokens de una letra
    // (que se descartarían por cortos y dejarían el nombre vacío).
    expect(normalizarNombre("C.e.c.")).toBe("cec");
  });

  it("devuelve vacío si no queda ningún token significativo", () => {
    expect(normalizarNombre("")).toBe("");
    expect(normalizarNombre("12 - 34")).toBe("");
  });
});

describe("tokens", () => {
  it("deja sólo los tokens significativos", () => {
    expect(tokens("Centro de Empleados de Comercio")).toEqual(["centro", "empleados", "comercio"]);
  });

  it("descarta conectores y tokens de hasta dos caracteres", () => {
    expect(tokens("Alimentos Y Aceites Ruta 12")).toEqual(["alimentos", "aceites", "ruta"]);
    expect(tokens("Inversora y gerenciadora Sanford")).toEqual(["inversora", "gerenciadora", "sanford"]);
  });

  it("parte por guiones", () => {
    expect(tokens("Cbc - Ruta11")).toEqual(["cbc", "ruta"]);
  });
});

describe("acronimo", () => {
  it("toma la inicial de cada token significativo", () => {
    expect(acronimo("Centro de Empleados de Comercio")).toBe("cec");
  });

  it("ignora los conectores", () => {
    expect(acronimo("Inversora y gerenciadora Sanford")).toBe("igs");
  });

  it("devuelve vacío si no hay tokens", () => {
    expect(acronimo("")).toBe("");
  });
});

describe("distanciaLevenshtein", () => {
  it("es 0 entre cadenas iguales", () => {
    expect(distanciaLevenshtein("ballestena", "ballestena")).toBe(0);
  });

  it("cuenta una inserción como 1", () => {
    // Caso real del export: en Treinta está tipeado con triple L.
    expect(distanciaLevenshtein("balllestena", "ballestena")).toBe(1);
  });

  it("cuenta sustituciones y borrados", () => {
    expect(distanciaLevenshtein("vechete", "vechette")).toBe(1);
    expect(distanciaLevenshtein("casa", "caso")).toBe(1);
    expect(distanciaLevenshtein("gato", "pato")).toBe(1);
  });

  it("maneja cadenas vacías", () => {
    expect(distanciaLevenshtein("", "abc")).toBe(3);
    expect(distanciaLevenshtein("abc", "")).toBe(3);
    expect(distanciaLevenshtein("", "")).toBe(0);
  });

  it("es simétrica", () => {
    expect(distanciaLevenshtein("merzbacher", "mersbaher")).toBe(distanciaLevenshtein("mersbaher", "merzbacher"));
  });
});
