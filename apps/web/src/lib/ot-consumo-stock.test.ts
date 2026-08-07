import { describe, expect, it } from "vitest";
import { unidadesADescontar } from "./ot-consumo-stock";

/**
 * `conciliarStockDeOT` es I/O sobre una transacción de Prisma y se prueba de
 * punta a punta; lo que sí es pura —y lo que decide cuánto sale del estante— es
 * la conversión de la cantidad del material a unidades enteras de producto.
 */
describe("unidadesADescontar", () => {
  it("una cantidad entera pasa tal cual", () => {
    expect(unidadesADescontar(3)).toBe(3);
    expect(unidadesADescontar(1)).toBe(1);
  });

  it("redondea HACIA ARRIBA: si salieron 2,5 de una caja, en el estante faltan 3", () => {
    // Redondear para abajo escondería el faltante dentro del propio inventario.
    expect(unidadesADescontar(2.5)).toBe(3);
    expect(unidadesADescontar(0.1)).toBe(1);
  });

  it("cero y negativos no descuentan nada", () => {
    expect(unidadesADescontar(0)).toBe(0);
    expect(unidadesADescontar(-4)).toBe(0);
  });

  it("un valor no numérico no descuenta nada en vez de romper el cierre", () => {
    expect(unidadesADescontar(Number.NaN)).toBe(0);
    expect(unidadesADescontar(Number.POSITIVE_INFINITY)).toBe(0);
  });
});
