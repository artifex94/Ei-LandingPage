import { describe, expect, it } from "vitest";
import {
  agruparPorContacto,
  clasificarProducto,
  clavePeriodo,
  etiquetaPeriodo,
  filasDeAbono,
  filasNoAbono,
  parsearClavePeriodo,
  parsearConsolidado,
  parsearFechaTreinta,
  parsearNumeroTreinta,
  periodoMasReciente,
  productosDelPeriodo,
  type FilaTreinta,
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
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    expect(filas).toHaveLength(5);
    expect(filas[0].contacto).toBe("Cudini Marcelo");
    expect(filas[0].producto).toBe("Agosto");
    expect(filas[0].cantidad).toBe(1);
    expect(filas[0].total).toBe(20000);
  });

  it("sigue funcionando si Treinta agrega una línea de metadatos", () => {
    const conLineaExtra = planillaDeEjemplo();
    conLineaExtra.splice(3, 0, [null, "Sucursal:", "Victoria"]);

    const { filas } = parsearConsolidado(conLineaExtra);
    expect(filas).toHaveLength(5);
    expect(filas.map((f) => f.contacto)).toContain("Diaz Cesar 0145-0168-0169");
  });

  it("guarda el número de fila de la planilla para poder rastrear el origen", () => {
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    // La primera fila de datos está en el índice 11 → fila 12 de Excel.
    expect(filas[0].fila).toBe(12);
  });

  it("ignora filas vacías o incompletas", () => {
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    expect(filas.every((f) => f.contacto !== "")).toBe(true);
  });

  it("no cuenta como descartada la fila totalmente vacía", () => {
    // La planilla real declara 1156 filas y sólo ~157 tienen contenido: si las
    // vacías contaran, el número de descartes sería puro ruido.
    const { descartadas } = parsearConsolidado(planillaDeEjemplo());
    expect(descartadas).toEqual([]);
  });

  it("deja rastro de la fila con datos que no se pudo leer, con el motivo", () => {
    // Una fila que se descarta en silencio le saca una cuenta a su contacto y
    // manda a su titular a la lista de candidatos a baja.
    const planilla = planillaDeEjemplo();
    planilla.push([null, "11 xxx 2026", "Carina Carneiro", "1 Agosto", "Perez Juan", "Agosto", 1, 20000, 20000]);

    const { filas, descartadas } = parsearConsolidado(planilla);
    expect(filas.some((f) => f.contacto === "Perez Juan")).toBe(false);
    expect(descartadas).toHaveLength(1);
    expect(descartadas[0].contacto).toBe("Perez Juan");
    expect(descartadas[0].motivo).toMatch(/fecha ilegible/);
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

    const { filas } = parsearConsolidado([encabezado, datos]);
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

  it("acepta 'setiembre', la grafía habitual en Argentina", () => {
    expect(parsearFechaTreinta("11 set 2026")?.toISOString().slice(0, 10)).toBe("2026-09-11");
    expect(parsearFechaTreinta("11 setiembre 2026")?.toISOString().slice(0, 10)).toBe("2026-09-11");
  });

  it("completa el año de dos dígitos en vez de descartar la fila", () => {
    expect(parsearFechaTreinta("03 ago 26")?.toISOString().slice(0, 10)).toBe("2026-08-03");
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

  it("lee el punto como separador de miles cuando NO hay decimales", () => {
    // `Number("20.000")` da 20: un error de 1000× que ninguna validación
    // posterior atrapa, porque 20 es un número finito y positivo.
    expect(parsearNumeroTreinta("$ 20.000")).toBe(20000);
    expect(parsearNumeroTreinta("20.000")).toBe(20000);
    expect(parsearNumeroTreinta("1.500")).toBe(1500);
    expect(parsearNumeroTreinta("$ 2.940.000")).toBe(2940000);
  });

  it("lee el punto como decimal cuando no puede ser separador de miles", () => {
    expect(parsearNumeroTreinta("20.5")).toBe(20.5);
    expect(parsearNumeroTreinta("0.75")).toBe(0.75);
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

describe("productosDelPeriodo", () => {
  it("dice con qué nombres de producto vino un período sin abonos reconocibles", () => {
    // Los períodos viejos usan otros nombres ("Servicio y mantenimiento de
    // alarma - Junio"): sin este diagnóstico, pedir un período viejo devuelve
    // un informe vacío con formato de auditoría válida.
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    const septiembre = { mes: 9, anio: 2025 };

    expect(filasDeAbono(filas, septiembre)).toHaveLength(1);
    expect(productosDelPeriodo(filas, AGOSTO_2026)).toEqual(["Agosto", "Agroinsumos Victoria", "Carga de chip"]);
    expect(productosDelPeriodo(filas, { mes: 3, anio: 2020 })).toEqual([]);
  });
});

describe("agruparPorContacto", () => {
  it("filtra por período y por producto de abono", () => {
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    const contactos = agruparPorContacto(filas, AGOSTO_2026);

    // De las 5 filas: septiembre-2025 queda fuera por período; "Carga de chip"
    // y "Agroinsumos Victoria" quedan fuera por producto.
    expect(contactos).toHaveLength(2);
    expect(contactos.map((c) => c.contacto)).toEqual(["Cudini Marcelo", "Diaz Cesar 0145-0168-0169"]);
    expect(contactos.find((c) => c.contacto === "Ezequiel")).toBeUndefined();
  });

  it("suma la cantidad desglosada y el importe", () => {
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    const contactos = agruparPorContacto(filas, AGOSTO_2026);

    const cesar = contactos.find((c) => c.contacto.startsWith("Diaz Cesar"));
    expect(cesar?.cuentas).toBe(7);
    expect(cesar?.importe).toBe(140000);
  });

  it("agrupa el contacto con espacio final junto al mismo contacto sin espacio", () => {
    // "Cudini Marcelo " existe tal cual en el export real.
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    expect(filas.filter((f) => f.contacto === "Cudini Marcelo")).toHaveLength(2);

    const contactos = agruparPorContacto(filas, AGOSTO_2026);
    expect(contactos.filter((c) => c.contacto.startsWith("Cudini"))).toHaveLength(1);
  });

  it("deja las filas rastreables por número de fila", () => {
    const { filas } = parsearConsolidado(planillaDeEjemplo());
    const contactos = agruparPorContacto(filas, AGOSTO_2026);
    expect(contactos[0].filas).toEqual([12]);
  });
});

describe("filasDeAbono / filasNoAbono", () => {
  it("parten las filas del período en abono y ventas sueltas", () => {
    const { filas } = parsearConsolidado(planillaDeEjemplo());

    expect(filasDeAbono(filas, AGOSTO_2026).map((f) => f.contacto)).toEqual([
      "Cudini Marcelo",
      "Diaz Cesar 0145-0168-0169",
    ]);
    expect(filasNoAbono(filas, AGOSTO_2026).map((f) => f.producto)).toEqual(["Carga de chip", "Agroinsumos Victoria"]);
  });
});

describe("identidad del período", () => {
  it("la clave es la mitad de la identidad de la importación: siempre AAAA-MM", () => {
    expect(clavePeriodo({ mes: 8, anio: 2026 })).toBe("2026-08");
    expect(clavePeriodo({ mes: 12, anio: 2025 })).toBe("2025-12");
  });

  it("ida y vuelta: lo que se guarda se vuelve a leer igual", () => {
    // Si esto se rompiera, la pantalla leería un período distinto del que se
    // guardó y la próxima importación crearía una fila nueva en vez de
    // actualizar la que ya existe.
    const periodo: PeriodoAuditoria = { mes: 8, anio: 2026 };
    expect(parsearClavePeriodo(clavePeriodo(periodo))).toEqual(periodo);
  });

  it("acepta el mes sin cero adelante que se puede tipear a mano", () => {
    expect(parsearClavePeriodo("2026-8")).toEqual({ mes: 8, anio: 2026 });
  });

  it("rechaza lo que no es un período en vez de inventar uno", () => {
    expect(parsearClavePeriodo("2026-13")).toBeNull();
    expect(parsearClavePeriodo("2026-00")).toBeNull();
    expect(parsearClavePeriodo("agosto")).toBeNull();
    expect(parsearClavePeriodo("")).toBeNull();
  });

  it("la etiqueta se lee en castellano, no en clave", () => {
    expect(etiquetaPeriodo({ mes: 8, anio: 2026 })).toBe("agosto 2026");
  });
});

describe("periodoMasReciente", () => {
  function fila(anio: number, mes: number, dia: number): FilaTreinta {
    return {
      fila: 1,
      fecha: new Date(Date.UTC(anio, mes - 1, dia)),
      vendedor: "",
      descripcion: "",
      contacto: "X",
      producto: "Agosto",
      cantidad: 1,
      precio_unitario: 0,
      total: 0,
    };
  }

  it("elige el mes más nuevo del archivo, no el mes de hoy", () => {
    // File-driven a propósito: subir el mismo export dos meses después tiene
    // que auditar el mismo período y actualizar la misma importación.
    const filas = [fila(2026, 4, 2), fila(2026, 8, 7), fila(2026, 7, 11)];
    expect(periodoMasReciente(filas)).toEqual({ mes: 8, anio: 2026 });
  });

  it("cruza el año sin equivocarse de mes", () => {
    expect(periodoMasReciente([fila(2025, 12, 30), fila(2026, 1, 2)])).toEqual({ mes: 1, anio: 2026 });
  });

  it("sin filas devuelve null: no hay período que inventar", () => {
    expect(periodoMasReciente([])).toBeNull();
  });
});
