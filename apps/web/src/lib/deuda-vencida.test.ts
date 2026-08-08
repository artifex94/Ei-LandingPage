import { describe, it, expect } from "vitest";
import {
  esDeudaCobrable,
  esDeudaVencida,
  filtroPagoCobrable,
  filtroPagoVencido,
  periodoDe,
  periodoYaCerro,
  soloDeudaCobrable,
  soloDeudaVencida,
  type PagoConMonto,
  type PagoConPeriodo,
  type Periodo,
} from "./deuda-vencida";

const JUNIO: Periodo = { mes: 6, anio: 2026 };

describe("periodoDe", () => {
  it("toma mes 1-indexado y año de la fecha", () => {
    expect(periodoDe(new Date(2026, 0, 15))).toEqual({ mes: 1, anio: 2026 });
    expect(periodoDe(new Date(2026, 11, 31))).toEqual({ mes: 12, anio: 2026 });
  });
});

describe("periodoYaCerro", () => {
  it("el mes en curso NO cerró", () => {
    expect(periodoYaCerro({ mes: 6, anio: 2026 }, JUNIO)).toBe(false);
  });

  it("un mes anterior del mismo año ya cerró", () => {
    expect(periodoYaCerro({ mes: 5, anio: 2026 }, JUNIO)).toBe(true);
  });

  it("diciembre del año anterior ya cerró aunque su mes sea mayor", () => {
    expect(periodoYaCerro({ mes: 12, anio: 2025 }, JUNIO)).toBe(true);
  });

  it("un mes futuro no cerró", () => {
    expect(periodoYaCerro({ mes: 7, anio: 2026 }, JUNIO)).toBe(false);
  });
});

describe("esDeudaVencida", () => {
  it("la cuota PENDIENTE del mes en curso NO es deuda vencida — es el bug del cierre mensual", () => {
    expect(esDeudaVencida({ mes: 6, anio: 2026, estado: "PENDIENTE" }, JUNIO)).toBe(false);
  });

  it("una cuota PENDIENTE de un mes anterior SÍ es deuda vencida", () => {
    expect(esDeudaVencida({ mes: 5, anio: 2026, estado: "PENDIENTE" }, JUNIO)).toBe(true);
    expect(esDeudaVencida({ mes: 12, anio: 2025, estado: "PENDIENTE" }, JUNIO)).toBe(true);
  });

  it("VENCIDO siempre es deuda vencida, incluso en el período en curso", () => {
    expect(esDeudaVencida({ mes: 6, anio: 2026, estado: "VENCIDO" }, JUNIO)).toBe(true);
    expect(esDeudaVencida({ mes: 5, anio: 2026, estado: "VENCIDO" }, JUNIO)).toBe(true);
  });

  it("PROCESANDO y PAGADO nunca son deuda vencida — un pago en verificación no es mora", () => {
    expect(esDeudaVencida({ mes: 3, anio: 2026, estado: "PROCESANDO" }, JUNIO)).toBe(false);
    expect(esDeudaVencida({ mes: 3, anio: 2026, estado: "PAGADO" }, JUNIO)).toBe(false);
  });
});

describe("soloDeudaVencida", () => {
  it("descarta la cuota del mes en curso y ordena del más antiguo al más reciente", () => {
    const pagos: PagoConPeriodo[] = [
      { mes: 6, anio: 2026, estado: "PENDIENTE" },
      { mes: 4, anio: 2026, estado: "VENCIDO" },
      { mes: 12, anio: 2025, estado: "PENDIENTE" },
    ];
    expect(soloDeudaVencida(pagos, JUNIO)).toEqual([
      { mes: 12, anio: 2025, estado: "PENDIENTE" },
      { mes: 4, anio: 2026, estado: "VENCIDO" },
    ]);
  });

  it("sin deuda vencida devuelve lista vacía", () => {
    expect(soloDeudaVencida([{ mes: 6, anio: 2026, estado: "PENDIENTE" }], JUNIO)).toEqual([]);
  });
});

describe("esDeudaCobrable / soloDeudaCobrable (la mitad del MONTO del criterio)", () => {
  it("una cuota vencida de $0 no es deuda cobrable — la cuenta bonificada no adeuda nada", () => {
    expect(esDeudaCobrable({ mes: 4, anio: 2026, estado: "VENCIDO", importe: 0 }, JUNIO)).toBe(false);
    expect(esDeudaVencida({ mes: 4, anio: 2026, estado: "VENCIDO" }, JUNIO)).toBe(true);
  });

  it("una cuota vencida con monto sí es deuda cobrable", () => {
    expect(esDeudaCobrable({ mes: 4, anio: 2026, estado: "VENCIDO", importe: 15000 }, JUNIO)).toBe(true);
  });

  it("el monto no salva a la cuota del mes en curso: siguen valiendo las DOS mitades", () => {
    expect(esDeudaCobrable({ mes: 6, anio: 2026, estado: "PENDIENTE", importe: 15000 }, JUNIO)).toBe(false);
  });

  it("caso mixto: descarta los $0 y conserva la deuda real, ordenada", () => {
    const pagos: PagoConMonto[] = [
      { mes: 5, anio: 2026, estado: "VENCIDO", importe: 15000 },
      { mes: 1, anio: 2026, estado: "VENCIDO", importe: 0 },
      { mes: 6, anio: 2026, estado: "PENDIENTE", importe: 15000 },
    ];
    expect(soloDeudaCobrable(pagos, JUNIO)).toEqual([
      { mes: 5, anio: 2026, estado: "VENCIDO", importe: 15000 },
    ]);
  });
});

describe("filtroPagoVencido / filtroPagoCobrable", () => {
  /**
   * Intérprete MÍNIMO del `where` de Prisma que devuelven los filtros — entiende
   * solo los operadores que usan (`OR`, igualdad de `estado`, `lt` de
   * `anio`/`mes`, `gt` de `importe`). Existe para probar lo único que importa de
   * las dos formas del criterio: que digan LO MISMO. Si alguien toca el filtro
   * de Prisma sin tocar el predicado (o al revés), estos casos fallan.
   */
  function cumpleFiltro(pago: PagoConMonto, filtro: Record<string, unknown>): boolean {
    // Las claves de un mismo objeto son un AND; `OR` es la única que ramifica.
    return Object.entries(filtro).every(([campo, cond]) => {
      if (campo === "OR") {
        return (cond as Record<string, unknown>[]).some((rama) => cumpleFiltro(pago, rama));
      }
      const valor = pago[campo as keyof PagoConMonto];
      if (cond !== null && typeof cond === "object") {
        const op = cond as { lt?: number; gt?: number };
        if (typeof valor !== "number") return false;
        if (op.lt !== undefined) return valor < op.lt;
        if (op.gt !== undefined) return valor > op.gt;
        return false;
      }
      return valor === cond;
    });
  }

  const casos: PagoConMonto[] = [
    { mes: 6, anio: 2026, estado: "PENDIENTE", importe: 15000 },
    { mes: 5, anio: 2026, estado: "PENDIENTE", importe: 15000 },
    { mes: 12, anio: 2025, estado: "PENDIENTE", importe: 15000 },
    { mes: 7, anio: 2026, estado: "PENDIENTE", importe: 15000 },
    { mes: 6, anio: 2026, estado: "VENCIDO", importe: 15000 },
    { mes: 1, anio: 2024, estado: "VENCIDO", importe: 15000 },
    { mes: 5, anio: 2026, estado: "PROCESANDO", importe: 15000 },
    { mes: 5, anio: 2026, estado: "PAGADO", importe: 15000 },
    { mes: 1, anio: 2026, estado: "VENCIDO", importe: 0 },
    { mes: 4, anio: 2026, estado: "PENDIENTE", importe: 0 },
  ];

  it.each(casos)("filtroPagoVencido dice lo mismo que esDeudaVencida para %j", (pago) => {
    const filtro = filtroPagoVencido(JUNIO) as unknown as Record<string, unknown>;
    expect(cumpleFiltro(pago, filtro)).toBe(esDeudaVencida(pago, JUNIO));
  });

  it.each(casos)("filtroPagoCobrable dice lo mismo que esDeudaCobrable para %j", (pago) => {
    const filtro = filtroPagoCobrable(JUNIO) as unknown as Record<string, unknown>;
    expect(cumpleFiltro(pago, filtro)).toBe(esDeudaCobrable(pago, JUNIO));
  });

  it("nunca deja pasar la cuota PENDIENTE del período de referencia", () => {
    const filtro = filtroPagoVencido(JUNIO) as unknown as Record<string, unknown>;
    expect(cumpleFiltro({ mes: 6, anio: 2026, estado: "PENDIENTE", importe: 15000 }, filtro)).toBe(false);
  });

  it("filtroPagoCobrable nunca deja pasar una cuota vencida de $0", () => {
    const filtro = filtroPagoCobrable(JUNIO) as unknown as Record<string, unknown>;
    expect(cumpleFiltro({ mes: 1, anio: 2026, estado: "VENCIDO", importe: 0 }, filtro)).toBe(false);
  });
});
