import { describe, it, expect } from "vitest";
import {
  precioVigente,
  escalonVigente,
  tarifaEstandarDeFuentes,
  contratacionAplica,
  conceptosDeCuenta,
  importeMensual,
  validarContratacion,
  DESCRIPCION_ABONO_LEGACY,
  type ContratacionVigente,
  type ServicioCatalogo,
} from "./tarifario";

// ── Fixtures del catálogo real (los mismos códigos del seed) ────────────────

function servicio(parcial: Partial<ServicioCatalogo> & { codigo: string }): ServicioCatalogo {
  return {
    nombre: parcial.codigo,
    tipo: "ADDON",
    ambito: "CUENTA",
    facturable: true,
    activo: true,
    grupo_exclusivo: null,
    requiere_codigo: null,
    permite_cantidad: false,
    precios: [],
    ...parcial,
  };
}

const ABONO_BASE = servicio({
  codigo: "ABONO_BASE",
  nombre: "Abono base",
  tipo: "ABONO_BASE",
  ambito: "CUENTA",
  precios: [{ monto: 20000, vigente_desde: new Date("2026-08-01") }],
});

const SP_BASE = servicio({
  codigo: "SP_BASE",
  nombre: "SmartPanics base",
  tipo: "APP_MODULO",
  ambito: "TITULAR",
  grupo_exclusivo: "SMARTPANICS",
  precios: [{ monto: 10000, vigente_desde: new Date("2026-08-01") }],
});

const SP_FULL = servicio({
  codigo: "SP_FULL",
  nombre: "SmartPanics full",
  tipo: "APP_MODULO",
  ambito: "TITULAR",
  grupo_exclusivo: "SMARTPANICS",
  precios: [{ monto: 25000, vigente_desde: new Date("2026-08-01") }],
});

const SP_EXP_15 = servicio({
  codigo: "SP_EXP_15",
  nombre: "Expansión a 15 dispositivos",
  tipo: "ADDON",
  ambito: "TITULAR",
  requiere_codigo: "SP_FULL",
  precios: [{ monto: 4500, vigente_desde: new Date("2026-08-01") }],
});

/** Módulo configurable sin precio de lista: se cotiza caso por caso. */
const SP_ACCESOS = servicio({
  codigo: "SP_ACCESOS",
  nombre: "Control de accesos",
  tipo: "APP_MODULO",
  ambito: "TITULAR",
  precios: [],
});

const CATALOGO = new Map<string, ServicioCatalogo>(
  [ABONO_BASE, SP_BASE, SP_FULL, SP_EXP_15, SP_ACCESOS].map((s) => [s.codigo, s]),
);

function contratacion(parcial: Partial<ContratacionVigente> & { servicio_codigo: string }): ContratacionVigente {
  return {
    cantidad: 1,
    precio_pactado: null,
    estado: "ACTIVA",
    vigente_desde: new Date("2026-08-01"),
    vigente_hasta: null,
    ...parcial,
  };
}

const AL = new Date("2026-09-01");

// ── precioVigente ───────────────────────────────────────────────────────────

describe("precioVigente", () => {
  const escalones = [
    { monto: 15000, vigente_desde: new Date("2026-01-01") },
    { monto: 18000, vigente_desde: new Date("2026-05-01") },
    { monto: 20000, vigente_desde: new Date("2026-08-01") },
  ];

  it("antes del primer escalón: no hay precio todavía", () => {
    expect(precioVigente(escalones, new Date("2025-12-31"))).toBeNull();
  });

  it("entre dos escalones: toma el anterior, no el futuro", () => {
    expect(precioVigente(escalones, new Date("2026-06-15"))).toBe(18000);
  });

  it("después del último: toma el último", () => {
    expect(precioVigente(escalones, new Date("2027-03-01"))).toBe(20000);
  });

  it("justo el día en que arranca un escalón: ya rige ese escalón", () => {
    expect(precioVigente(escalones, new Date("2026-05-01"))).toBe(18000);
  });

  it("sin escalones (servicio a cotizar): null", () => {
    expect(precioVigente([], AL)).toBeNull();
  });

  it("no depende del orden en que vengan los escalones", () => {
    const desordenado = [escalones[2], escalones[0], escalones[1]];
    expect(precioVigente(desordenado, new Date("2026-06-15"))).toBe(18000);
  });
});

// ── contratacionAplica ──────────────────────────────────────────────────────

describe("contratacionAplica", () => {
  it("ACTIVA sin fecha de fin y ya arrancada: aplica", () => {
    expect(contratacionAplica(contratacion({ servicio_codigo: "SP_BASE" }), AL)).toBe(true);
  });

  it("contratación futura: todavía no aplica", () => {
    const futura = contratacion({ servicio_codigo: "SP_BASE", vigente_desde: new Date("2026-10-01") });
    expect(contratacionAplica(futura, AL)).toBe(false);
  });

  it("contratación ya terminada: no aplica (vigente_hasta es exclusiva)", () => {
    const terminada = contratacion({ servicio_codigo: "SP_BASE", vigente_hasta: new Date("2026-09-01") });
    expect(contratacionAplica(terminada, AL)).toBe(false);
  });

  it("con fin posterior a la fecha: sigue aplicando", () => {
    const vigente = contratacion({ servicio_codigo: "SP_BASE", vigente_hasta: new Date("2026-09-02") });
    expect(contratacionAplica(vigente, AL)).toBe(true);
  });

  it("SOLICITADA todavía no cobra; CANCELADA nunca más", () => {
    expect(contratacionAplica(contratacion({ servicio_codigo: "SP_BASE", estado: "SOLICITADA" }), AL)).toBe(false);
    expect(contratacionAplica(contratacion({ servicio_codigo: "SP_BASE", estado: "CANCELADA" }), AL)).toBe(false);
  });
});

// ── conceptosDeCuenta — precedencia legacy (el test central del PR) ──────────

describe("conceptosDeCuenta — retrocompatibilidad", () => {
  it("SIN contrataciones el importe es IDÉNTICO a costo_mensual ?? tarifa estándar", () => {
    // Cuenta con costo propio.
    const propio = conceptosDeCuenta({
      costoMensual: 17500,
      contrataciones: [],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(propio)).toBe(17500);
    expect(propio).toEqual([
      {
        servicio_codigo: null,
        descripcion: DESCRIPCION_ABONO_LEGACY,
        cantidad: 1,
        precio_unit: 17500,
        subtotal: 17500,
      },
    ]);

    // Cuenta sin costo propio → tarifa estándar.
    const estandar = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(estandar)).toBe(15000);
    expect(estandar[0].descripcion).toBe(DESCRIPCION_ABONO_LEGACY);
    expect(estandar[0].servicio_codigo).toBeNull();
  });

  it("con catálogo vacío (SQL todavía sin aplicar) también cae al camino legacy", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [contratacion({ servicio_codigo: "SP_FULL" })],
      catalogo: new Map(),
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(15000);
    expect(conceptos).toHaveLength(1);
  });

  it("con contrataciones que no aplican todavía (futuras) sigue el importe de siempre", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: 20000,
      contrataciones: [
        contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-12-01") }),
        contratacion({ servicio_codigo: "SP_BASE", vigente_hasta: new Date("2026-07-01") }),
        contratacion({ servicio_codigo: "SP_BASE", estado: "SOLICITADA" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(20000);
    expect(conceptos[0].servicio_codigo).toBeNull();
  });

  it("con SOLO un servicio a cotizar NO se pierde el abono: sigue el camino legacy", () => {
    // Si el 'a cotizar' disparara el camino nuevo, la cuenta pasaría a pagar $0.
    const conceptos = conceptosDeCuenta({
      costoMensual: 20000,
      contrataciones: [contratacion({ servicio_codigo: "SP_ACCESOS" })],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(20000);
    expect(conceptos[0].descripcion).toBe(DESCRIPCION_ABONO_LEGACY);
  });

  it("el addon contratado SUMA sobre el abono legacy, no lo reemplaza", () => {
    // Cuenta NO migrada (su abono vive en costo_mensual) que contrata un addon
    // con precio: si el addon reemplazara el abono, el cliente que COMPRA algo
    // pasaría a pagar MENOS que antes (10000 en vez de 25000).
    const conceptos = conceptosDeCuenta({
      costoMensual: 15000,
      contrataciones: [contratacion({ servicio_codigo: "SP_BASE" })],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(conceptos.map((c) => c.servicio_codigo)).toEqual([null, "SP_BASE"]);
    expect(conceptos[0].descripcion).toBe(DESCRIPCION_ABONO_LEGACY);
    expect(importeMensual(conceptos)).toBe(25000);
  });

  it("sin costo propio, el addon suma sobre la tarifa estándar", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [contratacion({ servicio_codigo: "SP_FULL" })],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(40000);
  });

  it("con ABONO_BASE contratado (cuenta migrada) el concepto legacy desaparece", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: 15000,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_BASE" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(conceptos.map((c) => c.servicio_codigo)).toEqual(["ABONO_BASE", "SP_BASE"]);
    expect(importeMensual(conceptos)).toBe(30000);
  });

  it("con SOLO servicios no facturables (incluidos) también sigue el camino legacy", () => {
    const catalogoConRegalo = new Map(CATALOGO);
    catalogoConRegalo.set("SP_BASE", { ...SP_BASE, facturable: false });

    const conceptos = conceptosDeCuenta({
      costoMensual: 20000,
      contrataciones: [contratacion({ servicio_codigo: "SP_BASE" })],
      catalogo: catalogoConRegalo,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(20000);
    expect(conceptos[0].descripcion).toBe(DESCRIPCION_ABONO_LEGACY);
  });
});

// ── conceptosDeCuenta — cálculo compuesto ───────────────────────────────────

describe("conceptosDeCuenta — precio compuesto", () => {
  it("abono base + SmartPanics full = 45000", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_FULL" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(45000);
    expect(conceptos.map((c) => c.servicio_codigo)).toEqual(["ABONO_BASE", "SP_FULL"]);
  });

  it("abono + SmartPanics full + expansión a 15 dispositivos = 49500", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_FULL" }),
        contratacion({ servicio_codigo: "SP_EXP_15" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(49500);
  });

  it("el precio del catálogo se resuelve a la fecha del período, no al último escalón", () => {
    const catalogoConSubas = new Map(CATALOGO);
    catalogoConSubas.set("ABONO_BASE", {
      ...ABONO_BASE,
      precios: [
        { monto: 15000, vigente_desde: new Date("2026-01-01") },
        { monto: 20000, vigente_desde: new Date("2026-08-01") },
      ],
    });

    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [contratacion({ servicio_codigo: "ABONO_BASE", vigente_desde: new Date("2026-01-01") })],
      catalogo: catalogoConSubas,
      tarifaEstandar: 0,
      al: new Date("2026-03-01"),
    });
    expect(importeMensual(conceptos)).toBe(15000);
  });

  it("cantidad múltiple: subtotal = precio × cantidad", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_ACCESOS", cantidad: 3, precio_pactado: 4500 }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    const accesos = conceptos.find((c) => c.servicio_codigo === "SP_ACCESOS");
    expect(accesos).toMatchObject({ cantidad: 3, precio_unit: 4500, subtotal: 13500 });
    expect(importeMensual(conceptos)).toBe(33500);
  });

  it("precio_pactado pisa al catálogo (incluso en 0)", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE", precio_pactado: 12345.67 }),
        contratacion({ servicio_codigo: "SP_FULL", precio_pactado: 0 }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(conceptos[0].precio_unit).toBe(12345.67);
    expect(conceptos[1].precio_unit).toBe(0);
    expect(importeMensual(conceptos)).toBe(12345.67);
  });

  it("precio_pactado le pone número a un servicio a cotizar", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [contratacion({ servicio_codigo: "SP_ACCESOS", precio_pactado: 37000 })],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    const accesos = conceptos.find((c) => c.servicio_codigo === "SP_ACCESOS");
    expect(accesos?.descripcion).toBe("Control de accesos");
    expect(accesos?.subtotal).toBe(37000);
    // La cuenta no está migrada: el módulo cotizado suma sobre el abono.
    expect(importeMensual(conceptos)).toBe(52000);
  });

  it("el servicio no facturable se lista en 0 y se marca como incluido", () => {
    const catalogoConRegalo = new Map(CATALOGO);
    catalogoConRegalo.set("SP_BASE", { ...SP_BASE, facturable: false });

    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_BASE" }),
      ],
      catalogo: catalogoConRegalo,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(20000);
    const incluido = conceptos.find((c) => c.servicio_codigo === "SP_BASE");
    expect(incluido).toMatchObject({ precio_unit: 0, subtotal: 0 });
    expect(incluido?.descripcion).toContain("(incluido)");
  });

  it("el servicio a cotizar que convive con conceptos cobrables se lista en 0 y se marca", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_ACCESOS" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(20000);
    const aCotizar = conceptos.find((c) => c.servicio_codigo === "SP_ACCESOS");
    expect(aCotizar).toMatchObject({ precio_unit: 0, subtotal: 0 });
    expect(aCotizar?.descripcion).toContain("(a cotizar)");
  });

  it("una contratación de un servicio fuera del catálogo activo se ignora sin romper el resto", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SERVICIO_DISCONTINUADO" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(conceptos.map((c) => c.servicio_codigo)).toEqual(["ABONO_BASE"]);
    expect(importeMensual(conceptos)).toBe(20000);
  });

  it("el servicio discontinuado (activo = false) se le sigue cobrando al que ya lo tenía", () => {
    // `activo` es disponibilidad comercial, NO baja de los contratos vigentes:
    // apagar el flag no puede dejar de facturarle a quien ya lo contrató.
    const catalogoDiscontinuado = new Map(CATALOGO);
    catalogoDiscontinuado.set("SP_BASE", { ...SP_BASE, activo: false });

    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_BASE" }),
      ],
      catalogo: catalogoDiscontinuado,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(importeMensual(conceptos)).toBe(30000);
  });

  it("la expansión huérfana (su prerequisito ya no está vigente) deja de cobrarse", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_FULL", vigente_hasta: new Date("2026-08-15") }),
        contratacion({ servicio_codigo: "SP_EXP_15" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    expect(conceptos.map((c) => c.servicio_codigo)).toEqual(["ABONO_BASE"]);
    expect(importeMensual(conceptos)).toBe(20000);
  });

  it("la expansión con su prerequisito vigente se sigue cobrando", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "SP_FULL" }),
        contratacion({ servicio_codigo: "SP_EXP_15" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    // 15000 (abono legacy: la cuenta no migró) + 25000 + 4500.
    expect(importeMensual(conceptos)).toBe(44500);
  });

  it("cada línea cumple precio_unit × cantidad === subtotal (requisito de la factura)", () => {
    const conceptos = conceptosDeCuenta({
      costoMensual: null,
      contrataciones: [
        contratacion({ servicio_codigo: "ABONO_BASE" }),
        contratacion({ servicio_codigo: "SP_FULL" }),
        contratacion({ servicio_codigo: "SP_EXP_15", cantidad: 2 }),
        contratacion({ servicio_codigo: "SP_ACCESOS" }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: 15000,
      al: AL,
    });
    for (const concepto of conceptos) {
      expect(concepto.subtotal).toBeCloseTo(concepto.precio_unit * concepto.cantidad, 2);
    }
  });
});

// ── Decimales ───────────────────────────────────────────────────────────────

describe("importeMensual — decimales exactos", () => {
  it("no arrastra error de punto flotante al multiplicar por cantidad", () => {
    const catalogoConCentavos = new Map(CATALOGO);
    catalogoConCentavos.set("SP_EXP_15", {
      ...SP_EXP_15,
      requiere_codigo: null,
      precios: [{ monto: 10000.1, vigente_desde: new Date("2026-08-01") }],
    });

    const conceptos = conceptosDeCuenta({
      // costo 0: la cuenta no está migrada, así que el abono legacy se lista
      // igual (ver "el addon SUMA"); acá sólo interesan los centavos del addon.
      costoMensual: 0,
      contrataciones: [contratacion({ servicio_codigo: "SP_EXP_15", cantidad: 3 })],
      catalogo: catalogoConCentavos,
      tarifaEstandar: 15000,
      al: AL,
    });
    const expansion = conceptos.find((c) => c.servicio_codigo === "SP_EXP_15");
    expect(expansion?.subtotal).toBe(30000.3);
    expect(importeMensual(conceptos)).toBe(30000.3);
  });

  it("suma de centavos sin residuo binario", () => {
    const conceptos = [
      { servicio_codigo: "A", descripcion: "A", cantidad: 1, precio_unit: 0.1, subtotal: 0.1 },
      { servicio_codigo: "B", descripcion: "B", cantidad: 1, precio_unit: 0.2, subtotal: 0.2 },
    ];
    expect(importeMensual(conceptos)).toBe(0.3);
  });

  it("sin conceptos el importe es 0", () => {
    expect(importeMensual([])).toBe(0);
  });
});

// ── validarContratacion ─────────────────────────────────────────────────────

describe("validarContratacion", () => {
  it("acepta el alta cuando no hay nada vigente que la bloquee", () => {
    expect(validarContratacion(contratacion({ servicio_codigo: "SP_BASE" }), [], CATALOGO)).toEqual({ ok: true });
  });

  it("rechaza un servicio que no está en el catálogo activo", () => {
    const r = validarContratacion(contratacion({ servicio_codigo: "INEXISTENTE" }), [], CATALOGO);
    expect(r.ok).toBe(false);
  });

  it("rechaza duplicar un servicio ya vigente (misma regla del índice único parcial)", () => {
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-09-01") }),
      [contratacion({ servicio_codigo: "SP_FULL" })],
      CATALOGO,
    );
    expect(r).toEqual({ ok: false, error: "SmartPanics full ya está contratado y vigente." });
  });

  it("exclusividad: SP_FULL no puede convivir con SP_BASE (mismo grupo SMARTPANICS)", () => {
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-09-01") }),
      [contratacion({ servicio_codigo: "SP_BASE" })],
      CATALOGO,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("SmartPanics base");
  });

  it("exclusividad: la del titular vale aunque la vigente esté en OTRA cuenta portadora", () => {
    // La lista que recibe la función ya viene con las contrataciones de todas
    // las cuentas del titular (SmartPanics es una sola app por cliente).
    const vigentesDelTitular = [contratacion({ servicio_codigo: "SP_BASE" })];
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-09-01") }),
      vigentesDelTitular,
      CATALOGO,
    );
    expect(r.ok).toBe(false);
  });

  it("exclusividad: no bloquea si la del mismo grupo ya fue dada de baja", () => {
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-09-01") }),
      [
        contratacion({ servicio_codigo: "SP_BASE", vigente_hasta: new Date("2026-09-01") }),
        contratacion({ servicio_codigo: "SP_BASE", estado: "CANCELADA" }),
      ],
      CATALOGO,
    );
    expect(r).toEqual({ ok: true });
  });

  it("prerequisito: SP_EXP_15 sin SP_FULL vigente se rechaza", () => {
    const r = validarContratacion(contratacion({ servicio_codigo: "SP_EXP_15" }), [], CATALOGO);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("SmartPanics full");
  });

  it("prerequisito: SP_EXP_15 con SP_BASE (no full) también se rechaza", () => {
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_EXP_15", vigente_desde: new Date("2026-09-01") }),
      [contratacion({ servicio_codigo: "SP_BASE" })],
      CATALOGO,
    );
    expect(r.ok).toBe(false);
  });

  it("prerequisito: SP_EXP_15 con SP_FULL vigente se acepta", () => {
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_EXP_15", vigente_desde: new Date("2026-09-01") }),
      [contratacion({ servicio_codigo: "SP_FULL" })],
      CATALOGO,
    );
    expect(r).toEqual({ ok: true });
  });

  it("prerequisito: SP_FULL en OTRA instalación del titular no habilita la expansión", () => {
    // Los dos son de ámbito TITULAR, así que `vigentes` trae las contrataciones
    // de todas las cuentas del cliente y el prerequisito "está". Pero el cobro
    // se resuelve cuenta por cuenta: registrada en "local", la expansión no
    // vería a SP_FULL en `conceptosDeCuenta` y no se cobraría nunca.
    const r = validarContratacion(
      contratacion({
        servicio_codigo: "SP_EXP_15",
        cuenta_id: "local",
        vigente_desde: new Date("2026-09-01"),
      }),
      [contratacion({ servicio_codigo: "SP_FULL", cuenta_id: "casa" })],
      CATALOGO,
    );
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain("misma instalación");
  });

  it("prerequisito: SP_FULL en la MISMA instalación habilita la expansión", () => {
    const r = validarContratacion(
      contratacion({
        servicio_codigo: "SP_EXP_15",
        cuenta_id: "casa",
        vigente_desde: new Date("2026-09-01"),
      }),
      [contratacion({ servicio_codigo: "SP_FULL", cuenta_id: "casa" })],
      CATALOGO,
    );
    expect(r).toEqual({ ok: true });
  });

  it("prerequisito: un SP_FULL que arranca DESPUÉS de la nueva no habilita la expansión", () => {
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_EXP_15", vigente_desde: new Date("2026-09-01") }),
      [contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-10-01") })],
      CATALOGO,
    );
    expect(r.ok).toBe(false);
  });

  it("rechaza cantidad menor a 1", () => {
    const r = validarContratacion(contratacion({ servicio_codigo: "SP_BASE", cantidad: 0 }), [], CATALOGO);
    expect(r.ok).toBe(false);
  });

  it("rechaza cantidad > 1 en un servicio que no se vende por unidad", () => {
    // SmartPanics full es una app por titular: un typo en el alta no puede
    // multiplicar la factura por 5.
    const r = validarContratacion(contratacion({ servicio_codigo: "SP_FULL", cantidad: 5 }), [], CATALOGO);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("de a uno");
  });

  it("acepta cantidad > 1 en un servicio que sí se vende por unidad", () => {
    const catalogoPorUnidad = new Map(CATALOGO);
    catalogoPorUnidad.set("SP_ACCESOS", { ...SP_ACCESOS, permite_cantidad: true });

    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_ACCESOS", cantidad: 5 }),
      [],
      catalogoPorUnidad,
    );
    expect(r).toEqual({ ok: true });
  });

  it("rechaza un servicio dado de baja comercialmente (activo = false)", () => {
    const catalogoDiscontinuado = new Map(CATALOGO);
    catalogoDiscontinuado.set("SP_BASE", { ...SP_BASE, activo: false });

    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_BASE" }),
      [],
      catalogoDiscontinuado,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("no se comercializa");
  });

  it("rechaza el alta cuando ya hay una solicitud pendiente del mismo servicio", () => {
    // La fila SOLICITADA no cobra pero ocupa el índice único parcial: sin este
    // chequeo la app diría OK y el INSERT reventaría con un 500.
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-09-01") }),
      [contratacion({ servicio_codigo: "SP_FULL", estado: "SOLICITADA" })],
      CATALOGO,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("solicitud pendiente");
  });

  it("una solicitud ya cerrada (con vigente_hasta) no bloquea el alta", () => {
    const r = validarContratacion(
      contratacion({ servicio_codigo: "SP_FULL", vigente_desde: new Date("2026-09-01") }),
      [contratacion({ servicio_codigo: "SP_FULL", estado: "SOLICITADA", vigente_hasta: new Date("2026-08-20") })],
      CATALOGO,
    );
    expect(r).toEqual({ ok: true });
  });
});

// ── tarifaEstandarDeFuentes ─────────────────────────────────────────────────

describe("tarifaEstandarDeFuentes", () => {
  const catalogo = { monto: 20000, vigente_desde: new Date("2026-09-01") };
  const panel = { monto: 18000, vigente_desde: new Date("2026-08-20") };

  it("sin ninguna fuente devuelve el fallback", () => {
    expect(tarifaEstandarDeFuentes(null, null, 15000)).toBe(15000);
  });

  it("con una sola fuente devuelve esa", () => {
    expect(tarifaEstandarDeFuentes(catalogo, null, 15000)).toBe(20000);
    expect(tarifaEstandarDeFuentes(null, panel, 15000)).toBe(18000);
  });

  it("gana el escalón que empezó a regir más tarde", () => {
    expect(tarifaEstandarDeFuentes(catalogo, panel, 15000)).toBe(20000);
  });

  it("una edición POSTERIOR del panel vuelve a mandar sobre el catálogo", () => {
    // Es el caso que rompía: el seed migra el historial de tarifas al catálogo,
    // y sin esta regla el admin editaba la tarifa y el cobro no se enteraba.
    const edicion = { monto: 19000, vigente_desde: new Date("2026-10-05") };
    expect(tarifaEstandarDeFuentes(catalogo, edicion, 15000)).toBe(19000);
  });

  it("con la misma fecha en las dos fuentes desempata el catálogo", () => {
    const mismoDia = { monto: 17000, vigente_desde: new Date("2026-09-01") };
    expect(tarifaEstandarDeFuentes(catalogo, mismoDia, 15000)).toBe(20000);
  });
});

// ── escalonVigente ──────────────────────────────────────────────────────────

describe("escalonVigente", () => {
  it("devuelve el escalón completo, no sólo el monto (hace falta su fecha)", () => {
    const escalones = [
      { monto: 15000, vigente_desde: new Date("2026-01-01") },
      { monto: 20000, vigente_desde: new Date("2026-08-01") },
    ];
    expect(escalonVigente(escalones, new Date("2026-09-01"))).toEqual(escalones[1]);
    expect(escalonVigente(escalones, new Date("2025-01-01"))).toBeNull();
  });
});
