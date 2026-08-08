import { describe, expect, it } from "vitest";
import { conciliar } from "./conciliacion";
import { aplicarDecisiones, reservasDeDecisiones, type DecisionPrevia } from "./decisiones";
import { proponerVinculos } from "./matcheo";
import type { ContactoExterno, TitularBase } from "./tipos";

function titular(perfil_id: string, nombre: string, refs: string[]): TitularBase {
  return { perfil_id, nombre, telefono: null, refs, cuentas: refs.length };
}

function contacto(nombre: string, cuentas = 1): ContactoExterno {
  return { contacto: nombre, cuentas, importe: cuentas * 20000, filas: [1] };
}

const LEIZA = titular("p-leiza", "Juan Alberto Leiza", ["ESI-0176"]);
const MOLINO = titular("p-molino", "El Molino", ["ESI-0078"]);
const ZARAGOZA = titular("p-zaragoza", "Zaragoza Hnos", ["ESI-0044", "ESI-0045", "ESI-0046"]);
const PADRON = [LEIZA, MOLINO, ZARAGOZA];

const CONTACTOS = [
  contacto("Leiza Juan Alberto"),
  contacto("El Molino S.A."),
  contacto("Panadería Zaragoza", 3),
];

describe("conciliar", () => {
  it("da EXACTAMENTE lo mismo que encadenar los tres pasos a mano", () => {
    // Es toda la razón de ser del módulo: la pantalla y el script tienen que
    // correr la misma secuencia, en el mismo orden. Si esta prueba se rompe es
    // porque una de las dos vería un padrón distinto del que ve la otra.
    const decisiones: DecisionPrevia[] = [
      { contacto_externo: "Panadería Zaragoza", estado: "DESCARTADO", titular: null, notas: null },
    ];

    const aMano = proponerVinculos(CONTACTOS, PADRON, reservasDeDecisiones(CONTACTOS, decisiones));
    const resultado = conciliar(CONTACTOS, PADRON, decisiones);

    expect(resultado.propuestasCrudas).toEqual(aMano);
    expect(resultado.propuestas).toEqual(aplicarDecisiones(aMano, decisiones));
  });

  it("sin decisiones guardadas, las crudas y las finales son la misma cosa", () => {
    const { propuestasCrudas, propuestas } = conciliar(CONTACTOS, PADRON, []);
    expect(propuestas).toEqual(propuestasCrudas);
  });

  it("un contacto ya decidido no compite: la conclusión la pone la decisión, no el parecido", () => {
    // Las dos mitades del contrato en un solo caso. La propuesta CRUDA —lo que
    // se persiste— sale sin titular porque el contacto no juega ninguna pasada
    // del reparto; la propuesta FINAL sale DECIDIDA, que es lo que se muestra.
    const decisiones: DecisionPrevia[] = [
      { contacto_externo: "El Molino S.A.", estado: "IGNORADO", titular: null, notas: "es un proveedor" },
    ];
    const { propuestasCrudas, propuestas } = conciliar(CONTACTOS, PADRON, decisiones);

    const crudaMolino = propuestasCrudas.find((p) => p.contacto === "El Molino S.A.")!;
    const finalMolino = propuestas.find((p) => p.contacto === "El Molino S.A.")!;

    expect(crudaMolino.confianza).not.toBe("DECIDIDA");
    expect(crudaMolino.elegido).toBeNull();
    expect(finalMolino.confianza).toBe("DECIDIDA");
    expect(finalMolino.elegido).toBeNull();
    // Y los candidatos se vacían: sin eso el contacto volvería a la sección de
    // ambiguos con los mismos candidatos que una persona ya rechazó.
    expect(finalMolino.candidatos).toEqual([]);
  });

  it("reserva ANTES de matchear: un contacto descartado libera el titular que tenía tomado", () => {
    // Si las reservas se aplicaran después del matcheo, el titular seguiría
    // bloqueado por el contacto descartado y el que sí corresponde volvería a
    // pedir decisión humana todos los meses.
    const contactos = [contacto("Zaragoza", 3), contacto("Panadería Zaragoza", 3)];
    const decisiones: DecisionPrevia[] = [
      { contacto_externo: "Panadería Zaragoza", estado: "DESCARTADO", titular: null, notas: null },
    ];

    const { propuestas } = conciliar(contactos, [ZARAGOZA], decisiones);
    const zaragoza = propuestas.find((p) => p.contacto === "Zaragoza")!;

    expect(zaragoza.elegido?.perfil_id).toBe("p-zaragoza");
  });
});
