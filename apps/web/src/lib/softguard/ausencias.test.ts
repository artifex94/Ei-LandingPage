import { describe, it, expect } from "vitest";
import {
  decidirAusencias,
  esRefDelPadron,
  COBERTURA_MINIMA,
  HORAS_CORROBORACION,
  type CuentaParaAusencia,
} from "./ausencias";

const AHORA = new Date("2026-08-11T10:00:00");
/** Corrida anterior del cron (5 min antes): lo que la central sí listaba. */
const SYNC_ULTIMA_CORRIDA = new Date("2026-08-11T09:55:00");
/** Hace 3 días: cuenta que la central dejó de listar hace rato. */
const SYNC_ANTIGUO = new Date("2026-08-08T09:55:00");

function horasAntes(h: number): Date {
  return new Date(AHORA.getTime() - h * 3_600_000);
}

/** Cuenta del padrón, sincronizada en la última corrida. */
function cuenta(ref: string, extra: Partial<CuentaParaAusencia> = {}): CuentaParaAusencia {
  return { softguard_ref: ref, sg_synced_at: SYNC_ULTIMA_CORRIDA, sg_ausente_desde: null, ...extra };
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
  it("marca la cuenta que hace más de un día que la central no lista", () => {
    const cuentas = padron(20);
    const desaparecida = cuentas[0];
    desaparecida.sg_synced_at = SYNC_ANTIGUO;
    const refs = refsDe(cuentas.slice(1));

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([desaparecida.softguard_ref]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it("no marca la ausencia recién estrenada: espera a la corrida siguiente", () => {
    // La central la listaba hace 5 minutos y ahora no: un solo hueco no alcanza
    // (timeout parcial, la cuenta se estaba editando en el CRM…).
    const cuentas = padron(20);
    const refs = refsDe(cuentas.slice(1));

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it(`no marca antes de las ${HORAS_CORROBORACION} h de ausencia continua`, () => {
    const cuentas = padron(20);
    // Faltó también en la corrida anterior, pero hace apenas 2 horas.
    cuentas[0].sg_synced_at = horasAntes(2);
    const refs = refsDe(cuentas.slice(1));

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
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
    ausenteVieja.sg_synced_at = SYNC_ANTIGUO;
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
    for (const c of yaAusentes) {
      c.sg_ausente_desde = new Date("2026-05-01T10:00:00");
      c.sg_synced_at = SYNC_ANTIGUO;
    }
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
      cuenta("MAN-20260811-A1", { sg_synced_at: SYNC_ANTIGUO }),
      cuenta("TST-0001", { sg_synced_at: SYNC_ANTIGUO }),
      cuenta("DEMO-9999", { sg_synced_at: SYNC_ANTIGUO }),
      cuenta("SG-00123", { sg_synced_at: SYNC_ANTIGUO }),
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
    // 100 vivas listadas la corrida pasada, la central lista 80 (80% < 90%):
    // paginación cortada, no 20 bajas.
    const cuentas = padron(100);

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas.slice(0, 80)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(motivoAborto).toContain("80 de 100");
  });

  it("justo en el umbral de cobertura no aborta", () => {
    const cuentas = padron(100);
    const presentes = Math.round(COBERTURA_MINIMA * 100); // 90

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas.slice(0, presentes)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(motivoAborto).toBeUndefined();
    // Las 10 que faltan son ausencias estrenadas en esta corrida: se esperan.
    expect(marcar).toEqual([]);
  });

  it("con la cobertura en verde marca SOLO las ausencias ya corroboradas", () => {
    const vivas = padron(100);
    const corroboradas = ["ESI-9001", "ESI-9002", "ESI-9003"].map((ref) =>
      cuenta(ref, { sg_synced_at: SYNC_ANTIGUO }),
    );
    const cuentas = [...vivas, ...corroboradas];

    // La central lista 90 de las 100 que listaba la corrida pasada (90%, en el
    // umbral) y ninguna de las 3 viejas.
    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(vivas.slice(0, 90)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(motivoAborto).toBeUndefined();
    expect(marcar).toEqual(corroboradas.map((c) => c.softguard_ref));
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

  // ── Guarda de cobertura: delta entre corridas, NO backlog acumulado ──────────

  it("el backlog acumulado NO autobloquea la guarda de cobertura", () => {
    // Escenario del deploy: 184 cuentas ESI- sincronizadas, 19 que la central
    // hace rato no lista (10.3% del padrón). Con el denominador viejo ("todas
    // las vivas") daba 165/184 = 89.7% < 90% → no marcaba nada → el
    // denominador nunca bajaba → deadlock permanente y en silencio.
    const cuentas = padron(184);
    const backlog = cuentas.slice(0, 19);
    for (const c of backlog) c.sg_synced_at = SYNC_ANTIGUO;
    const listadas = cuentas.slice(19);

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(listadas),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(motivoAborto).toBeUndefined();
    expect(marcar).toEqual(backlog.map((c) => c.softguard_ref));

    // Corrida siguiente, ya con el backlog marcado: nada que hacer y sin aborto.
    for (const c of backlog) c.sg_ausente_desde = AHORA;
    const siguiente = decidirAusencias({
      refsEnRespuesta: refsDe(listadas),
      cuentasDelPortal: cuentas,
      ahora: new Date(AHORA.getTime() + 5 * 60_000),
    });

    expect(siguiente.motivoAborto).toBeUndefined();
    expect(siguiente.marcar).toEqual([]);
  });

  it("no toma por buena la primera corrida después de un cron caído", () => {
    // El cron estuvo días sin correr: TODAS las cuentas tienen sg_synced_at
    // viejo. La primera corrida de vuelta omite una: no hay corrida anterior
    // contra la cual corroborar, así que se espera.
    const cuentas = padron(20);
    for (const c of cuentas) c.sg_synced_at = SYNC_ANTIGUO;

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas.slice(1)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  // ── Guarda de truncación (hecho duro, no heurística) ─────────────────────────

  it("no marca nada si la respuesta se declara truncada, aunque la cobertura esté en verde", () => {
    // La grilla capeó el limit: 169 de las 184 entran en la página devuelta.
    // La cobertura da 169/184 = 91.8% y no salta, pero la truncación es un
    // hecho: las 15 que faltan están cortadas, no dadas de baja.
    const cuentas = padron(184);
    for (const c of cuentas.slice(169)) c.sg_synced_at = SYNC_ANTIGUO;

    const { marcar, limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas.slice(0, 169)),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
      respuestaTruncada: true,
    });

    expect(marcar).toEqual([]);
    expect(limpiar).toEqual([]);
    expect(motivoAborto).toMatch(/truncada/);
  });

  it("una respuesta truncada igual limpia las que reaparecieron", () => {
    const cuentas = padron(20);
    cuentas[0].sg_ausente_desde = new Date("2026-06-25T10:00:00");

    const { limpiar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refsDe(cuentas),
      cuentasDelPortal: cuentas,
      ahora: AHORA,
      respuestaTruncada: true,
    });

    expect(motivoAborto).toMatch(/truncada/);
    expect(limpiar).toEqual([cuentas[0].softguard_ref]);
  });

  // ── Refs mal formadas en la respuesta (cue_clinea vacío, padding) ────────────

  it("una fila sin línea NO marca ausente a la cuenta viva", () => {
    // `refCuenta("", "0175")` devuelve "0175": la misma cuenta, sin el prefijo.
    const cuentas = padron(20);
    const afectada = cuentas[0];
    afectada.sg_synced_at = SYNC_ANTIGUO;
    const refs = refsDe(cuentas.slice(1));
    refs.add("0001"); // ESI-0001 vino con cue_clinea en blanco

    const { marcar, motivoAborto } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(afectada.softguard_ref).toBe("ESI-0001");
    expect(marcar).toEqual([]);
    expect(motivoAborto).toBeUndefined();
  });

  it("un número sin los ceros a la izquierda NO marca ausente a la cuenta viva", () => {
    const cuentas = padron(20);
    cuentas[0].sg_synced_at = SYNC_ANTIGUO;
    const refs = refsDe(cuentas.slice(1));
    refs.add("ESI-1"); // "ESI-0001" reescrita en la central sin padding

    const { marcar } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([]);
  });

  it("el mismo número en OTRA línea no tapa una ausencia real", () => {
    const cuentas = padron(20);
    cuentas[0].sg_synced_at = SYNC_ANTIGUO;
    const refs = refsDe(cuentas.slice(1));
    refs.add("_SG-0001"); // otra línea de la central: es otra cuenta

    const { marcar } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(marcar).toEqual([cuentas[0].softguard_ref]);
  });

  it("una fila sin línea también limpia la marca de la cuenta que reapareció", () => {
    const cuentas = padron(20);
    cuentas[0].sg_ausente_desde = new Date("2026-06-25T10:00:00");
    const refs = refsDe(cuentas.slice(1));
    refs.add("0001");

    const { limpiar } = decidirAusencias({
      refsEnRespuesta: refs,
      cuentasDelPortal: cuentas,
      ahora: AHORA,
    });

    expect(limpiar).toEqual([cuentas[0].softguard_ref]);
  });
});
