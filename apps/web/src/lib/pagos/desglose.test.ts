import { describe, it, expect } from "vitest";
import { desgloseCoincide } from "./desglose";

describe("desgloseCoincide", () => {
  it("la suma exacta de los subtotales cuadra", () => {
    expect(desgloseCoincide([20000, 25000, 4500], 49500)).toBe(true);
  });

  it("un importe editado a mano deja de cuadrar", () => {
    // El cron creó el pago de 15000 con su ítem; el admin lo bajó a 12000.
    expect(desgloseCoincide([15000], 12000)).toBe(false);
  });

  it("tolera medio centavo (los dos lados son montos de 2 decimales)", () => {
    expect(desgloseCoincide([0.1, 0.2], 0.3)).toBe(true);
    expect(desgloseCoincide([10000.005], 10000)).toBe(true);
    expect(desgloseCoincide([10000.02], 10000)).toBe(false);
  });

  it("sin subtotales sólo cuadra con importe 0", () => {
    expect(desgloseCoincide([], 0)).toBe(true);
    expect(desgloseCoincide([], 15000)).toBe(false);
  });
});
