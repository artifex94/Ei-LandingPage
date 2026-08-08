import { describe, expect, it } from "vitest";
import {
  diferenciasPorTitular,
  distribuirPrecios,
  esTitularDelPadron,
  reconciliarBrecha,
  titularesSinVinculo,
} from "./informe";
import { proponerVinculos } from "./matcheo";
import type { ContactoExterno, PropuestaVinculo, TitularBase } from "./tipos";

function titular(perfil_id: string, nombre: string, refs: string[]): TitularBase {
  return { perfil_id, nombre, telefono: null, refs, cuentas: refs.length };
}

function contacto(nombre: string, cuentas = 1): ContactoExterno {
  return { contacto: nombre, cuentas, importe: cuentas * 20000, filas: [1] };
}

describe("esTitularDelPadron", () => {
  it("acepta las refs de SoftGuard", () => {
    expect(esTitularDelPadron(titular("p1", "Cliente Real", ["ESI-0011"]))).toBe(true);
    expect(esTitularDelPadron(titular("p2", "Lucio", ["ESI-999B"]))).toBe(true);
  });

  it("rechaza los perfiles de prueba y las semillas, no sólo TST-/DEMO-", () => {
    // Los seeds SG- no arrancan con TST- ni DEMO-, así que una lista de
    // prefijos de prueba los dejaba adentro del padrón y de la brecha.
    expect(esTitularDelPadron(titular("p3", "Ramiro Escobar", ["TST-001", "TST-002"]))).toBe(false);
    expect(esTitularDelPadron(titular("p4", "Demo Cliente Portal", ["DEMO-9999"]))).toBe(false);
    expect(esTitularDelPadron(titular("p5", "Roberto Fernández", ["SG-2001", "SG-2002"]))).toBe(false);
  });
});

describe("titularesSinVinculo", () => {
  const PADRON = [
    titular("p-leiza", "Juan Alberto Leiza", ["ESI-0176"]),
    titular("p-andres", "Andres", ["ESI-0011"]),
    titular("p-molino", "El Molino", ["ESI-0078"]),
  ];

  it("separa al titular que nadie reclama del que reclama un contacto sin resolver", () => {
    const propuestas = proponerVinculos([contacto("Leiza Juan Alberto"), contacto("Aguirre Andrea")], PADRON);
    const sueltos = titularesSinVinculo(PADRON, propuestas);

    expect(sueltos.map((s) => s.titular.perfil_id)).toEqual(["p-andres", "p-molino"]);
    expect(sueltos[0].reclamantes).toEqual(["Aguirre Andrea"]);
    expect(sueltos[1].reclamantes).toEqual([]);
  });
});

describe("reconciliarBrecha", () => {
  const PADRON = [
    titular("p-ruedas", "División Ruedas Nogoya", ["ESI-0145", "ESI-0168", "ESI-0169"]),
    titular("p-andres", "Andres", ["ESI-0011"]),
    titular("p-molino", "El Molino", ["ESI-0078"]),
  ];

  it("descompone la diferencia en términos que suman exactamente", () => {
    const contactos = [
      contacto("Diaz Cesar 0145-0168-0169", 2), // firme, el portal tiene 1 cuenta más
      contacto("Panadería Zaragoza", 4), // sin candidato: sólo está en Treinta
    ];
    const brecha = reconciliarBrecha(PADRON, proponerVinculos(contactos, PADRON));

    expect(brecha.cuentasPortal).toBe(5);
    expect(brecha.cuentasTreinta).toBe(6);
    expect(brecha.diferencia).toBe(-1);

    expect(brecha.ajusteFirmes).toBe(1);
    expect(brecha.cuentasPortalSueltas).toBe(2);
    expect(brecha.cuentasTreintaSueltas).toBe(4);
    expect(brecha.ajusteFirmes + brecha.cuentasPortalSueltas - brecha.cuentasTreintaSueltas).toBe(brecha.diferencia);
  });

  it("cierra igual cuando no hay ningún vínculo firme", () => {
    const brecha = reconciliarBrecha(PADRON, proponerVinculos([contacto("Panadería Zaragoza", 4)], PADRON));

    expect(brecha.vinculosFirmes).toBe(0);
    expect(brecha.ajusteFirmes).toBe(0);
    expect(brecha.ajusteFirmes + brecha.cuentasPortalSueltas - brecha.cuentasTreintaSueltas).toBe(brecha.diferencia);
  });

  it("no cuenta como vínculo firme al que apunta a un titular fuera del padrón", () => {
    const conPrueba = [...PADRON, titular("p-tst", "Panaderia Zaragoza", ["TST-001"])];
    const propuestas = proponerVinculos([contacto("Panadería Zaragoza", 1)], conPrueba);
    const brecha = reconciliarBrecha(PADRON, propuestas);

    expect(propuestas[0].elegido?.perfil_id).toBe("p-tst");
    expect(brecha.vinculosFirmes).toBe(0);
    expect(brecha.cuentasTreintaSueltas).toBe(1);
    expect(brecha.ajusteFirmes + brecha.cuentasPortalSueltas - brecha.cuentasTreintaSueltas).toBe(brecha.diferencia);
  });
});

describe("un titular reclamado en firme por dos contactos", () => {
  // Se arma a mano porque el matcher no lo produce solo: sale de una decisión
  // humana VINCULADO sobre un contacto cuyo titular otro contacto ya matcheó.
  const ZARAGOZA = titular("p-zar", "Zaragoza Hnos", ["ESI-0001", "ESI-0002", "ESI-0003"]);
  const PADRON = [ZARAGOZA, titular("p-otro", "Fernandez Ruben", ["ESI-0004"])];

  function firme(nombre: string, cuentas: number): PropuestaVinculo {
    const elegido = {
      perfil_id: ZARAGOZA.perfil_id,
      nombre: ZARAGOZA.nombre,
      cuentas_en_base: ZARAGOZA.cuentas,
      score: 1,
      senal: "decision_previa" as const,
      detalle: "",
      evidencia_fragil: false,
    };
    return {
      contacto: nombre,
      contacto_norm: nombre.toLowerCase(),
      cuentas_en_excel: cuentas,
      importe_en_excel: cuentas * 20000,
      confianza: "DECIDIDA",
      elegido,
      candidatos: [elegido],
      discrepancia: cuentas - ZARAGOZA.cuentas,
      conflicto_titular: false,
    };
  }

  const propuestas = [firme("Zaragoza Hnos", 2), firme("Panadería Zaragoza", 1)];

  it("suma sus cuentas UNA sola vez: la identidad de la brecha no se rompe", () => {
    const brecha = reconciliarBrecha(PADRON, propuestas);

    expect(brecha.vinculosFirmes).toBe(2);
    expect(brecha.titularesVinculados).toBe(1);
    expect(brecha.ajusteFirmes).toBe(0);
    expect(brecha.ajusteFirmes + brecha.cuentasPortalSueltas - brecha.cuentasTreintaSueltas).toBe(brecha.diferencia);
  });

  it("los agrupa en una fila y la diferencia real es cero", () => {
    expect(diferenciasPorTitular(propuestas)).toEqual([
      {
        perfil_id: "p-zar",
        titular: "Zaragoza Hnos",
        contactos: ["Zaragoza Hnos", "Panadería Zaragoza"],
        cuentas_en_excel: 3,
        cuentas_en_base: 3,
        discrepancia: 0,
      },
    ]);
  });
});

describe("distribuirPrecios", () => {
  it("separa el precio de lista de los acuerdos particulares", () => {
    const distribucion = distribuirPrecios([
      { ref: "ESI-0001", titular: "Uno", costo: 15000 },
      { ref: "ESI-0002", titular: "Dos", costo: 15000 },
      { ref: "ESI-0003", titular: "Tres", costo: 11200 },
      { ref: "ESI-0004", titular: "Cuatro", costo: null },
    ]);

    expect(distribucion.dominante).toEqual({ costo: 15000, cuentas: 2 });
    expect(distribucion.particulares.map((c) => c.ref)).toEqual(["ESI-0003"]);
    expect(distribucion.sinPrecioPropio).toBe(1);
  });

  it("no inventa un precio dominante si ninguna cuenta tiene precio propio", () => {
    const distribucion = distribuirPrecios([{ ref: "ESI-0001", titular: "Uno", costo: null }]);
    expect(distribucion.dominante).toBeNull();
    expect(distribucion.particulares).toEqual([]);
  });
});

describe("propiedades sobre una corrida completa", () => {
  it("ningún titular vinculado en firme aparece en la lista de sueltos", () => {
    const padron = [
      titular("p-leiza", "Juan Alberto Leiza", ["ESI-0176"]),
      titular("p-molino", "El Molino", ["ESI-0078"]),
    ];
    const propuestas: PropuestaVinculo[] = proponerVinculos(
      [contacto("Leiza Juan Alberto"), contacto("El Molino S.A.")],
      padron,
    );
    const sueltos = titularesSinVinculo(padron, propuestas);

    expect(sueltos).toEqual([]);
  });
});
