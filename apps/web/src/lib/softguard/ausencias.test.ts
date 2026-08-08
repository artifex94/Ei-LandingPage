import { describe, it, expect } from "vitest";
import { decidirAusencias, esRefDelPadron, COBERTURA_MINIMA, type CuentaParaAusencia } from "./ausencias";

const AHORA = new Date("2026-08-11T10:00:00");
const SYNC_VIEJO = new Date("2026-08-11T09:55:00");

/** Cuenta del padrón, sincronizada y presente para la central. */
function cuenta(ref: string, extra: Partial<CuentaParaAusencia> = {}): CuentaParaAusencia {
  return { softguard_ref: ref, sg_synced_at: SYNC_VIEJO, sg_ausente_desde: null, ...extra };
}

/** N cuentas del padrón vivas, con refs ESI-0001…ESI-000N. */
function padron(n: number): CuentaParaAusencia[] {
  return Array.from({ length: n }, (_, i) => cuenta(`ESI-${String(i + 1).padStart(4, "0")}`));
}

function refsDe(cuentas: CuentaParaAusencia[]): Set<string> {
  return new Set(cuentas.map((c) => c.softguard_ref));
}

describe("esRefDelPadron", () => {
  it("acepta las refs que vienen de la central", () => {
    expect(esRefDelPadron("ESI-0175")).toBe(true);
  });

  it("rechaza las refs sintéticas del portal", () => {
    for (const ref of ["MAN-20260811-A1", "TST-0001", "DEMO-9999", "SG-00123"]) {
      expect(esRefDelPadron(ref)).toBe(false);
    }
  });
});

describe("decidirAusencias", () => {
  it("marca la cuenta que la central dejó de listar", () => {
    const cuentas = padron(20);
    const desaparecida = cuentas[0].softguard_ref;
    const refs = refsDe(cuentas.slice(1));

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([desaparecida]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it("limpia la cuenta que volvió a aparecer", () => {
    const cuentas = padron(20);
    cuentas[3].sg_ausente_desde = new Date("2026-06-25T10:00:00");

    const { marcar, limpiar } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(limpiar).toEqual([cuentas[3].softguard_ref]);
    expect(marcar).toEqual([]);
  });

  it("no re-marca la que sigue ausente (conserva la fecha original)", () => {
    const cuentas = padron(20);
    const ausenteVieja = cuentas[5];
    ausenteVieja.sg_ausente_desde = new Date("2026-06-25T10:00:00");
    // La respuesta trae todas menos la que ya estaba marcada.
    const refs = refsDe(cuentas.filter((c) => c !== ausenteVieja));

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    // Ni marcar (ya está marcada) ni limpiar: la fecha original queda intacta.
    expect(marcar).toEqual([]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it("las ya marcadas no cuentan en el denominador de la guarda de cobertura", () => {
    // 20 del padrón, 11 marcadas hace rato: si contaran, la cobertura daría
    // 9/20 = 45% y el recorrido inverso quedaría abortado para siempre.
    const cuentas = padron(20);
    const yaAusentes = cuentas.slice(0, 11);
    for (const c of yaAusentes) c.sg_ausente_desde = new Date("2026-05-01T10:00:00");
    const vivas = cuentas.slice(11);

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(vivas),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(motivoAborto).toBeUndefined();
    expect(marcar).toEqual([]);
  });

  it("ignora las refs que no son del padrón de SoftGuard", () => {
    const cuentas = [
      ...padron(20),
      cuenta("MAN-20260811-A1"),
      cuenta("TST-0001"),
      cuenta("DEMO-9999"),
      cuenta("SG-00123"),
    ];
    // La respuesta trae solo las ESI-*: las sintéticas nunca estuvieron ahí.
    const refs = refsDe(cuentas.filter((c) => c.softguard_ref.startsWith("ESI-")));

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it("ignora la cuenta que nunca se sincronizó", () => {
    const cuentas = padron(20);
    const nunca = cuenta("ESI-0999", { sg_synced_at: null });
    cuentas.push(nunca);

    const { marcar } = decidirAusencias({
      refsEnRespuesta: refsDe(padron(20)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
  });

  it("aborta con motivo si la respuesta viene vacía", () => {
    const cuentas = padron(20);

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: new Set(),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toMatch(/0 de 20/);
  });

  it("aborta con motivo si la respuesta viene sospechosamente chica", () => {
    // 100 vivas, la central lista 80 (80% < 90%): paginación cortada, no 20 bajas.
    const cuentas = padron(100);

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas.slice(0, 80)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(motivoAborto).toContain("80 de 100");
  });

  it("justo en el umbral de cobertura sí marca", () => {
    const cuentas = padron(100);
    const presentes = Math.round(COBERTURA_MINIMA * 100); // 90

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas.slice(0, presentes)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(motivoAborto).toBeUndefined();
    expect(marcar).toHaveLength(100 - presentes);
  });

  it("limpia las reaparecidas incluso cuando aborta por respuesta chica", () => {
    // La ausencia se INFIERE de un silencio (dudoso si la respuesta es corta);
    // la reaparición se OBSERVA en la respuesta (nunca es dudosa).
    const cuentas = padron(100);
    cuentas[0].sg_ausente_desde = new Date("2026-06-25T10:00:00");

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas.slice(0, 50)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(motivoAborto).toBeDefined();
    expect(marcar).toEqual([]);
    expect(limpiar).toEqual([cuentas[0].softguard_ref]);
  });

  it("no hace nada si la respuesta vino completa", () => {
    const cuentas = padron(100);

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it("no aborta cuando el portal no tiene candidatas vivas", () => {
    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: new Set(),
      cuentasDelPortal: [cuenta("MAN-20260811-A1"), cuenta("ESI-0001", { sg_synced_at: null })],
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it("la respuesta puede traer refs que el portal no espeja sin afectar la decisión", () => {
    // La central lista la línea _SG y cuentas de otros dealers: ruido, no señal.
    const cuentas = padron(20);
    const refs = refsDe(cuentas);
    refs.add("ESI-999A");
    refs.add("_SG-0001");

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });
});
