import { describe, it, expect } from "vitest";
import { motivoAbortoAusenciasDeResumen } from "./resumen-cron";

/** Forma real de `CronRun.resumen` para el cron "softguard-sync". */
function resumen(extraCuentas: Record<string, unknown> = {}): string {
  return JSON.stringify({
    cuentas: {
      actualizadas: 159, sinMatch: 2, errors: 0, solicitudesCreadas: 0,
      ausentesNuevas: 0, reaparecidas: 0, configured: true,
      ...extraCuentas,
    },
    eventos: { synced: 12, nuevos: 3, errors: 0, configured: true },
    ots: { revisadas: 4, completadas: 1, configured: true },
  });
}

describe("motivoAbortoAusenciasDeResumen", () => {
  it("devuelve el motivo aunque quede fuera del truncado del panel", () => {
    const motivo = "respuesta truncada: la central informó más cuentas de las que devolvió";
    const texto = resumen({ motivoAbortoAusencias: motivo });

    // El panel de crons corta a 60 caracteres: el motivo nunca entra.
    expect(texto.length).toBeGreaterThan(60);
    expect(texto.slice(0, 60)).not.toContain("truncada");

    expect(motivoAbortoAusenciasDeResumen(texto)).toBe(motivo);
  });

  it("devuelve null cuando la corrida evaluó ausencias con normalidad", () => {
    expect(motivoAbortoAusenciasDeResumen(resumen())).toBeNull();
  });

  it("tolera un resumen que no es JSON (corrida en ERROR)", () => {
    expect(motivoAbortoAusenciasDeResumen("Error: connect ETIMEDOUT 10.0.0.5:8080")).toBeNull();
  });

  it("tolera resumen vacío, nulo o con otra forma", () => {
    expect(motivoAbortoAusenciasDeResumen(null)).toBeNull();
    expect(motivoAbortoAusenciasDeResumen(undefined)).toBeNull();
    expect(motivoAbortoAusenciasDeResumen("")).toBeNull();
    expect(motivoAbortoAusenciasDeResumen("null")).toBeNull();
    expect(motivoAbortoAusenciasDeResumen('{"otroCron":true}')).toBeNull();
    expect(motivoAbortoAusenciasDeResumen('{"cuentas":{"motivoAbortoAusencias":"  "}}')).toBeNull();
    expect(motivoAbortoAusenciasDeResumen('{"cuentas":{"motivoAbortoAusencias":7}}')).toBeNull();
  });
});
