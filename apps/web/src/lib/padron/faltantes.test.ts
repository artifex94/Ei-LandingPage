import { describe, expect, it } from "vitest";
import {
  cuentasNoImportadas,
  proponerCuentasFaltantes,
  propuestasVigentes,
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

  it("no confirma sola una cuenta que sólo comparte UNA palabra con el titular", () => {
    // "Andres" es un titular real del padrón, de un solo token significativo. El
    // containment divide por min(|A|,|B|) = 1, así que CUALQUIER cuenta que traiga
    // esa palabra puntúa 1.00 — y "Lozano Andres Casa" es del vecino.
    const diferencias = [titular("p1", "Andres", 1)];
    const sueltas = [cuenta("ESI-0500", "Lozano Andres Casa")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.confianza).toBe("BAJA");
    expect(propuesta.motivoDudoso).toBe("una_sola_palabra");
    // Se sigue ofreciendo: el dato sirve, lo que no sirve es darlo por cerrado.
    expect(propuesta.candidatas.map((c) => c.ref)).toEqual(["ESI-0500"]);
  });

  it("tampoco cuando la palabra única está del lado de la CUENTA", () => {
    // tokens("Lote 63") = ["lote"], y en el padrón conviven "Lote 51",
    // "Las Tipas - Lote 14" y "Reynoso Ricardo Lote 142 Solar".
    const diferencias = [titular("p1", "Gaston Giorgini Lote 42", 1)];
    const sueltas = [cuenta("ESI-0502", "Lote 63")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.confianza).toBe("BAJA");
  });

  it("con dos palabras en común sí confirma: ahí el containment midió algo", () => {
    const diferencias = [titular("p1", "Ballestena Conrado", 1)];
    const sueltas = [cuenta("ESI-0190", "Ballestena Conrado Galpon")];

    const [propuesta] = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuesta.confianza).toBe("ALTA");
    expect(propuesta.motivoDudoso).toBeNull();
  });

  it("la cuenta va al titular cuyo nombre es idéntico, no al que ordena primero", () => {
    // "Martinez" e "Ignacio Martinez" existen los dos en el padrón. Los dos
    // puntúan 1.00 contra "Martinez Ignacio", pero uno lo hace por nombre
    // completo y el otro por una palabra suelta.
    const diferencias = [titular("aaaa-0000", "Martinez", 1), titular("bbbb-1111", "Ignacio Martinez", 1)];
    const sueltas = [cuenta("ESI-0600", "Martinez Ignacio")];

    const propuestas = proponerCuentasFaltantes(diferencias, sueltas);

    expect(propuestas.find((p) => p.perfil_id === "bbbb-1111")?.candidatas.map((c) => c.ref)).toEqual([
      "ESI-0600",
    ]);
    expect(propuestas.find((p) => p.perfil_id === "aaaa-0000")?.candidatas).toEqual([]);
  });

  it("y el reparto no cambia si los perfil_id vienen al revés", () => {
    const sueltas = [cuenta("ESI-0600", "Martinez Ignacio")];
    const propuestas = proponerCuentasFaltantes(
      [titular("zzzz-9999", "Ignacio Martinez", 1), titular("aaaa-0000", "Martinez", 1)],
      sueltas,
    );

    expect(propuestas.find((p) => p.perfil_id === "zzzz-9999")?.candidatas.map((c) => c.ref)).toEqual([
      "ESI-0600",
    ]);
  });

  it("un empate perfecto entre dos titulares no se disfraza de confirmación", () => {
    // Mismo nombre normalizado los dos: el ganador lo termina eligiendo el
    // perfil_id, que es un UUID y no correlaciona con nada.
    const diferencias = [titular("p1", "Codari Gustavo", 1), titular("p2", "Codari Gustavo", 1)];
    const sueltas = [cuenta("ESI-0190", "Codari Gustavo")];

    const propuestas = proponerCuentasFaltantes(diferencias, sueltas);
    const conCandidata = propuestas.find((p) => p.candidatas.length > 0);

    expect(conCandidata?.confianza).toBe("BAJA");
    expect(conCandidata?.motivoDudoso).toBe("cuenta_disputada");
  });
});

describe("propuestasVigentes", () => {
  const propuestaDe = (perfil_id: string, faltan: number, refs: string[]) =>
    proponerCuentasFaltantes(
      [titular(perfil_id, "Codari Gustavo", faltan)],
      refs.map((r) => cuenta(r, "Codari Gustavo")),
    );

  it("suelta la propuesta del titular que ya no tiene diferencia", () => {
    const propuestas = propuestaDe("p1", 1, ["ESI-0190"]);

    expect(propuestasVigentes(propuestas, [])).toEqual([]);
    expect(propuestasVigentes(propuestas, [{ perfil_id: "p1", faltan: 0, refsEnPortal: [] }])).toEqual([]);
  });

  it("no vuelve a ofrecer una cuenta que el portal ya tiene", () => {
    // El camino feliz de la sección: se confirma el alta de ESI-0190 y el
    // servidor devuelve al titular con una faltante menos y la ref ya cargada.
    const propuestas = propuestaDe("p1", 2, ["ESI-0190", "ESI-0191"]);

    const vigentes = propuestasVigentes(propuestas, [
      { perfil_id: "p1", faltan: 1, refsEnPortal: ["ESI-0190"] },
    ]);

    expect(vigentes[0].candidatas.map((c) => c.ref)).toEqual(["ESI-0191"]);
    expect(vigentes[0].faltan).toBe(1);
    expect(vigentes[0].confianza).toBe("ALTA");
  });

  it("compara las refs sin distinguir mayúsculas ni espacios", () => {
    const propuestas = propuestaDe("p1", 1, ["ESI-0190"]);

    expect(propuestasVigentes(propuestas, [{ perfil_id: "p1", faltan: 1, refsEnPortal: [" esi-0190 "] }])).toEqual(
      [],
    );
  });

  it("deja intacta la propuesta cuando nada cambió", () => {
    const propuestas = propuestaDe("p1", 1, ["ESI-0190"]);

    expect(propuestasVigentes(propuestas, [{ perfil_id: "p1", faltan: 1, refsEnPortal: [] }])).toEqual(propuestas);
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

  it("nunca informa un conteo negativo de cuentas, ni con propuestas envejecidas", () => {
    // Última red: si una propuesta de una corrida anterior llegara hasta acá, el
    // tablero tiene que mostrar un número posible, no "sin código: −1".
    const propuestas = proponerCuentasFaltantes(
      [titular("p1", "Codari Gustavo", 1)],
      [cuenta("ESI-0190", "Codari Gustavo")],
    );

    const resumen = resumirDiferencias([], propuestas);

    expect(resumen.cuentasConCandidata).toBe(0);
    expect(resumen.cuentasSinCandidata).toBe(0);
  });
});
