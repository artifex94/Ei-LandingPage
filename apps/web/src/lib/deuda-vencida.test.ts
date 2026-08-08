import { describe, it, expect } from "vitest";
import {
  esDeudaVencida,
  filtroPagoVencido,
  periodoDe,
  periodoYaCerro,
  soloDeudaVencida,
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

describe("filtroPagoVencido", () => {
  /**
   * Intérprete MÍNIMO del `where` de Prisma que devuelve `filtroPagoVencido`
   * — entiende solo los operadores que ese filtro usa (`OR`, igualdad de
   * `estado`, `lt` de `anio`/`mes`). Existe para probar lo único que importa de
   * las dos formas del criterio: que digan LO MISMO. Si alguien toca el filtro
   * de Prisma sin tocar el predicado (o al revés), estos casos fallan.
   */
  function cumpleFiltro(pago: PagoConPeriodo, filtro: Record<string, unknown>): boolean {
    // Las claves de un mismo objeto son un AND; `OR` es la única que ramifica.
    return Object.entries(filtro).every(([campo, cond]) => {
      if (campo === "OR") {
        return (cond as Record<string, unknown>[]).some((rama) => cumpleFiltro(pago, rama));
      }
      const valor = pago[campo as keyof PagoConPeriodo];
      if (cond !== null && typeof cond === "object") {
        return typeof valor === "number" && valor < (cond as { lt: number }).lt;
      }
      return valor === cond;
    });
  }

  const casos: PagoConPeriodo[] = [
    { mes: 6, anio: 2026, estado: "PENDIENTE" },
    { mes: 5, anio: 2026, estado: "PENDIENTE" },
    { mes: 12, anio: 2025, estado: "PENDIENTE" },
    { mes: 7, anio: 2026, estado: "PENDIENTE" },
    { mes: 6, anio: 2026, estado: "VENCIDO" },
    { mes: 1, anio: 2024, estado: "VENCIDO" },
    { mes: 5, anio: 2026, estado: "PROCESANDO" },
    { mes: 5, anio: 2026, estado: "PAGADO" },
  ];

  it.each(casos)("dice lo mismo que esDeudaVencida para %j", (pago) => {
    const filtro = filtroPagoVencido(JUNIO) as unknown as Record<string, unknown>;
    expect(cumpleFiltro(pago, filtro)).toBe(esDeudaVencida(pago, JUNIO));
  });

  it("nunca deja pasar la cuota PENDIENTE del período de referencia", () => {
    const filtro = filtroPagoVencido(JUNIO) as unknown as Record<string, unknown>;
    expect(cumpleFiltro({ mes: 6, anio: 2026, estado: "PENDIENTE" }, filtro)).toBe(false);
  });
});
