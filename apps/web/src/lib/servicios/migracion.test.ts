import { describe, it, expect } from "vitest";
import { planificarMigracion, TARIFA_VIEJA_PESOS, type CuentaMigrable } from "./migracion";

function cuenta(parcial: Partial<CuentaMigrable> & { id: string }): CuentaMigrable {
  return {
    descripcion: parcial.id,
    titular: "Titular",
    costoMensual: TARIFA_VIEJA_PESOS,
    yaTieneAbono: false,
    ...parcial,
  };
}

const PARAMETROS = { tarifaEstandarActual: 15000, precioAbonoBase: 20000 };

describe("planificarMigracion", () => {
  it("la cuenta con la tarifa vieja pasa al precio de lista del catálogo", () => {
    const plan = planificarMigracion({
      cuentas: [cuenta({ id: "c1", costoMensual: 15000 })],
      ...PARAMETROS,
    });

    const fila = plan.filas[0];
    expect(fila.precioPactado).toBeNull();
    expect(fila.preservaAcuerdo).toBe(false);
    expect(fila.importeAntes).toBe(15000);
    expect(fila.importeDespues).toBe(20000);
    expect(plan.suben).toBe(1);
  });

  it("la cuenta sin costo propio también sigue el precio de lista", () => {
    const plan = planificarMigracion({
      cuentas: [cuenta({ id: "c1", costoMensual: null })],
      ...PARAMETROS,
    });

    expect(plan.filas[0].precioPactado).toBeNull();
    expect(plan.filas[0].importeAntes).toBe(15000);
    expect(plan.filas[0].importeDespues).toBe(20000);
  });

  it("cualquier otro importe es un acuerdo particular y se preserva", () => {
    const plan = planificarMigracion({
      cuentas: [
        cuenta({ id: "caro", costoMensual: 22000 }),
        cuenta({ id: "barato", costoMensual: 5800 }),
      ],
      ...PARAMETROS,
    });

    expect(plan.filas.map((f) => f.precioPactado)).toEqual([22000, 5800]);
    expect(plan.filas.every((f) => f.preservaAcuerdo)).toBe(true);
    // Preservar el acuerdo significa exactamente esto: no cambia el importe.
    expect(plan.filas.every((f) => f.importeAntes === f.importeDespues)).toBe(true);
    expect(plan.conAcuerdoPreservado).toBe(2);
    expect(plan.sinCambio).toBe(2);
    expect(plan.suben).toBe(0);
  });

  it("una cuenta con acuerdo por debajo del catálogo no sube ni baja", () => {
    const plan = planificarMigracion({
      cuentas: [cuenta({ id: "c1", costoMensual: 7400 })],
      ...PARAMETROS,
    });

    expect(plan.suben).toBe(0);
    expect(plan.bajan).toBe(0);
    expect(plan.sinCambio).toBe(1);
  });

  it("saltea las cuentas ya migradas y las deja fuera de los totales", () => {
    const plan = planificarMigracion({
      cuentas: [
        cuenta({ id: "nueva", costoMensual: 15000 }),
        cuenta({ id: "vieja", costoMensual: 15000, yaTieneAbono: true }),
      ],
      ...PARAMETROS,
    });

    expect(plan.filas).toHaveLength(2);
    expect(plan.aMigrar.map((f) => f.cuentaId)).toEqual(["nueva"]);
    expect(plan.omitidas.map((f) => f.cuentaId)).toEqual(["vieja"]);
    expect(plan.totalAntes).toBe(15000);
    expect(plan.totalDespues).toBe(20000);
    expect(plan.suben).toBe(1);
  });

  it("los totales reflejan el impacto real sobre el mensual", () => {
    const plan = planificarMigracion({
      cuentas: [
        cuenta({ id: "a", costoMensual: 15000 }),
        cuenta({ id: "b", costoMensual: null }),
        cuenta({ id: "c", costoMensual: 22000 }),
        cuenta({ id: "d", costoMensual: 5800 }),
      ],
      ...PARAMETROS,
    });

    expect(plan.totalAntes).toBe(15000 + 15000 + 22000 + 5800);
    expect(plan.totalDespues).toBe(20000 + 20000 + 22000 + 5800);
    expect(plan.suben).toBe(2);
    expect(plan.sinCambio).toBe(2);
    expect(plan.conAcuerdoPreservado).toBe(2);
  });

  it("acepta otra tarifa vieja si el corte comercial cambia", () => {
    const plan = planificarMigracion({
      cuentas: [cuenta({ id: "c1", costoMensual: 9500 })],
      tarifaEstandarActual: 9500,
      precioAbonoBase: 20000,
      tarifaVieja: 9500,
    });

    expect(plan.filas[0].precioPactado).toBeNull();
    expect(plan.filas[0].importeDespues).toBe(20000);
  });

  it("sin cuentas devuelve un plan vacío y en cero", () => {
    const plan = planificarMigracion({ cuentas: [], ...PARAMETROS });

    expect(plan.filas).toHaveLength(0);
    expect(plan.totalAntes).toBe(0);
    expect(plan.totalDespues).toBe(0);
    expect(plan.suben).toBe(0);
  });

  it("conserva el orden recibido para que el informe sea estable", () => {
    const plan = planificarMigracion({
      cuentas: [cuenta({ id: "z" }), cuenta({ id: "a" }), cuenta({ id: "m" })],
      ...PARAMETROS,
    });

    expect(plan.filas.map((f) => f.cuentaId)).toEqual(["z", "a", "m"]);
  });
});
