import { describe, expect, it } from "vitest";
import {
  agruparPorContacto,
  clasificarProducto,
  filasDeAbono,
  filasNoAbono,
  parsearConsolidado,
  parsearFechaTreinta,
  parsearNumeroTreinta,
  type PeriodoAuditoria,
} from "./parseo-treinta";

const AGOSTO_2026: PeriodoAuditoria = { mes: 8, anio: 2026 };

/**
 * Réplica reducida del export real: 10 filas de metadatos antes del
 * encabezado, la columna A vacía y los encabezados con dos puntos al final.
 */
function planillaDeEjemplo(): unknown[][] {
  return [
    [],
    [null, "Escobar Instalaciones"],
    [null, ""],
    [null, "Teléfono:", "03436576668"],
    [],
    [],
    [null, ""],
    [null, "Fecha:", "Consolidado de deudas"],
    [null, "Generado:", "07-agosto-2026"],
    [],
    [null, "Fecha:", "Vendedor:", "Descripción:", "Contacto:", "Producto:", "Cant.:", "Precio unitario:", "Total:"],
    [null, "03 ago 2026", "Carina Carneiro", "1 Agosto", "Cudini Marcelo", "Agosto", 1, 20000, 20000],
    [null, "03 ago 2026", "Carina Carneiro", "1 Carga de chip", "Cudini Marcelo ", "Carga de chip", 1, 20000, 20000],
    [null, "03 ago 2026", "Carina Carneiro", "1 Agosto", "Diaz Cesar 0145-0168-0169", "Agosto", 7, 20000, 140000],
    [null, "03 ago 2026", "Carina Carneiro", "1 Agroinsumos Victoria", "Ezequiel", "Agroinsumos Victoria", 1, 20000, 20000],
    [null, "11 sept 2025", "Carina Carneiro", "1 Septiembre", "Meraki III", "Septiembre", 1, 10000, 10000],
    [],
    [null, "", "", "", "", "", "", "", ""],
  ];
}

describe("parsearConsolidado", () => {
  it("detecta el encabezado por contenido y no por número de fila", () => {
    const filas = parsearConsolidado(planillaDeEjemplo());
    expect(filas).toHaveLength(5);
    expect(filas[0].contacto).toBe("Cudini Marcelo");
    expect(filas[0].producto).toBe("Agosto");
    expect(filas[0].cantidad).toBe(1);
    expect(filas[0].total).toBe(20000);
  });

  it("sigue funcionando si Treinta agrega una línea de metadatos", () => {
    const conLineaExtra = planillaDeEjemplo();
    conLineaExtra.splice(3, 0, [null, "Sucursal:", "Victoria"]);

    const filas = parsearConsolidado(conLineaExtra);
    expect(filas).toHaveLength(5);
    expect(filas.map((f) => f.contacto)).toContain("Diaz Cesar 0145-0168-0169");
  });

  it("guarda el número de fila de la planilla para poder rastrear el origen", () => {
    const filas = parsearConsolidado(planillaDeEjemplo());
    // La primera fila de datos está en el índice 11 → fila 12 de Excel.
    expect(filas[0].fila).toBe(12);
  });

  it("ignora filas vacías o incompletas", () => {
    const filas = parsearConsolidado(planillaDeEjemplo());
    expect(filas.every((f) => f.contacto !== "")).toBe(true);
  });

  it("tolera filas ralas: `sheet_to_json` deja huecos donde la columna A está vacía", () => {
    // Reproduce lo que devuelve xlsx de verdad: arrays con huecos, no con null.
    // Con `.map` los huecos sobreviven y `findIndex` los visita como undefined.
    const encabezado: unknown[] = [];
    encabezado[1] = "Fecha:";
    encabezado[4] = "Contacto:";
    encabezado[5] = "Producto:";
    encabezado[6] = "Cant.:";
    encabezado[8] = "Total:";

    const datos: unknown[] = [];
    datos[1] = "03 ago 2026";
    datos[4] = "Cudini Marcelo";
    datos[5] = "Agosto";
    datos[6] = 1;
    datos[8] = 20000;

    const filas = parsearConsolidado([encabezado, datos]);
    expect(filas).toHaveLength(1);
    expect(filas[0].contacto).toBe("Cudini Marcelo");
    expect(filas[0].vendedor).toBe("");
  });

  it("tira si no encuentra el encabezado en vez de devolver un informe vacío", () => {
    expect(() => parsearConsolidado([[null, "Escobar Instalaciones"], [null, "Total", 123]])).toThrow(/encabezado/i);
  });

  it("tira si la hoja no tiene las columnas del consolidado (ej. la hoja Deudas)", () => {
    const hojaDeudas: unknown[][] = [
      [null, "Fecha", "Tipo", "Vendedor", "Descripción", "Contacto", "Valor"],
      [null, "01 feb 2025", "Venta", "Carina Carneiro", "2 Alimentos", "Agroquímicos Ruta 12", 14000],
    ];
    expect(() => parsearConsolidado(hojaDeudas)).toThrow(/encabezado/i);
  });
});

describe("parsearFechaTreinta", () => {
  it("parsea el formato español abreviado", () => {
    expect(parsearFechaTreinta("01 feb 2025")?.toISOString().slice(0, 10)).toBe("2025-02-01");
    expect(parsearFechaTreinta("03 ago 2026")?.toISOString().slice(0, 10)).toBe("2026-08-03");
  });

  it("acepta 'sept' de cuatro letras", () => {
    expect(parsearFechaTreinta("11 sept 2025")?.toISOString().slice(0, 10)).toBe("2025-09-11");
  });

  it("acepta el mes completo", () => {
    expect(parsearFechaTreinta("07 agosto 2026")?.toISOString().slice(0, 10)).toBe("2026-08-07");
  });

  it("devuelve null si no es una fecha", () => {
    expect(parsearFechaTreinta("")).toBeNull();
    expect(parsearFechaTreinta("Consolidado de deudas")).toBeNull();
    expect(parsearFechaTreinta("01 xyz 2025")).toBeNull();
  });
});

describe("parsearNumeroTreinta", () => {
  it("pasa los números tal cual", () => {
    expect(parsearNumeroTreinta(20000)).toBe(20000);
  });

  it("parsea el formato argentino con miles y decimales", () => {
    expect(parsearNumeroTreinta("$ 20.000,50")).toBe(20000.5);
    expect(parsearNumeroTreinta("140000")).toBe(140000);
  });

  it("devuelve null si no es numérico", () => {
    expect(parsearNumeroTreinta("")).toBeNull();
    expect(parsearNumeroTreinta("Agosto")).toBeNull();
    expect(parsearNumeroTreinta(null)).toBeNull();
  });
});

describe("clasificarProducto", () => {
  it("toma como abono el producto que se llama igual que el mes del período", () => {
    expect(clasificarProducto("Agosto", AGOSTO_2026)).toBe(true);
    expect(clasificarProducto("agosto ", AGOSTO_2026)).toBe(true);
  });

  it("NO toma como abono las ventas sueltas", () => {
    // Sin este filtro, estas cuatro filas de agosto-2026 inflan +1 cuenta a
    // tres clientes reales y agregan un contacto que no tiene abono.
    expect(clasificarProducto("Carga de chip", AGOSTO_2026)).toBe(false);
    expect(clasificarProducto("Agroinsumos Victoria", AGOSTO_2026)).toBe(false);
    expect(clasificarProducto("Alimentos y Aceite ruta 12", AGOSTO_2026)).toBe(false);
  });

  it("NO toma como abono el mes de otro período", () => {
    expect(clasificarProducto("Julio", AGOSTO_2026)).toBe(false);
  });
});

describe("agruparPorContacto", () => {
  it("filtra por período y por producto de abono", () => {
    const filas = parsearConsolidado(planillaDeEjemplo());
    const contactos = agruparPorContacto(filas, AGOSTO_2026);

    // De las 5 filas: septiembre-2025 queda fuera por período; "Carga de chip"
    // y "Agroinsumos Victoria" quedan fuera por producto.
    expect(contactos).toHaveLength(2);
    expect(contactos.map((c) => c.contacto)).toEqual(["Cudini Marcelo", "Diaz Cesar 0145-0168-0169"]);
    expect(contactos.find((c) => c.contacto === "Ezequiel")).toBeUndefined();
  });

  it("suma la cantidad desglosada y el importe", () => {
    const filas = parsearConsolidado(planillaDeEjemplo());
    const contactos = agruparPorContacto(filas, AGOSTO_2026);

    const cesar = contactos.find((c) => c.contacto.startsWith("Diaz Cesar"));
    expect(cesar?.cuentas).toBe(7);
    expect(cesar?.importe).toBe(140000);
  });

  it("agrupa el contacto con espacio final junto al mismo contacto sin espacio", () => {
    // "Cudini Marcelo " existe tal cual en el export real.
    const filas = parsearConsolidado(planillaDeEjemplo());
    expect(filas.filter((f) => f.contacto === "Cudini Marcelo")).toHaveLength(2);

    const contactos = agruparPorContacto(filas, AGOSTO_2026);
    expect(contactos.filter((c) => c.contacto.startsWith("Cudini"))).toHaveLength(1);
  });

  it("deja las filas rastreables por número de fila", () => {
    const filas = parsearConsolidado(planillaDeEjemplo());
    const contactos = agruparPorContacto(filas, AGOSTO_2026);
    expect(contactos[0].filas).toEqual([12]);
  });
});

describe("filasDeAbono / filasNoAbono", () => {
  it("parten las filas del período en abono y ventas sueltas", () => {
    const filas = parsearConsolidado(planillaDeEjemplo());

    expect(filasDeAbono(filas, AGOSTO_2026).map((f) => f.contacto)).toEqual([
      "Cudini Marcelo",
      "Diaz Cesar 0145-0168-0169",
    ]);
    expect(filasNoAbono(filas, AGOSTO_2026).map((f) => f.producto)).toEqual(["Carga de chip", "Agroinsumos Victoria"]);
  });
});
