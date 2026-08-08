import { describe, it, expect } from "vitest";
import { motivoAbortoAusenciasDeResumen, listasIncompletasDeResumen } from "./resumen-cron";

/** Forma real de `CronRun.resumen` para el cron "softguard-sync". */
function resumen(
  extraCuentas: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    cuentas: {
      actualizadas: 159, sinMatch: 2, errors: 0, solicitudesCreadas: 0,
      ausentesNuevas: 0, reaparecidas: 0, listaIncompleta: false, configured: true,
      ...extraCuentas,
    },
    eventos: { synced: 12, nuevos: 3, errors: 0, listaIncompleta: false, configured: true },
    ots: { revisadas: 4, completadas: 1, listaIncompleta: false, configured: true },
    ...extra,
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

describe("listasIncompletasDeResumen", () => {
  it("una corrida sana no reporta ninguna lista cortada", () => {
    expect(listasIncompletasDeResumen(resumen())).toEqual([]);
  });

  it("rescata la cola de alarmas cortada, que el panel truncaba a 60 caracteres", () => {
    const texto = resumen({}, {
      eventos: { synced: 10_000, nuevos: 8, errors: 0, listaIncompleta: true, configured: true },
    });

    // El panel de crons corta a 60 caracteres: el flag de eventos nunca entra.
    expect(texto.slice(0, 60)).not.toContain("eventos");

    expect(listasIncompletasDeResumen(texto)).toEqual(["eventos"]);
  });

  it("las lista a las tres, en orden estable", () => {
    const texto = resumen({ listaIncompleta: true }, {
      eventos: { synced: 1, nuevos: 0, errors: 0, listaIncompleta: true, configured: true },
      ots:     { revisadas: 1, completadas: 0, listaIncompleta: true, configured: true },
    });

    expect(listasIncompletasDeResumen(texto)).toEqual(["cuentas", "eventos", "ots"]);
  });

  it("ignora un flag que no sea booleano true", () => {
    const texto = resumen({}, {
      eventos: { synced: 1, nuevos: 0, errors: 0, listaIncompleta: "sí", configured: true },
    });
    expect(listasIncompletasDeResumen(texto)).toEqual([]);
  });

  it("tolera resumen vacío, nulo, no-JSON o con otra forma", () => {
    expect(listasIncompletasDeResumen(null)).toEqual([]);
    expect(listasIncompletasDeResumen(undefined)).toEqual([]);
    expect(listasIncompletasDeResumen("")).toEqual([]);
    expect(listasIncompletasDeResumen("Error: connect ETIMEDOUT 10.0.0.5:8080")).toEqual([]);
    expect(listasIncompletasDeResumen("null")).toEqual([]);
    expect(listasIncompletasDeResumen('{"otroCron":true}')).toEqual([]);
  });
});
