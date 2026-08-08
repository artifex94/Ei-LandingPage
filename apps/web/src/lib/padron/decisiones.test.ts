import { describe, expect, it } from "vitest";
import {
  aplicarDecisiones,
  detectarRenombrados,
  normalizarContacto,
  resumirDecisiones,
  type DecisionPrevia,
} from "./decisiones";
import { reconciliarBrecha, titularesSinVinculo } from "./informe";
import { proponerVinculos } from "./matcheo";
import type { ContactoExterno, TitularBase } from "./tipos";

function titular(perfil_id: string, nombre: string, refs: string[]): TitularBase {
  return { perfil_id, nombre, telefono: null, refs, cuentas: refs.length };
}

function contacto(nombre: string, cuentas = 1): ContactoExterno {
  return { contacto: nombre, cuentas, importe: cuentas * 20000, filas: [1] };
}

function decision(
  contacto_externo: string,
  estado: DecisionPrevia["estado"],
  titularDecidido: TitularBase | null = null,
  notas: string | null = null,
): DecisionPrevia {
  return { contacto_externo, estado, titular: titularDecidido, notas };
}

const LEIZA = titular("p-leiza", "Juan Alberto Leiza", ["ESI-0176"]);
const MOLINO = titular("p-molino", "El Molino", ["ESI-0078"]);
const ANDRES = titular("p-andres", "Andres", ["ESI-0011"]);
const PADRON = [LEIZA, MOLINO, ANDRES];

describe("normalizarContacto", () => {
  it("recorta las puntas: el export real trae 'Cudini Marcelo ' con espacio final", () => {
    expect(normalizarContacto("Cudini Marcelo ")).toBe("Cudini Marcelo");
  });

  it("colapsa los espacios internos", () => {
    expect(normalizarContacto("  Diaz   Cesar  ")).toBe("Diaz Cesar");
  });

  it("NO toca mayúsculas ni acentos: es la identidad, no la llave de búsqueda", () => {
    expect(normalizarContacto("Panadería ZARAGOZA")).toBe("Panadería ZARAGOZA");
  });
});

describe("aplicarDecisiones — sin decisiones guardadas", () => {
  // La garantía que fija esta fase: mientras la tabla esté vacía, el informe
  // tiene que salir EXACTAMENTE igual que en la Fase 0.
  const contactos = [
    contacto("Leiza Juan Alberto"),
    contacto("El Molino S.A."),
    contacto("Aguirre Andrea"),
    contacto("Panadería Zaragoza", 3),
  ];
  const propuestas = proponerVinculos(contactos, PADRON);

  it("devuelve las propuestas idénticas", () => {
    expect(aplicarDecisiones(propuestas, [])).toEqual(propuestas);
  });

  it("no altera ninguna conclusión derivada del informe", () => {
    const conDecisiones = aplicarDecisiones(propuestas, []);

    expect(reconciliarBrecha(PADRON, conDecisiones)).toEqual(reconciliarBrecha(PADRON, propuestas));
    expect(titularesSinVinculo(PADRON, conDecisiones)).toEqual(titularesSinVinculo(PADRON, propuestas));
    expect(conDecisiones.map((p) => p.confianza)).toEqual(propuestas.map((p) => p.confianza));
  });

  it("tampoco cambia nada si lo único guardado son propuestas PENDIENTE", () => {
    // `--aplicar` guarda las propuestas del matcher en PENDIENTE. Si esas
    // filas pisaran al matcher, el informe quedaría congelado en la primera
    // corrida y ninguna mejora del matcheo se vería nunca.
    const pendientes = [
      decision("Aguirre Andrea", "PENDIENTE", ANDRES),
      decision("Panadería Zaragoza", "PENDIENTE"),
    ];
    expect(aplicarDecisiones(propuestas, pendientes)).toEqual(propuestas);
  });
});

describe("aplicarDecisiones — una decisión gana sobre cualquier señal", () => {
  it("VINCULADO pisa al matcher aunque haya elegido otro titular", () => {
    // El matcher ata "Leiza Juan Alberto" a Leiza por nombre exacto (ALTA).
    const propuestas = proponerVinculos([contacto("Leiza Juan Alberto")], PADRON);
    expect(propuestas[0].confianza).toBe("ALTA");
    expect(propuestas[0].elegido?.perfil_id).toBe("p-leiza");

    const [decidida] = aplicarDecisiones(propuestas, [
      decision("Leiza Juan Alberto", "VINCULADO", MOLINO, "es la razón social del molino"),
    ]);

    expect(decidida.confianza).toBe("DECIDIDA");
    expect(decidida.elegido?.perfil_id).toBe("p-molino");
    expect(decidida.elegido?.senal).toBe("decision_previa");
    expect(decidida.elegido?.detalle).toContain("es la razón social del molino");
    expect(decidida.candidatos[0].perfil_id).toBe("p-molino");
  });

  it("recalcula la discrepancia contra las cuentas del titular decidido", () => {
    const propuestas = proponerVinculos([contacto("Zaragoza Hnos", 4)], PADRON);
    const [decidida] = aplicarDecisiones(propuestas, [decision("Zaragoza Hnos", "VINCULADO", LEIZA)]);

    expect(decidida.discrepancia).toBe(3); // 4 en Treinta, 1 en el portal
  });

  it("DESCARTADO vacía los candidatos: es memoria negativa, no vuelve a preguntar", () => {
    const propuestas = proponerVinculos([contacto("Aguirre Andrea")], PADRON);
    expect(propuestas[0].candidatos.length).toBeGreaterThan(0);

    const [decidida] = aplicarDecisiones(propuestas, [decision("Aguirre Andrea", "DESCARTADO")]);

    expect(decidida.confianza).toBe("DECIDIDA");
    expect(decidida.elegido).toBeNull();
    expect(decidida.candidatos).toEqual([]);
    expect(decidida.discrepancia).toBeNull();
  });

  it("un titular descartado deja de aparecer reclamado en el informe", () => {
    // El valor concreto de la memoria negativa: "Andres" dejaba de figurar
    // como reclamado por "Aguirre Andrea" recién cuando alguien lo descartaba,
    // y esa decisión se perdía en cada corrida.
    const propuestas = aplicarDecisiones(proponerVinculos([contacto("Aguirre Andrea")], PADRON), [
      decision("Aguirre Andrea", "DESCARTADO"),
    ]);
    const sueltos = titularesSinVinculo(PADRON, propuestas);

    expect(sueltos.every((s) => s.reclamantes.length === 0)).toBe(true);
  });

  it("SIN_CLIENTE e IGNORADO también cierran el contacto sin titular", () => {
    const propuestas = proponerVinculos([contacto("Panadería Zaragoza", 2), contacto("Aguirre Andrea")], PADRON);
    const decididas = aplicarDecisiones(propuestas, [
      decision("Panadería Zaragoza", "SIN_CLIENTE"),
      decision("Aguirre Andrea", "IGNORADO"),
    ]);

    expect(decididas.map((p) => p.confianza)).toEqual(["DECIDIDA", "DECIDIDA"]);
    expect(decididas.every((p) => p.elegido === null && p.candidatos.length === 0)).toBe(true);
  });

  it("un vínculo DECIDIDO cuenta como firme y saca al titular de la brecha", () => {
    const propuestas = aplicarDecisiones(proponerVinculos([contacto("Zaragoza Hnos")], PADRON), [
      decision("Zaragoza Hnos", "VINCULADO", MOLINO),
    ]);
    const brecha = reconciliarBrecha(PADRON, propuestas);

    expect(brecha.vinculosFirmes).toBe(1);
    expect(titularesSinVinculo(PADRON, propuestas).map((s) => s.titular.perfil_id)).toEqual([
      "p-leiza",
      "p-andres",
    ]);
  });

  it("empareja el contacto aunque el export lo traiga con espacio de más", () => {
    const propuestas = proponerVinculos([contacto("Cudini Marcelo ")], PADRON);
    const [decidida] = aplicarDecisiones(propuestas, [decision("Cudini Marcelo", "VINCULADO", ANDRES)]);

    expect(decidida.confianza).toBe("DECIDIDA");
    expect(decidida.elegido?.perfil_id).toBe("p-andres");
  });
});

describe("aplicarDecisiones — contacto renombrado", () => {
  const YA_DECIDIDO = decision("Perez Juan Carlos", "VINCULADO", MOLINO);

  it("NO hereda la decisión: la ofrece como candidato con la pregunta escrita", () => {
    const propuestas = proponerVinculos([contacto("Juan Carlos Perez")], PADRON);
    const [sugerida] = aplicarDecisiones(propuestas, [YA_DECIDIDO]);

    expect(sugerida.confianza).not.toBe("DECIDIDA");
    expect(sugerida.elegido).toBeNull();

    const candidato = sugerida.candidatos.find((c) => c.perfil_id === "p-molino");
    expect(candidato?.senal).toBe("decision_previa");
    expect(candidato?.detalle).toContain("«Perez Juan Carlos»");
    expect(candidato?.detalle).toContain("¿es el mismo cliente?");
  });

  it("sube de SIN_CANDIDATO a MEDIA para que la sugerencia se vea en el informe", () => {
    const propuestas = proponerVinculos([contacto("Juan Carlos Perez")], PADRON);
    expect(propuestas[0].confianza).toBe("SIN_CANDIDATO");

    expect(aplicarDecisiones(propuestas, [YA_DECIDIDO])[0].confianza).toBe("MEDIA");
  });

  it("si el titular ya era candidato, le anota la pregunta en vez de duplicarlo", () => {
    const propuestas = proponerVinculos([contacto("El Molino")], PADRON);
    const [sugerida] = aplicarDecisiones(propuestas, [decision("Molino El", "VINCULADO", MOLINO)]);

    expect(sugerida.candidatos.filter((c) => c.perfil_id === "p-molino")).toHaveLength(1);
    expect(sugerida.candidatos[0].detalle).toContain("¿es el mismo cliente?");
  });

  it("la decisión propia del contacto manda por sobre cualquier sugerencia por nombre", () => {
    const propuestas = proponerVinculos([contacto("Juan Carlos Perez")], PADRON);
    const [decidida] = aplicarDecisiones(propuestas, [YA_DECIDIDO, decision("Juan Carlos Perez", "DESCARTADO")]);

    expect(decidida.confianza).toBe("DECIDIDA");
    expect(decidida.candidatos).toEqual([]);
  });

  it("una decisión sin titular no sugiere nada", () => {
    const propuestas = proponerVinculos([contacto("Juan Carlos Perez")], PADRON);
    const decididas = aplicarDecisiones(propuestas, [decision("Perez Juan Carlos", "SIN_CLIENTE")]);

    expect(decididas).toEqual(propuestas);
  });
});

describe("detectarRenombrados", () => {
  it("lista el par contacto nuevo ↔ contacto ya decidido", () => {
    const propuestas = proponerVinculos([contacto("Juan Carlos Perez"), contacto("Aguirre Andrea")], PADRON);
    const renombrados = detectarRenombrados(propuestas, [decision("Perez Juan Carlos", "VINCULADO", MOLINO)]);

    expect(renombrados).toEqual([
      { contacto: "Juan Carlos Perez", contacto_decidido: "Perez Juan Carlos", titular: MOLINO },
    ]);
  });

  it("no reporta al contacto que ya tiene su propia decisión", () => {
    const propuestas = proponerVinculos([contacto("Perez Juan Carlos")], PADRON);
    expect(detectarRenombrados(propuestas, [decision("Perez Juan Carlos", "VINCULADO", MOLINO)])).toEqual([]);
  });
});

describe("resumirDecisiones", () => {
  it("cuenta por estado y separa lo que esta corrida pudo aplicar", () => {
    const propuestas = proponerVinculos([contacto("Leiza Juan Alberto"), contacto("Aguirre Andrea")], PADRON);
    const resumen = resumirDecisiones(propuestas, [
      decision("Leiza Juan Alberto", "VINCULADO", LEIZA),
      decision("Aguirre Andrea", "DESCARTADO"),
      decision("Un Cliente Que Pagó", "VINCULADO", MOLINO),
      decision("Otro Contacto", "PENDIENTE"),
    ]);

    expect(resumen.total).toBe(4);
    expect(resumen.porEstado).toEqual({
      PENDIENTE: 1,
      VINCULADO: 2,
      DESCARTADO: 1,
      SIN_CLIENTE: 0,
      IGNORADO: 0,
    });
    // Las PENDIENTE no cuentan como decisión humana en ninguna de las dos columnas.
    expect(resumen.aplicadas).toBe(2);
    expect(resumen.sinContactoEnExport).toBe(1);
  });

  it("con la tabla vacía todos los contadores son cero", () => {
    const resumen = resumirDecisiones(proponerVinculos([contacto("Leiza Juan Alberto")], PADRON), []);

    expect(resumen.total).toBe(0);
    expect(resumen.aplicadas).toBe(0);
    expect(resumen.sinContactoEnExport).toBe(0);
    expect(resumen.renombrados).toEqual([]);
  });
});
