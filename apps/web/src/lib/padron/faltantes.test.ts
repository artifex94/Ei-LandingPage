import { describe, expect, it } from "vitest";
import {
  cuentasNoImportadas,
  proponerCuentasFaltantes,
  renombreSugerido,
  resumirDiferencias,
  type CuentaSoftguard,
  type TitularConFaltantes,
} from "./faltantes";

function cuenta(ref: string, nombre: string, extra: Partial<CuentaSoftguard> = {}): CuentaSoftguard {
  return {
    ref,
    nombre,
    calle: null,
    localidad: null,
    provincia: null,
    codigoPostal: null,
    ...extra,
  };
}

function titular(
  perfil_id: string,
  nombre: string,
  faltan: number,
  contactos: string[] = [],
): TitularConFaltantes {
  return { perfil_id, titular: nombre, contactos, faltan };
}

describe("cuentasNoImportadas", () => {
  it("deja sólo las refs de SoftGuard que el portal no tiene", () => {
    const enSoftguard = [cuenta("ESI-0147", "Garcia Ebenezer"), cuenta("ESI-0190", "Tecno Vic")];

    const fuera = cuentasNoImportadas(enSoftguard, ["ESI-0147"]);

    expect(fuera.map((c) => c.ref)).toEqual(["ESI-0190"]);
  });

  it("compara sin distinguir mayúsculas ni espacios: el reporte baja como HTML", () => {
    const enSoftguard = [cuenta(" esi-0147 ", "Garcia Ebenezer")];

    expect(cuentasNoImportadas(enSoftguard, ["ESI-0147"])).toEqual([]);
  });

  it("no devuelve dos veces la misma ref aunque el reporte la repita", () => {
    const enSoftguard = [cuenta("ESI-0190", "Tecno Vic"), cuenta("ESI-0190", "Tecno Vic")];

    expect(cuentasNoImportadas(enSoftguard, [])).toHaveLength(1);
  });

  it("descarta las filas sin ref: no se puede dar de alta una cuenta sin código", () => {
    const enSoftguard = [cuenta("", "Fila basura"), cuenta("ESI-0190", "Tecno Vic")];

    expect(cuentasNoImportadas(enSoftguard, []).map((c) => c.ref)).toEqual(["ESI-0190"]);
  });

  it("conserva el orden del archivo", () => {
    const enSoftguard = [cuenta("ESI-0200", "B"), cuenta("ESI-0100", "A")];

    expect(cuentasNoImportadas(enSoftguard, []).map((c) => c.ref)).toEqual(["ESI-0200", "ESI-0100"]);
  });
});

describe("proponerCuentasFaltantes", () => {
  it("propone en ALTA cuando la cantidad de candidatas cuadra con lo que falta", () => {
    const diferencias = [titular("p1", "Tecno Vic", 1, ["Tecno Vic"])];
    const sueltas = [cuenta("ESI-0190", "TECNO VIC", { calle: "Rawson 255" })];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.confianza).toBe("ALTA");
    expect(propuesta.candidatas.map((c) => c.ref)).toEqual(["ESI-0190"]);
  });

  it("baja a MEDIA cuando hay candidatas pero no cuadra la cantidad", () => {
    const diferencias = [titular("p1", "Julio Andres", 1, ["Andres Julio"])];
    const sueltas = [cuenta("ESI-0190", "Julio Andres"), cuenta("ESI-0191", "Andres Julio")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.confianza).toBe("MEDIA");
    expect(propuesta.candidatas).toHaveLength(2);
  });

  it("SIN_CANDIDATA cuando el reporte de SoftGuard no trae nada parecido", () => {
    const diferencias = [titular("p1", "El Molino", 1, ["El Molino S.A."])];
    const sueltas = [cuenta("ESI-0190", "Ferretería Matanza")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.confianza).toBe("SIN_CANDIDATA");
    expect(propuesta.candidatas).toEqual([]);
  });

  it("SIN_CANDIDATA cuando todavía no se subió ningún reporte", () => {
    const [propuesta] = proponerCuentasFaltantes([titular("p1", "El Molino", 1)], []);

    expect(propuesta.confianza).toBe("SIN_CANDIDATA");
  });

  it("matchea contra el nombre de Treinta aunque el del portal sea otro", () => {
    // El portal lo tiene como sucursal y Treinta como persona: la cuenta que
    // falta puede estar a nombre de cualquiera de los dos en SoftGuard.
    const diferencias = [titular("p1", "División Ruedas Nogoya", 1, ["Diaz Cesar"])];
    const sueltas = [cuenta("ESI-0190", "DIAZ CESAR")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.candidatas.map((c) => c.ref)).toEqual(["ESI-0190"]);
  });

  it("ignora a los titulares que no tienen cuentas faltantes", () => {
    const diferencias = [titular("p1", "Cbc - Ruta11", -1, ["CBC ruta 11"])];

    expect(proponerCuentasFaltantes(diferencias, [cuenta("ESI-0190", "CBC ruta 11")])).toEqual([]);
  });

  it("no ofrece la misma cuenta a dos titulares distintos", () => {
    // Dos titulares con el mismo nombre normalizado se disputan la única cuenta
    // suelta. Que los dos la ofrezcan terminaría en dos altas del mismo código y
    // la segunda moriría contra el índice único DESPUÉS de confirmarla.
    const diferencias = [titular("p1", "Codari Gustavo", 1), titular("p2", "Codari Gustavo", 1)];
    const sueltas = [cuenta("ESI-0190", "Codari Gustavo")];

    const propuestas = proponerCuentasFaltantes(diferencias, sueltas);

    const ofrecidas = propuestas.flatMap((p) => p.candidatas.map((c) => c.ref));
    expect(ofrecidas).toEqual(["ESI-0190"]);
    expect(propuestas.filter((p) => p.confianza === "SIN_CANDIDATA")).toHaveLength(1);
  });

  it("es determinista: el mismo reparto en cualquier orden de entrada", () => {
    const sueltas = [cuenta("ESI-0191", "Codari Gustavo"), cuenta("ESI-0190", "Codari Gustavo")];
    const primera = proponerCuentasFaltantes([titular("p1", "Codari Gustavo", 2)], sueltas);
    const segunda = proponerCuentasFaltantes([titular("p1", "Codari Gustavo", 2)], sueltas.slice().reverse());

    expect(primera).toEqual(segunda);
  });

  it("no confirma un parecido sostenido por una sola palabra aproximada", () => {
    // "malvina" ≈ "malvinas" es el falso positivo clásico del padrón: alcanza
    // para ofrecer un candidato de nombre, NO para elegir un código de abonado.
    const diferencias = [titular("p1", "Piana Malvina", 1)];
    const sueltas = [cuenta("ESI-0190", "Las Malvinas")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.confianza).toBe("SIN_CANDIDATA");
  });

  it("devuelve las candidatas ordenadas por código", () => {
    const diferencias = [titular("p1", "Codari Gustavo", 2)];
    const sueltas = [cuenta("ESI-0191", "Codari Gustavo"), cuenta("ESI-0190", "Codari Gustavo")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.candidatas.map((c) => c.ref)).toEqual(["ESI-0190", "ESI-0191"]);
  });
});

describe("renombreSugerido", () => {
  it("propone el nombre de Treinta cuando el del portal es el de la sucursal", () => {
    expect(renombreSugerido("División Ruedas Nogoya", ["Diaz Cesar"])).toBe("Diaz Cesar");
  });

  it("no propone nada si los dos nombres normalizan igual", () => {
    expect(renombreSugerido("Julio Andres", ["Andres Julio"])).toBeNull();
  });

  it("no propone nada con dos contactos: elegir uno sería adivinar", () => {
    expect(renombreSugerido("Merzbacher Lucio", ["Lucio", "Lucio Galpon"])).toBeNull();
  });

  it("no propone nada si el contacto no tiene ninguna palabra significativa", () => {
    expect(renombreSugerido("El Molino", ["0061"])).toBeNull();
  });

  it("le saca los códigos de abonado que Treinta arrastra pegados al nombre", () => {
    // Caso real del export. Escribir «Diaz Cesar 0145-0168-0169» en el padrón
    // empeoraría el dato: el matcheo lee esos números como códigos de abonado.
    expect(renombreSugerido("División Ruedas Nogoya", ["Diaz Cesar 0145-0168-0169"])).toBe("Diaz Cesar");
  });

  it("no le saca los números que son parte del nombre", () => {
    expect(renombreSugerido("Aceitera", ["Aceitera ruta 12"])).toBe("Aceitera ruta 12");
  });

  it("descubre que los dos nombres significan lo mismo recién después de sacar los códigos", () => {
    expect(renombreSugerido("Garcia Ebenezer", ["Garcia Ebenezer 0147"])).toBeNull();
  });
});

describe("resumirDiferencias", () => {
  const diferencias = [{ diferencia: 1 }, { diferencia: 1 }, { diferencia: -2 }];

  it("separa lo que falta de lo que sobra", () => {
    const resumen = resumirDiferencias(diferencias, []);

    expect(resumen.titulares).toBe(3);
    expect(resumen.titularesConFaltantes).toBe(2);
    expect(resumen.cuentasFaltantes).toBe(2);
    expect(resumen.titularesConSobrantes).toBe(1);
    expect(resumen.cuentasSobrantes).toBe(2);
  });

  it("sin reporte de SoftGuard no hay ninguna faltante resuelta", () => {
    const resumen = resumirDiferencias(diferencias, []);

    expect(resumen.cuentasConCandidata).toBe(0);
    expect(resumen.cuentasSinCandidata).toBe(2);
  });

  it("cuenta como resuelta cada faltante que tiene su cuenta de SoftGuard", () => {
    const propuestas = proponerCuentasFaltantes(
      [titular("p1", "Tecno Vic", 1), titular("p2", "El Molino", 1)],
      [cuenta("ESI-0190", "Tecno Vic")],
    );

    const resumen = resumirDiferencias(diferencias, propuestas);

    expect(resumen.cuentasConCandidata).toBe(1);
    expect(resumen.cuentasSinCandidata).toBe(1);
  });

  it("una candidata de más no tapa una faltante que no existe", () => {
    const propuestas = proponerCuentasFaltantes(
      [titular("p1", "Codari Gustavo", 1)],
      [cuenta("ESI-0190", "Codari Gustavo"), cuenta("ESI-0191", "Codari Gustavo")],
    );

    const resumen = resumirDiferencias([{ diferencia: 1 }], propuestas);

    expect(resumen.cuentasConCandidata).toBe(1);
    expect(resumen.cuentasSinCandidata).toBe(0);
  });
});
