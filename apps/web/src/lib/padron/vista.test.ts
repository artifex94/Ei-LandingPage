import { describe, expect, it } from "vitest";
import { armarVista, type EntradaVista } from "./vista";
import type { DecisionPrevia } from "./decisiones";
import type { FilaTreinta, PeriodoAuditoria } from "./parseo-treinta";
import type { TitularBase, VinculoGuardado } from "./tipos";

const PERIODO: PeriodoAuditoria = { mes: 8, anio: 2026 };

function titular(perfil_id: string, nombre: string, refs: string[]): TitularBase {
  return { perfil_id, nombre, telefono: null, refs, cuentas: refs.length };
}

let siguienteFila = 1;

function fila(
  contacto: string,
  producto: string,
  dia: number,
  mes = 8,
  extra: Partial<FilaTreinta> = {},
): FilaTreinta {
  return {
    fila: siguienteFila++,
    fecha: new Date(Date.UTC(2026, mes - 1, dia)),
    vendedor: "",
    descripcion: "Abono mensual",
    contacto,
    producto,
    cantidad: 1,
    precio_unitario: 20000,
    total: 20000,
    ...extra,
  };
}

const LEIZA = titular("p-leiza", "Juan Alberto Leiza", ["ESI-0176"]);
const MOLINO = titular("p-molino", "El Molino", ["ESI-0078"]);
const ZARAGOZA = titular("p-zaragoza", "Zaragoza Hnos", ["ESI-0044", "ESI-0045"]);
const PRUEBA = titular("p-test", "Cuenta de prueba", ["SG-0001"]);
const PADRON = [LEIZA, MOLINO, ZARAGOZA, PRUEBA];

function entrada(over: Partial<EntradaVista> = {}): EntradaVista {
  siguienteFila = 1;
  return {
    periodo: PERIODO,
    filas: [
      fila("Leiza Juan Alberto", "Agosto", 3),
      fila("El Molino S.A.", "Agosto", 3),
      fila("Panaderia Bonaparte", "Agosto", 4),
    ],
    titulares: PADRON,
    decisiones: [],
    vinculos: [],
    ...over,
  };
}

describe("armarVista — las tres listas", () => {
  it("separa lo que pide decisión, lo ya resuelto y lo que no se parece a nadie", () => {
    const vista = armarVista(entrada());

    expect(vista.cola.map((c) => c.contacto)).toContain("Leiza Juan Alberto");
    expect(vista.cola.map((c) => c.contacto)).toContain("El Molino S.A.");
    expect(vista.sinCandidato.map((c) => c.contacto)).toEqual(["Panaderia Bonaparte"]);
    expect(vista.resueltos).toEqual([]);
  });

  it("primero lo que pide trabajo humano: los ambiguos arriba, lo firme abajo", () => {
    // Poner las 70 propuestas firmes arriba obliga a scrollearlas enteras para
    // llegar a las que hay que pensar, que son la razón de ser de la pantalla.
    const vista = armarVista(
      entrada({
        filas: [
          fila("Leiza Juan Alberto", "Agosto", 3), // nombre idéntico → firme
          fila("Zaragoza", "Agosto", 5), // parecido, dos cuentas contra una → ambiguo
        ],
      }),
    );

    expect(vista.cola[0].firme).toBe(false);
    expect(vista.cola[vista.cola.length - 1].firme).toBe(true);
  });

  it("sólo lo firme viene tildado; lo ambiguo entra sin tildar", () => {
    const vista = armarVista(entrada());
    const leiza = vista.cola.find((c) => c.contacto === "Leiza Juan Alberto")!;
    expect(leiza.firme).toBe(true);
    expect(leiza.confianza).toBe("ALTA");
  });

  it("un conflicto de titular NO viene tildado, por más que el matcheo lo dé en ALTA", () => {
    // Los códigos del contacto caen en dos titulares distintos: es un hallazgo
    // de auditoría, no una propuesta lista para aceptar. Pre-tildado, el botón
    // que acepta el bloque seguro de un saque escribiría un vínculo firme sobre
    // el único caso que el sistema mismo marcó como ambiguo.
    const vista = armarVista(entrada({ filas: [fila("Mezcla 0176 0078", "Agosto", 3)] }));

    const mezcla = vista.cola.find((c) => c.contacto === "Mezcla 0176 0078")!;
    expect(mezcla.confianza).toBe("ALTA");
    expect(mezcla.conflictoTitular).toBe(true);
    expect(mezcla.firme).toBe(false);
  });
});

describe("armarVista — evidencia del conteo", () => {
  it("cada contacto trae SUS líneas del export, marcando cuáles suman en el mes", () => {
    const vista = armarVista(
      entrada({
        filas: [
          fila("Leiza Juan Alberto", "Agosto", 3),
          fila("Leiza Juan Alberto", "Agosto", 4),
          fila("Leiza Juan Alberto", "Julio", 10, 7), // deuda vieja: no suma en agosto
          fila("Leiza Juan Alberto", "Carga de chip", 5), // venta suelta: no suma
        ],
      }),
    );

    const leiza = vista.cola.find((c) => c.contacto === "Leiza Juan Alberto")!;
    expect(leiza.filas).toHaveLength(4);
    expect(leiza.filas.filter((f) => f.cuentaEnPeriodo)).toHaveLength(2);
    expect(leiza.cuentasEnTreinta).toBe(2);
  });

  it("las líneas se agrupan con el mismo criterio con el que se guardaron", () => {
    // En el export real conviven "Cudini Marcelo" y "Cudini Marcelo " (con
    // espacio final): son la misma persona y el detalle tiene que juntarlas.
    const vista = armarVista(
      entrada({
        filas: [fila("Cudini Marcelo", "Agosto", 3), fila("Cudini Marcelo ", "Agosto", 4)],
      }),
    );

    const casos = [...vista.cola, ...vista.sinCandidato];
    const cudini = casos.find((c) => c.contacto.startsWith("Cudini"))!;
    expect(casos).toHaveLength(1);
    expect(cudini.filas).toHaveLength(2);
  });
});

describe("armarVista — decisiones guardadas", () => {
  const decisiones: DecisionPrevia[] = [
    { contacto_externo: "El Molino S.A.", estado: "VINCULADO", titular: MOLINO, notas: "confirmado por teléfono" },
  ];
  const vinculos: VinculoGuardado[] = [
    {
      id: "v-1",
      contacto_externo: "El Molino S.A.",
      estado: "VINCULADO",
      perfil_id: "p-molino",
      perfil_nombre: "El Molino",
      notas: "confirmado por teléfono",
      decidido_por: "Ramiro",
      decidido_en: "07/08/2026 15:57",
    },
  ];

  it("lo resuelto sale de la cola y va a su lista, con quién lo decidió y cuándo", () => {
    const vista = armarVista(entrada({ decisiones, vinculos }));

    expect(vista.cola.map((c) => c.contacto)).not.toContain("El Molino S.A.");
    const molino = vista.resueltos.find((c) => c.contacto === "El Molino S.A.")!;
    expect(molino.decision).toEqual({
      vinculoId: "v-1",
      estado: "VINCULADO",
      titular: "El Molino",
      notas: "confirmado por teléfono",
      por: "Ramiro",
      cuando: "07/08/2026 15:57",
    });
  });

  it("un vínculo en PENDIENTE es una propuesta, no una decisión: sigue en la cola y sin autor", () => {
    const vista = armarVista(
      entrada({
        vinculos: [
          {
            id: "v-2",
            contacto_externo: "El Molino S.A.",
            estado: "PENDIENTE",
            perfil_id: "p-molino",
            perfil_nombre: "El Molino",
            notas: null,
            decidido_por: null,
            decidido_en: null,
          },
        ],
      }),
    );

    const molino = vista.cola.find((c) => c.contacto === "El Molino S.A.")!;
    expect(molino.decision).toBeNull();
  });

  it("un VINCULADO cuyo titular ya no está en el padrón NO se muestra como resuelto", () => {
    // Es el caso caro: si se mostrara resuelto, el contacto saldría de la cola
    // justo cuando hay que rehacer la decisión, y nadie lo volvería a mirar.
    const vista = armarVista(
      entrada({
        // El titular no llega en `decisiones` porque el repositorio ya lo
        // apartó como huérfano: no hay a quién apuntar.
        decisiones: [],
        vinculos: [
          {
            id: "v-3",
            contacto_externo: "El Molino S.A.",
            estado: "VINCULADO",
            perfil_id: "p-borrado",
            perfil_nombre: null,
            notas: null,
            decidido_por: "Ramiro",
            decidido_en: "07/08/2026 15:57",
          },
        ],
      }),
    );

    expect(vista.resueltos).toEqual([]);
    expect(vista.cola.map((c) => c.contacto)).toContain("El Molino S.A.");
    // Y vuelve SIN tildar: guardar encima no se puede (la acción respeta toda
    // decisión firme), así que pre-tildarlo haría chocar el lote por defecto
    // contra esa guarda todos los meses. Se resuelve con Deshacer.
    expect(vista.cola.find((c) => c.contacto === "El Molino S.A.")!.firme).toBe(false);
  });

  it("la nota de un vínculo que volvió a la cola sigue a la vista", () => {
    // Deshacer conserva la nota a propósito. Si la cola no la mostrara, la
    // decisión siguiente la pisaría con null: el formulario manda el estado
    // completo de la fila, no una edición parcial.
    const vista = armarVista(
      entrada({
        vinculos: [
          {
            id: "v-4",
            contacto_externo: "El Molino S.A.",
            estado: "PENDIENTE",
            perfil_id: null,
            perfil_nombre: null,
            notas: "confirmado por teléfono el 3/8",
            decidido_por: null,
            decidido_en: null,
          },
        ],
      }),
    );

    const molino = vista.cola.find((c) => c.contacto === "El Molino S.A.")!;
    expect(molino.decision).toBeNull();
    expect(molino.notaGuardada).toBe("confirmado por teléfono el 3/8");
  });
});

describe("armarVista — decisiones sobre contactos que no vienen en la planilla", () => {
  const fuera: VinculoGuardado = {
    id: "v-fuera",
    contacto_externo: "Panadería Zaragoza",
    estado: "VINCULADO",
    perfil_id: "p-zaragoza",
    perfil_nombre: "Zaragoza Hnos",
    notas: null,
    decidido_por: "Ramiro",
    decidido_en: "07/08/2026 15:57",
  };

  it("se listan aparte, con su id, para poder deshacerlas", () => {
    // El export es de DEUDA: el que pagó no figura. Sin esta lista, una decisión
    // equivocada es invisible e intocable todos los meses en que el cliente esté
    // al día, y vuelve a mandar cuando reaparece.
    const vista = armarVista(
      entrada({
        decisiones: [
          { contacto_externo: "Panadería Zaragoza", estado: "VINCULADO", titular: ZARAGOZA, notas: null },
        ],
        vinculos: [fuera],
      }),
    );

    expect(vista.fueraDelExport.map((d) => d.contacto)).toEqual(["Panadería Zaragoza"]);
    expect(vista.fueraDelExport[0].vinculoId).toBe("v-fuera");
    expect(vista.resueltos.map((c) => c.contacto)).not.toContain("Panadería Zaragoza");
  });

  it("un contacto que SÍ viene en la planilla no se duplica en la lista", () => {
    const vista = armarVista(
      entrada({
        filas: [fila("El Molino S.A.", "Agosto", 3)],
        decisiones: [
          { contacto_externo: "El Molino S.A.", estado: "VINCULADO", titular: MOLINO, notas: null },
        ],
        vinculos: [
          {
            ...fuera,
            id: "v-molino",
            contacto_externo: "El Molino S.A.",
            perfil_id: "p-molino",
            perfil_nombre: "El Molino",
          },
        ],
      }),
    );

    expect(vista.fueraDelExport).toEqual([]);
    expect(vista.resueltos.map((c) => c.contacto)).toEqual(["El Molino S.A."]);
  });

  it("los huérfanos no entran: ya tienen su propia tarjeta con su Deshacer", () => {
    const vista = armarVista(
      entrada({ vinculos: [{ ...fuera, id: "v-huerfano", perfil_id: "p-borrado", perfil_nombre: null }] }),
    );

    expect(vista.fueraDelExport).toEqual([]);
  });
});

describe("armarVista — cifras", () => {
  it("las cuentas del portal cuentan el padrón real: las de prueba no son una brecha", () => {
    // PRUEBA tiene ref "SG-0001", que no existe en SoftGuard. Sumarla haría que
    // el tablero reclamara una cuenta que Treinta nunca va a facturar.
    const vista = armarVista(entrada());

    expect(vista.resumen.cuentasPortal).toBe(LEIZA.cuentas + MOLINO.cuentas + ZARAGOZA.cuentas);
    expect(vista.resumen.titularesPortal).toBe(3);
  });

  it("la diferencia es portal menos Treinta, con su signo", () => {
    const vista = armarVista(entrada());
    expect(vista.resumen.diferencia).toBe(vista.resumen.cuentasPortal - vista.resumen.cuentasTreinta);
  });

  it("los «falta darlo de alta» tienen su propio contador, dentro y fuera de la planilla", () => {
    // Archivados entre los resueltos —que dicen "no vuelven a preguntar"— los
    // clientes que Treinta factura y el portal no conoce se pierden de vista.
    const vista = armarVista(
      entrada({
        decisiones: [
          { contacto_externo: "Panaderia Bonaparte", estado: "SIN_CLIENTE", titular: null, notas: null },
          { contacto_externo: "Kiosco del Puerto", estado: "SIN_CLIENTE", titular: null, notas: null },
        ],
        vinculos: [
          {
            id: "v-bonaparte",
            contacto_externo: "Panaderia Bonaparte",
            estado: "SIN_CLIENTE",
            perfil_id: null,
            perfil_nombre: null,
            notas: null,
            decidido_por: "Ramiro",
            decidido_en: "07/08/2026 15:57",
          },
          {
            id: "v-kiosco",
            contacto_externo: "Kiosco del Puerto",
            estado: "SIN_CLIENTE",
            perfil_id: null,
            perfil_nombre: null,
            notas: null,
            decidido_por: "Ramiro",
            decidido_en: "07/08/2026 15:57",
          },
        ],
      }),
    );

    expect(vista.resumen.altasPendientes).toBe(2);
  });

  it("los contadores cuadran con el largo de cada lista", () => {
    const vista = armarVista(entrada());
    expect(vista.resumen.aResolver).toBe(vista.cola.length);
    expect(vista.resumen.resueltos).toBe(vista.resueltos.length);
    expect(vista.resumen.sinCandidato).toBe(vista.sinCandidato.length);
    expect(vista.resumen.contactosTreinta).toBe(
      vista.cola.length + vista.resueltos.length + vista.sinCandidato.length,
    );
  });
});

describe("armarVista — clientes que no aparecen en la planilla", () => {
  it("primero los que NADIE reclama: de los otros lo más probable es que Treinta ya los facture", () => {
    const vista = armarVista(
      entrada({
        filas: [
          fila("Leiza Juan Alberto", "Agosto", 3),
          // Se parece a "Zaragoza Hnos" pero no se confirma solo: lo reclama.
          fila("Panadería Zaragoza", "Agosto", 4),
        ],
      }),
    );

    const nombres = vista.titularesSinContacto.map((t) => t.nombre);
    expect(nombres).toContain("El Molino");
    expect(nombres).toContain("Zaragoza Hnos");
    expect(nombres.indexOf("El Molino")).toBeLessThan(nombres.indexOf("Zaragoza Hnos"));

    const zaragoza = vista.titularesSinContacto.find((t) => t.nombre === "Zaragoza Hnos")!;
    expect(zaragoza.reclamantes).toContain("Panadería Zaragoza");
  });

  it("los perfiles fuera del padrón real no figuran como clientes sin facturar", () => {
    const vista = armarVista(entrada());
    expect(vista.titularesSinContacto.map((t) => t.nombre)).not.toContain("Cuenta de prueba");
  });
});

describe("armarVista — diferencias de cantidad", () => {
  it("marca al titular al que Treinta le factura más cuentas que las que tiene el portal", () => {
    // "El Molino S.A." matchea a "El Molino" por nombre y trae 2 cuentas contra
    // la única que el portal tiene.
    const vista = armarVista(
      entrada({
        filas: [
          fila("El Molino S.A.", "Agosto", 3),
          fila("El Molino S.A.", "Agosto", 4),
        ],
      }),
    );

    const molino = vista.diferencias.find((d) => d.titular === "El Molino")!;
    expect(molino.cuentasEnTreinta).toBe(2);
    expect(molino.cuentasEnPortal).toBe(1);
    expect(molino.diferencia).toBe(1);
    expect(molino.contactos).toEqual(["El Molino S.A."]);
  });

  it("marca también al titular que tiene MÁS cuentas en el portal", () => {
    const vista = armarVista(entrada({ filas: [fila("Zaragoza Hnos", "Agosto", 3)] }));

    const zaragoza = vista.diferencias.find((d) => d.titular === "Zaragoza Hnos")!;
    expect(zaragoza.diferencia).toBe(-1);
  });

  it("un titular que cuadra NO aparece en la lista", () => {
    const vista = armarVista(entrada({ filas: [fila("Leiza Juan Alberto", "Agosto", 3)] }));

    expect(vista.diferencias.map((d) => d.titular)).not.toContain("Juan Alberto Leiza");
  });

  it("dos fichas de Treinta del mismo cliente se suman en vez de inventar dos diferencias", () => {
    // Caso real: un cliente facturado en Treinta bajo dos nombres. Sueltas, cada
    // ficha se compara contra el TOTAL de cuentas del titular y las dos
    // reclaman cuentas fantasma; agregadas, la diferencia real es cero y no hay
    // nada que preguntar. Una ficha queda firme por el código de abonado y la
    // otra por una decisión humana, que es como pasa en la base.
    const vista = armarVista(
      entrada({
        filas: [fila("Zaragoza 0044", "Agosto", 3), fila("Zaragoza Panadería", "Agosto", 4)],
        titulares: [ZARAGOZA],
        decisiones: [
          {
            contacto_externo: "Zaragoza Panadería",
            estado: "VINCULADO",
            titular: ZARAGOZA,
            notas: null,
          },
        ],
      }),
    );

    expect(vista.diferencias).toEqual([]);
  });

  it("trae las cuentas del portal para poder explicar las que sobran", () => {
    const vista = armarVista(
      entrada({
        filas: [fila("Zaragoza Hnos", "Agosto", 3)],
        cuentasPorTitular: {
          "p-zaragoza": [
            { ref: "ESI-0044", estado: "ACTIVA", descripcion: "Rawson 255" },
            { ref: "ESI-0045", estado: "SUSPENDIDA_PAGO", descripcion: "Sarmiento 100" },
          ],
        },
      }),
    );

    const zaragoza = vista.diferencias.find((d) => d.titular === "Zaragoza Hnos")!;
    expect(zaragoza.cuentasPortal.map((c) => c.ref)).toEqual(["ESI-0044", "ESI-0045"]);
  });

  it("sin las cuentas del portal la sección sigue funcionando, con la lista vacía", () => {
    const vista = armarVista(entrada({ filas: [fila("Zaragoza Hnos", "Agosto", 3)] }));

    expect(vista.diferencias[0].cuentasPortal).toEqual([]);
  });

  it("el contador del tablero cuadra con la lista", () => {
    const vista = armarVista(entrada());

    expect(vista.resumen.titularesConDiferencia).toBe(vista.diferencias.length);
  });
});
