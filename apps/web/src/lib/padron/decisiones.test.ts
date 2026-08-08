import { describe, expect, it } from "vitest";
import {
  aplicarDecisiones,
  decididosSinTitular,
  detectarRenombrados,
  normalizarContacto,
  reservasDeDecisiones,
  resumirDecisiones,
  type DecisionPrevia,
} from "./decisiones";
import { diferenciasPorTitular, esVinculoFirme, reconciliarBrecha, titularesSinVinculo } from "./informe";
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

describe("reservasDeDecisiones — el reparto de titulares deja de ser ciego", () => {
  // El caso caro: dos contactos de Treinta traen el mismo código de abonado.
  // El matcher le da ALTA a los dos, uno gana el titular por orden alfabético y
  // el otro baja a MEDIA. Cuando el humano descarta al que ganó, el titular
  // tiene que quedar libre para el que sí corresponde.
  const PEREZ = titular("p-perez", "Perez", ["ESI-0147"]);
  const contactos = [contacto("Familia Perez 0147"), contacto("Perez 0147")];

  it("sin decisiones el reparto es el de siempre", () => {
    const propuestas = proponerVinculos(contactos, [PEREZ]);
    expect(propuestas.map((p) => [p.confianza, p.elegido?.perfil_id ?? null])).toEqual([
      ["ALTA", "p-perez"],
      ["MEDIA", null],
    ]);
  });

  it("descartar al contacto que ganó el titular se lo entrega al que corresponde", () => {
    const decisiones = [decision("Familia Perez 0147", "DESCARTADO", null, "es un flete")];
    const propuestas = aplicarDecisiones(
      proponerVinculos(contactos, [PEREZ], reservasDeDecisiones(contactos, decisiones)),
      decisiones,
    );

    expect(propuestas.map((p) => [p.contacto, p.confianza, p.elegido?.perfil_id ?? null])).toEqual([
      ["Familia Perez 0147", "DECIDIDA", null],
      ["Perez 0147", "ALTA", "p-perez"],
    ]);
    // Y el titular deja de figurar como candidato a baja mes tras mes.
    expect(titularesSinVinculo([PEREZ], propuestas)).toEqual([]);
  });

  it("un titular ya vinculado a mano no se auto-confirma sobre otro contacto", () => {
    // La pasada 3 (MEDIA_CONFIRMADA) se apoya en que NADIE MÁS reclama el
    // titular. Una decisión humana es el reclamo más fuerte que hay, así que
    // "Martinez Roberto" —que sin decisiones se confirma solo— vuelve a MEDIA.
    const MARTINEZ = titular("p-martinez", "Martinez", ["ESI-0500"]);
    const contactosMartinez = [contacto("Martinez Roberto"), contacto("Distribuidora Martinez", 2)];
    expect(proponerVinculos(contactosMartinez, [MARTINEZ])[0].confianza).toBe("MEDIA_CONFIRMADA");

    const decisiones = [decision("Distribuidora Martinez", "VINCULADO", MARTINEZ)];
    const propuestas = proponerVinculos(
      contactosMartinez,
      [MARTINEZ],
      reservasDeDecisiones(contactosMartinez, decisiones),
    );

    expect(propuestas[0].confianza).toBe("MEDIA");
    expect(propuestas[0].elegido).toBeNull();
  });

  it("una señal dura de otro contacto SÍ sigue valiendo: son dos fichas del mismo cliente", () => {
    // El código de abonado es evidencia sobre ESE contacto. Que el humano haya
    // vinculado al otro no la borra; el informe agrupa las dos por titular.
    const decisiones = [decision("Familia Perez 0147", "VINCULADO", PEREZ)];
    const propuestas = aplicarDecisiones(
      proponerVinculos(contactos, [PEREZ], reservasDeDecisiones(contactos, decisiones)),
      decisiones,
    );

    expect(propuestas.filter(esVinculoFirme).map((p) => p.contacto)).toEqual([
      "Familia Perez 0147",
      "Perez 0147",
    ]);
    expect(diferenciasPorTitular(propuestas)).toHaveLength(1);
  });

  it("una decisión cuyo contacto no está en este export no reserva nada", () => {
    // El export es de DEUDA: el que pagó no figura. Reservarle el titular
    // igual sacaría de la conciliación a un cliente que otro contacto reclama.
    const reservas = reservasDeDecisiones(contactos, [decision("Un Cliente Que Pagó", "VINCULADO", PEREZ)]);

    expect([...reservas.titulares]).toEqual([]);
    expect([...reservas.contactos]).toEqual([]);
  });

  it("las PENDIENTE no reservan: son propuestas guardadas, no decisiones", () => {
    const reservas = reservasDeDecisiones(contactos, [decision("Perez 0147", "PENDIENTE", PEREZ)]);

    expect([...reservas.titulares]).toEqual([]);
    expect([...reservas.contactos]).toEqual([]);
  });
});

describe("dos contactos de Treinta sobre el mismo titular", () => {
  // Dos fichas del mismo cliente en Treinta es un caso real. Con una decisión
  // VINCULADO las dos quedan firmes, y ahí la aritmética del informe tiene que
  // seguir cerrando.
  const ZARAGOZA = titular("p-zar", "Zaragoza Hnos", ["ESI-0001", "ESI-0002", "ESI-0003"]);
  const OTRO = titular("p-otro", "Fernandez Ruben", ["ESI-0004"]);
  const PADRON_ZAR = [ZARAGOZA, OTRO];
  const contactos = [contacto("Zaragoza Hnos", 2), contacto("Panadería Zaragoza", 1)];
  const decisiones = [decision("Panadería Zaragoza", "VINCULADO", ZARAGOZA)];
  const propuestas = aplicarDecisiones(
    proponerVinculos(contactos, PADRON_ZAR, reservasDeDecisiones(contactos, decisiones)),
    decisiones,
  );

  it("la identidad de la brecha cierra igual", () => {
    const brecha = reconciliarBrecha(PADRON_ZAR, propuestas);

    expect(brecha.vinculosFirmes).toBe(2);
    expect(brecha.titularesVinculados).toBe(1);
    // Las 3 cuentas del titular entran UNA vez, no una por contacto.
    expect(brecha.ajusteFirmes).toBe(0);
    expect(brecha.ajusteFirmes + brecha.cuentasPortalSueltas - brecha.cuentasTreintaSueltas).toBe(brecha.diferencia);
  });

  it("la diferencia se calcula sobre el titular, no sobre cada ficha", () => {
    const diferencias = diferenciasPorTitular(propuestas);

    expect(diferencias).toHaveLength(1);
    expect(diferencias[0].contactos).toEqual(["Zaragoza Hnos", "Panadería Zaragoza"]);
    expect(diferencias[0].cuentas_en_excel).toBe(3);
    expect(diferencias[0].cuentas_en_base).toBe(3);
    // Sin agregar, el informe pedía explicar 1 y 2 cuentas fantasma.
    expect(diferencias[0].discrepancia).toBe(0);
  });
});

describe("decididosSinTitular", () => {
  const contactos = [contacto("Panadería Zaragoza", 3), contacto("Aguirre Andrea"), contacto("Leiza Juan Alberto")];
  const decisiones = [
    decision("Aguirre Andrea", "DESCARTADO", null, "no es ninguno de los candidatos"),
    decision("Panadería Zaragoza", "SIN_CLIENTE", null, "hay que darla de alta"),
  ];
  const propuestas = aplicarDecisiones(
    proponerVinculos(contactos, PADRON, reservasDeDecisiones(contactos, decisiones)),
    decisiones,
  );

  it("los rescata: no aparecen en ninguna otra sección del informe", () => {
    // Ni firmes (sin elegido), ni ambiguos (no son MEDIA/BAJA), ni sin
    // candidato (no son SIN_CANDIDATO), pero sus cuentas siguen en la brecha.
    const invisibles = propuestas.filter(
      (p) => p.confianza === "DECIDIDA" && p.elegido === null,
    );
    expect(invisibles).toHaveLength(2);

    expect(decididosSinTitular(propuestas, decisiones)).toEqual([
      {
        contacto: "Panadería Zaragoza",
        estado: "SIN_CLIENTE",
        notas: "hay que darla de alta",
        cuentas_en_excel: 3,
        importe_en_excel: 60000,
      },
      {
        contacto: "Aguirre Andrea",
        estado: "DESCARTADO",
        notas: "no es ninguno de los candidatos",
        cuentas_en_excel: 1,
        importe_en_excel: 20000,
      },
    ]);
  });

  it("la brecha los separa de lo que todavía pide decisión humana", () => {
    const brecha = reconciliarBrecha(PADRON, propuestas);

    expect(brecha.contactosDecididos).toBe(2);
    expect(brecha.cuentasTreintaDecididas).toBe(4);
    expect(brecha.contactosAResolver + brecha.contactosDecididos).toBe(brecha.contactosSueltos);
    expect(brecha.cuentasTreintaAResolver + brecha.cuentasTreintaDecididas).toBe(brecha.cuentasTreintaSueltas);
  });

  it("sin decisiones no hay ninguno", () => {
    expect(decididosSinTitular(proponerVinculos(contactos, PADRON), [])).toEqual([]);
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
