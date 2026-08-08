import { describe, it, expect } from "vitest";
import type { MetodoPago } from "@/generated/prisma/client";
import { decidirReversionProcesando, diasEnProcesando } from "./reversion-procesando";

// Hoy fijo: 7 de agosto de 2026.
const HOY = new Date(2026, 7, 7);
const DIAS_LIMITE = 5;

function pago(
  mes: number,
  anio: number,
  procesandoDesde: Date | null,
  metodo: MetodoPago | null = "TRANSFERENCIA_BANCARIA",
) {
  return { mes, anio, procesando_desde: procesandoDesde, metodo };
}

describe("decidirReversionProcesando", () => {
  it("procesando_desde null (dato pre-migración) → MANTENER", () => {
    expect(decidirReversionProcesando(pago(8, 2026, null), HOY, DIAS_LIMITE)).toBe("MANTENER");
  });

  it("dentro del límite → MANTENER", () => {
    const hace3Dias = new Date(2026, 7, 4);
    expect(decidirReversionProcesando(pago(8, 2026, hace3Dias), HOY, DIAS_LIMITE)).toBe("MANTENER");
  });

  it("justo en el límite (exactamente diasLimite días) → ya venció, se revierte", () => {
    const hace5Dias = new Date(2026, 7, 2);
    expect(decidirReversionProcesando(pago(8, 2026, hace5Dias), HOY, DIAS_LIMITE)).toBe("PENDIENTE");
  });

  it("vencido con período del mes actual → PENDIENTE", () => {
    const hace10Dias = new Date(2026, 6, 28);
    expect(decidirReversionProcesando(pago(8, 2026, hace10Dias), HOY, DIAS_LIMITE)).toBe("PENDIENTE");
  });

  it("vencido con período de un mes anterior del mismo año → VENCIDO", () => {
    const hace10Dias = new Date(2026, 6, 28);
    expect(decidirReversionProcesando(pago(7, 2026, hace10Dias), HOY, DIAS_LIMITE)).toBe("VENCIDO");
  });

  it("vencido con período de un año anterior (aunque el mes sea mayor) → VENCIDO", () => {
    const hace10Dias = new Date(2026, 6, 28);
    expect(decidirReversionProcesando(pago(12, 2025, hace10Dias), HOY, DIAS_LIMITE)).toBe("VENCIDO");
  });

  it("vencido con período futuro (pago adelantado) → PENDIENTE, nunca VENCIDO", () => {
    const hace10Dias = new Date(2026, 6, 28);
    expect(decidirReversionProcesando(pago(9, 2026, hace10Dias), HOY, DIAS_LIMITE)).toBe("PENDIENTE");
  });

  it("respeta un diasLimite custom (parámetro de negocio editado)", () => {
    const hace6Dias = new Date(2026, 7, 1);
    expect(decidirReversionProcesando(pago(8, 2026, hace6Dias), HOY, 10)).toBe("MANTENER");
    expect(decidirReversionProcesando(pago(8, 2026, hace6Dias), HOY, 5)).toBe("PENDIENTE");
  });

  it("discrepancia de monto de MP (metodo MERCADOPAGO) → MANTENER aunque venza el plazo", () => {
    // H7: la plata ya fue capturada por la pasarela — revertirlo reabriría la
    // deuda de un pago cobrado. Queda en la bandeja hasta resolución humana.
    const hace10Dias = new Date(2026, 6, 28);
    expect(decidirReversionProcesando(pago(8, 2026, hace10Dias, "MERCADOPAGO"), HOY, DIAS_LIMITE)).toBe("MANTENER");
    expect(decidirReversionProcesando(pago(7, 2026, hace10Dias, "MERCADOPAGO"), HOY, DIAS_LIMITE)).toBe("MANTENER");
  });

  it("intención de Talo vencida (metodo TALO_CVU, sin plata movida) → se revierte", () => {
    const hace10Dias = new Date(2026, 6, 28);
    expect(decidirReversionProcesando(pago(8, 2026, hace10Dias, "TALO_CVU"), HOY, DIAS_LIMITE)).toBe("PENDIENTE");
  });

  it("metodo null (dato viejo) vencido → se revierte según su período", () => {
    const hace10Dias = new Date(2026, 6, 28);
    expect(decidirReversionProcesando(pago(7, 2026, hace10Dias, null), HOY, DIAS_LIMITE)).toBe("VENCIDO");
  });
});

describe("diasEnProcesando", () => {
  it("cuenta días completos transcurridos", () => {
    expect(diasEnProcesando(new Date(2026, 7, 4), HOY)).toBe(3);
    expect(diasEnProcesando(new Date(2026, 7, 7), HOY)).toBe(0);
  });

  it("medio día todavía no cuenta como un día", () => {
    expect(diasEnProcesando(new Date(2026, 7, 6, 20, 0), new Date(2026, 7, 7, 8, 0))).toBe(0);
  });

  it("nunca devuelve negativo aunque 'desde' sea futuro (reloj corrido)", () => {
    expect(diasEnProcesando(new Date(2026, 7, 10), HOY)).toBe(0);
  });
});
