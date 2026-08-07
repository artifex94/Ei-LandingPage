import { describe, expect, it } from "vitest";
import { codigosEmbebidos, containment, mismoToken, proponerVinculos } from "./matcheo";
import type { ContactoExterno, TitularBase } from "./tipos";

function titular(perfil_id: string, nombre: string, refs: string[], cuentas = refs.length): TitularBase {
  return { perfil_id, nombre, telefono: null, refs, cuentas };
}

function contacto(nombre: string, cuentas = 1, importe = cuentas * 20000): ContactoExterno {
  return { contacto: nombre, cuentas, importe, filas: [1] };
}

/** Recorte del padrón real del portal, con los casos que importan. */
const PADRON: TitularBase[] = [
  titular("p-ruedas", "División Ruedas Nogoya", [
    "ESI-0018",
    "ESI-0036",
    "ESI-0044",
    "ESI-0047",
    "ESI-0055",
    "ESI-0106",
    "ESI-0145",
    "ESI-0168",
    "ESI-0169",
  ]),
  titular("p-ebenezer", "Ebenezer Chacra Galpon", ["ESI-0029", "ESI-0040", "ESI-0045", "ESI-0056", "ESI-0147"]),
  titular("p-arturo", "Arturo Enriquez", ["ESI-0061"]),
  titular("p-cec", "C.e.c.", ["ESI-0027", "ESI-0098", "ESI-0117"]),
  titular("p-ballestena", "Ballestena", ["ESI-0025"]),
  titular("p-leiza", "Juan Alberto Leiza", ["ESI-0176"]),
  titular("p-langbein", "Marina Langbein", ["ESI-0012", "ESI-0146"]),
  titular("p-andres", "Andres", ["ESI-0011"]),
  titular("p-aceites", "Alimentos Y Aceites Ruta 12", ["ESI-0021"]),
  titular("p-cbc", "Cbc - Ruta11", ["ESI-0090", "ESI-0133"]),
  titular("p-molino", "El Molino", ["ESI-0078"]),
];

const propuesta = (contactos: ContactoExterno[]) => proponerVinculos(contactos, PADRON);
const unica = (c: ContactoExterno) => propuesta([c])[0];

describe("codigosEmbebidos", () => {
  it("extrae los códigos de 3 y 4 dígitos y los normaliza a 4", () => {
    expect(codigosEmbebidos("Diaz Cesar 0145-0168-0169")).toEqual(["0145", "0168", "0169"]);
    expect(codigosEmbebidos("Garcia Ebenezer 0147")).toEqual(["0147"]);
    expect(codigosEmbebidos("Arturo Enriquez ⭐⭐⭐, 0061")).toEqual(["0061"]);
    expect(codigosEmbebidos("cuenta 61")).toEqual([]);
  });

  it("no parte números largos", () => {
    expect(codigosEmbebidos("CUIT 20123456789")).toEqual([]);
  });
});

describe("mismoToken", () => {
  it("tolera un error de tipeo en palabras de al menos 5 letras", () => {
    expect(mismoToken("balllestena", "ballestena")).toBe(true);
    expect(mismoToken("vechete", "vechette")).toBe(true);
  });

  it("no tolera errores en palabras cortas", () => {
    expect(mismoToken("ana", "ema")).toBe(false);
    expect(mismoToken("cec", "cbc")).toBe(false);
  });

  it("acepta un prefijo común largo", () => {
    expect(mismoToken("marraffino", "marrafino")).toBe(true);
  });
});

describe("containment", () => {
  it("mide contra el conjunto chico y no contra la unión", () => {
    // Jaccard daría 0.33 y descartaría el candidato; containment da 1.0.
    expect(containment(["ballestena"], ["conrado", "balllestena"])).toBe(1);
  });

  it("no reutiliza un token para dos coincidencias", () => {
    expect(containment(["garcia", "garcia"], ["garcia", "fabio"])).toBe(0.5);
  });

  it("es 0 si no comparten nada", () => {
    expect(containment(["molino"], ["ferreteria"])).toBe(0);
    expect(containment([], ["molino"])).toBe(0);
  });
});

describe("proponerVinculos — código de abonado", () => {
  it("vincula con confianza ALTA por los códigos embebidos en el nombre", () => {
    const p = unica(contacto("Diaz Cesar 0145-0168-0169", 7, 140000));
    expect(p.confianza).toBe("ALTA");
    expect(p.elegido?.perfil_id).toBe("p-ruedas");
    expect(p.elegido?.senal).toBe("codigo_abonado");
    expect(p.conflicto_titular).toBe(false);
  });

  it("vincula 'Garcia Ebenezer 0147' con el titular de ESI-0147", () => {
    const p = unica(contacto("Garcia Ebenezer 0147", 5, 100000));
    expect(p.confianza).toBe("ALTA");
    expect(p.elegido?.perfil_id).toBe("p-ebenezer");
    expect(p.discrepancia).toBe(0);
  });

  it("ignora los emoji al leer el código", () => {
    const p = unica(contacto("Arturo Enriquez ⭐⭐⭐, 0061"));
    expect(p.confianza).toBe("ALTA");
    expect(p.elegido?.perfil_id).toBe("p-arturo");
  });

  it("NO lee 'ruta 12' ni 'ruta 11' como códigos de abonado", () => {
    // ESI-0012 (Marina Langbein) y ESI-0011 (Andres) existen: con un umbral de
    // 2 dígitos estos dos contactos darían vínculos ALTA a titulares ajenos.
    const [aceitera, cbc] = propuesta([contacto("Aceitera ruta 12", 2, 40000), contacto("CBC ruta 11")]);

    expect(aceitera.elegido?.perfil_id).not.toBe("p-langbein");
    expect(aceitera.candidatos.every((c) => c.senal !== "codigo_abonado")).toBe(true);

    expect(cbc.elegido?.perfil_id).not.toBe("p-andres");
    expect(cbc.candidatos.every((c) => c.senal !== "codigo_abonado")).toBe(true);
  });

  it("descarta un número de 3-4 dígitos que no existe como ref", () => {
    // La doble condición: formato válido PERO ESI-0777 no está en el padrón.
    const p = unica(contacto("Lote 777"));
    expect(p.candidatos.every((c) => c.senal !== "codigo_abonado")).toBe(true);
  });

  it("marca conflicto_titular cuando los códigos caen en titulares distintos", () => {
    const p = unica(contacto("Mezcla 0147-0145-0169", 3, 60000));
    expect(p.confianza).toBe("ALTA");
    expect(p.conflicto_titular).toBe(true);
    // Mayoritario: dos códigos de Ruedas contra uno de Ebenezer.
    expect(p.elegido?.perfil_id).toBe("p-ruedas");
  });
});

describe("proponerVinculos — nombre exacto", () => {
  it("vincula con ALTA aunque cambie el orden de las palabras", () => {
    const p = unica(contacto("Leiza Juan Alberto"));
    expect(p.confianza).toBe("ALTA");
    expect(p.elegido?.perfil_id).toBe("p-leiza");
    expect(p.elegido?.senal).toBe("nombre_exacto");
  });

  it("ignora la forma societaria", () => {
    const p = unica(contacto("El Molino S.A.", 2, 40000));
    expect(p.confianza).toBe("ALTA");
    expect(p.elegido?.perfil_id).toBe("p-molino");
    // El portal tiene 1 cuenta y Treinta factura 2: la brecha queda expuesta.
    expect(p.discrepancia).toBe(1);
  });
});

describe("proponerVinculos — acrónimo", () => {
  it("relaciona 'Centro de Empleados de Comercio' con 'C.e.c.'", () => {
    const p = unica(contacto("Centro de Empleados de Comercio", 3, 60000));
    expect(p.candidatos[0].perfil_id).toBe("p-cec");
    expect(p.candidatos[0].senal).toBe("acronimo");
    // Las 3 cuentas coinciden con las 3 del portal → se confirma sola.
    expect(p.confianza).toBe("MEDIA_CONFIRMADA");
    expect(p.elegido?.perfil_id).toBe("p-cec");
  });

  it("queda en MEDIA sin elegido si la cantidad de cuentas no coincide", () => {
    const p = unica(contacto("Centro de Empleados de Comercio", 5, 100000));
    expect(p.confianza).toBe("MEDIA");
    expect(p.elegido).toBeNull();
    expect(p.candidatos[0].perfil_id).toBe("p-cec");
  });
});

describe("proponerVinculos — tokens", () => {
  it("tolera el error de tipeo de 'Balllestena'", () => {
    const p = unica(contacto("Conrado Balllestena"));
    expect(p.candidatos[0].perfil_id).toBe("p-ballestena");
    expect(p.candidatos[0].senal).toBe("tokens");
    expect(p.confianza).toBe("MEDIA_CONFIRMADA");
  });

  it("deja en BAJA los parecidos flojos y no elige a nadie", () => {
    // 2 de 3 tokens contra "Ebenezer Chacra Galpon" → containment 0.67.
    const p = unica(contacto("Ebenezer Galpon Norte"));
    expect(p.confianza).toBe("BAJA");
    expect(p.elegido).toBeNull();
    expect(p.candidatos.length).toBeGreaterThan(0);
  });

  it("devuelve SIN_CANDIDATO cuando no se parece a nadie", () => {
    const p = unica(contacto("Panadería Zaragoza"));
    expect(p.confianza).toBe("SIN_CANDIDATO");
    expect(p.elegido).toBeNull();
    expect(p.candidatos).toEqual([]);
  });

  it("nunca devuelve más de 5 candidatos", () => {
    const p = unica(contacto("Ruta 12 Alimentos Aceites Molino Ruedas"));
    expect(p.candidatos.length).toBeLessThanOrEqual(5);
  });
});

describe("proponerVinculos — reglas transversales", () => {
  it("no usa la cantidad de cuentas para rankear candidatos", () => {
    // Si las cuentas entraran al score, "Ballestena" (1 cuenta) le ganaría a
    // cualquier titular parecido con más cuentas por el solo hecho de empatar.
    const p = unica(contacto("Nogoya Ruedas División", 1, 20000));
    expect(p.candidatos[0].perfil_id).toBe("p-ruedas");
    expect(p.candidatos[0].cuentas_en_base).toBe(9);
  });

  it("no ofrece el mismo titular como elegido de dos contactos", () => {
    const propuestas = propuesta([
      contacto("Diaz Cesar 0145-0168-0169", 7, 140000),
      contacto("Ruedas Nogoya División", 9, 180000),
    ]);

    const elegidos = propuestas.map((p) => p.elegido?.perfil_id).filter(Boolean);
    expect(new Set(elegidos).size).toBe(elegidos.length);

    // El desplazado baja a revisión humana con el motivo en el candidato.
    const desplazado = propuestas.find((p) => p.elegido === null);
    expect(desplazado?.confianza).toBe("MEDIA");
    expect(desplazado?.candidatos[0].detalle).toMatch(/ya asignado/);
  });

  it("no confirma un titular disputado por varios contactos con el mismo score", () => {
    // Caso real: "Andres" (1 cuenta) queda al tope de tres contactos distintos
    // de 1 cuenta. Confirmar al primero en orden alfabético sería inventar una
    // decisión; los tres tienen que ir a revisión humana.
    const propuestas = propuesta([
      contacto("Afranchino Santiago Andres"),
      contacto("Aguirre Andrea"),
      contacto("Anca Andres"),
    ]);

    expect(propuestas.map((p) => p.confianza)).toEqual(["MEDIA", "MEDIA", "MEDIA"]);
    expect(propuestas.every((p) => p.elegido === null)).toBe(true);
    expect(propuestas.every((p) => p.candidatos[0].perfil_id === "p-andres")).toBe(true);
  });

  it("sí confirma cuando la cantidad de cuentas deja un único reclamante", () => {
    // El mismo titular, pero sólo uno de los dos contactos empata en cuentas.
    const propuestas = propuesta([contacto("Aguirre Andrea", 1), contacto("Anca Andres", 4, 80000)]);

    expect(propuestas[0].confianza).toBe("MEDIA_CONFIRMADA");
    expect(propuestas[0].elegido?.perfil_id).toBe("p-andres");
    expect(propuestas[1].confianza).toBe("MEDIA");
    expect(propuestas[1].elegido).toBeNull();
  });

  it("es determinista: el orden de entrada no cambia quién gana el titular", () => {
    const a = contacto("Diaz Cesar 0145-0168-0169", 7, 140000);
    const b = contacto("Ruedas Nogoya División", 9, 180000);

    const directo = proponerVinculos([a, b], PADRON);
    const invertido = proponerVinculos([b, a], PADRON);

    const ganador = (ps: ReturnType<typeof proponerVinculos>) =>
      ps.find((p) => p.elegido?.perfil_id === "p-ruedas")?.contacto;

    expect(ganador(directo)).toBe(ganador(invertido));
  });

  it("respeta el orden de entrada en la salida", () => {
    const entrada = [contacto("Panadería Zaragoza"), contacto("Leiza Juan Alberto")];
    expect(proponerVinculos(entrada, PADRON).map((p) => p.contacto)).toEqual([
      "Panadería Zaragoza",
      "Leiza Juan Alberto",
    ]);
  });

  it("calcula la discrepancia contra el elegido", () => {
    const p = unica(contacto("Diaz Cesar 0145-0168-0169", 7, 140000));
    expect(p.cuentas_en_excel).toBe(7);
    expect(p.elegido?.cuentas_en_base).toBe(9);
    expect(p.discrepancia).toBe(-2);
  });

  it("no calcula discrepancia si no hay elegido", () => {
    expect(unica(contacto("Panadería Zaragoza")).discrepancia).toBeNull();
  });

  it("devuelve una propuesta por contacto y ninguna con padrón vacío", () => {
    const contactos = [contacto("Leiza Juan Alberto"), contacto("El Molino S.A.")];
    expect(proponerVinculos(contactos, []).every((p) => p.confianza === "SIN_CANDIDATO")).toBe(true);
    expect(proponerVinculos([], PADRON)).toEqual([]);
  });
});
