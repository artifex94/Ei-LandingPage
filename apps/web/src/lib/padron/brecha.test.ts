import { describe, expect, it } from "vitest";
import {
  armarBrecha,
  armarSubfacturacion,
  evaluarSenales,
  fuerzaDeEvidencia,
  mesesSinPagar,
  proyeccionVigente,
  type CuentaDelPadron,
  type CuentaEvaluable,
  type SenalesCuenta,
} from "./brecha";
import type { CandidatoTitular, PropuestaVinculo, TitularBase } from "./tipos";

const AHORA = new Date("2026-08-08T12:00:00Z");
const AYER = new Date("2026-08-07T12:00:00Z");
const HACE_47_DIAS = new Date("2026-06-22T04:00:00Z");

function cuenta(parcial: Partial<CuentaDelPadron> & { softguard_ref: string }): CuentaDelPadron {
  return {
    cuenta_id: `id-${parcial.softguard_ref}`,
    perfil_id: "p1",
    titular: "Cliente Uno",
    descripcion: "Casa",
    estado: "ACTIVA",
    importeMensual: 20000,
    sgSituacion: "Habilitado",
    sgEnFalloTst: false,
    sgFalloTstDesde: null,
    sgSyncedAt: AYER,
    ultimoPagoPeriodo: null,
    ...parcial,
  };
}

function evaluable(parcial: Partial<CuentaEvaluable> & { softguard_ref: string }): CuentaEvaluable {
  return { ...cuenta(parcial), ausenteEnTreinta: true, ...parcial };
}

function titular(parcial: Partial<TitularBase> & { perfil_id: string }): TitularBase {
  return {
    nombre: `Titular ${parcial.perfil_id}`,
    telefono: null,
    refs: [`ESI-${parcial.perfil_id}`],
    cuentas: 1,
    ...parcial,
  };
}

function candidato(parcial: Partial<CandidatoTitular> & { perfil_id: string }): CandidatoTitular {
  return {
    nombre: `Titular ${parcial.perfil_id}`,
    cuentas_en_base: 1,
    score: 1,
    senal: "nombre_exacto",
    detalle: "",
    evidencia_fragil: false,
    ...parcial,
  };
}

function propuesta(parcial: Partial<PropuestaVinculo> & { contacto: string }): PropuestaVinculo {
  return {
    contacto_norm: parcial.contacto,
    cuentas_en_excel: 1,
    importe_en_excel: 20000,
    confianza: "ALTA",
    elegido: null,
    candidatos: [],
    discrepancia: null,
    conflicto_titular: false,
    ...parcial,
  };
}

describe("proyeccionVigente", () => {
  it("una proyección de ayer sirve", () => {
    expect(proyeccionVigente(AYER, AHORA)).toBe(true);
  });

  it("una proyección de hace 47 días NO sirve", () => {
    expect(proyeccionVigente(HACE_47_DIAS, AHORA)).toBe(false);
  });

  it("sin sincronizar nunca, no sirve", () => {
    expect(proyeccionVigente(null, AHORA)).toBe(false);
  });
});

describe("mesesSinPagar", () => {
  it("cuenta los meses de calendario contra el período de hoy", () => {
    expect(mesesSinPagar(cuenta({ softguard_ref: "ESI-1", ultimoPagoPeriodo: { mes: 5, anio: 2026 } }), AHORA)).toBe(3);
  });

  it("cruza el año sin equivocarse", () => {
    expect(mesesSinPagar(cuenta({ softguard_ref: "ESI-1", ultimoPagoPeriodo: { mes: 11, anio: 2025 } }), AHORA)).toBe(9);
  });

  it("null cuando nunca pagó", () => {
    expect(mesesSinPagar(cuenta({ softguard_ref: "ESI-1" }), AHORA)).toBeNull();
  });
});

describe("evaluarSenales", () => {
  it("la central inhabilitada con proyección fresca prende la señal 2", () => {
    const senales = evaluarSenales(evaluable({ softguard_ref: "ESI-1", sgSituacion: "Inhabilitado" }), AHORA);

    expect(senales.softguardInactiva).toBe(true);
  });

  it("acepta la situación con otra grafía", () => {
    const senales = evaluarSenales(evaluable({ softguard_ref: "ESI-1", sgSituacion: " INHABILITADO " }), AHORA);

    expect(senales.softguardInactiva).toBe(true);
  });

  it("el fallo de test periódico también la prende", () => {
    const senales = evaluarSenales(evaluable({ softguard_ref: "ESI-1", sgEnFalloTst: true }), AHORA);

    expect(senales.softguardInactiva).toBe(true);
  });

  it("una proyección vieja NO prende la señal aunque diga inhabilitado", () => {
    const vieja = evaluable({ softguard_ref: "ESI-1", sgSituacion: "Inhabilitado", sgSyncedAt: HACE_47_DIAS });

    expect(evaluarSenales(vieja, AHORA).softguardInactiva).toBe(false);
  });

  it("sin situación en la central NO se la da por caída", () => {
    // `sg_situacion` es null en toda cuenta que nunca se sincronizó: con la
    // regla invertida ("distinto de Habilitado") las acusaría a todas.
    const senales = evaluarSenales(evaluable({ softguard_ref: "SG-1", sgSituacion: null }), AHORA);

    expect(senales.softguardInactiva).toBe(false);
  });

  it("un valor desconocido de la central cae del lado seguro", () => {
    const senales = evaluarSenales(evaluable({ softguard_ref: "ESI-1", sgSituacion: "En revisión" }), AHORA);

    expect(senales.softguardInactiva).toBe(false);
  });

  it("nunca haber pagado prende la señal 3 en crudo", () => {
    expect(evaluarSenales(evaluable({ softguard_ref: "ESI-1" }), AHORA).sinPagosRecientes).toBe(true);
  });

  it("un pago del mes pasado la apaga", () => {
    const alDia = evaluable({ softguard_ref: "ESI-1", ultimoPagoPeriodo: { mes: 7, anio: 2026 } });

    expect(evaluarSenales(alDia, AHORA).sinPagosRecientes).toBe(false);
  });
});

describe("fuerzaDeEvidencia", () => {
  const senales = (parcial: Partial<SenalesCuenta>): SenalesCuenta => ({
    ausenteEnTreinta: true,
    softguardInactiva: false,
    sinPagosRecientes: false,
    ...parcial,
  });

  it("las tres señales dan FUERTE", () => {
    expect(fuerzaDeEvidencia(senales({ softguardInactiva: true, sinPagosRecientes: true }))).toBe("FUERTE");
  });

  it("dos señales dan MEDIA", () => {
    expect(fuerzaDeEvidencia(senales({ softguardInactiva: true }))).toBe("MEDIA");
  });

  it("una sola señal da DEBIL", () => {
    expect(fuerzaDeEvidencia(senales({}))).toBe("DEBIL");
  });
});

describe("armarSubfacturacion", () => {
  it("junta las cuentas que el cierre mensual no cobra", () => {
    const informe = armarSubfacturacion(
      [
        cuenta({ softguard_ref: "ESI-1" }),
        cuenta({ softguard_ref: "ESI-2", perfil_id: "p2", estado: "SUSPENDIDA_PAGO", importeMensual: 20000 }),
        cuenta({ softguard_ref: "TST-9", perfil_id: "p9", estado: "EN_MANTENIMIENTO", importeMensual: 18000 }),
      ],
      new Set(["p2"]),
    );

    expect(informe.cuentas.map((c) => c.softguard_ref)).toEqual(["ESI-2", "TST-9"]);
    expect(informe.importeMensual).toBe(38000);
    expect(informe.conTitularEnTreinta).toBe(1);
  });

  it("separa el padrón real de las cuentas de prueba", () => {
    const informe = armarSubfacturacion(
      [
        cuenta({ softguard_ref: "ESI-2", estado: "SUSPENDIDA_PAGO", importeMensual: 20000 }),
        cuenta({ softguard_ref: "TST-9", estado: "EN_MANTENIMIENTO", importeMensual: 18000 }),
      ],
      new Set(),
    );

    expect(informe.cuentasDelPadron).toBe(1);
    expect(informe.importeDelPadron).toBe(20000);
    expect(informe.importeMensual).toBe(38000);
  });

  it("las cuentas ACTIVA no entran", () => {
    const informe = armarSubfacturacion([cuenta({ softguard_ref: "ESI-1" })], new Set());

    expect(informe.cuentas).toHaveLength(0);
    expect(informe.importeMensual).toBe(0);
  });

  it("una cuenta dada de baja tampoco: no es plata que se pierda", () => {
    const informe = armarSubfacturacion(
      [cuenta({ softguard_ref: "ESI-9", estado: "BAJA_DEFINITIVA", importeMensual: 20000 })],
      new Set(),
    );

    expect(informe.cuentas).toHaveLength(0);
    expect(informe.importeMensual).toBe(0);
  });
});

describe("armarBrecha", () => {
  // Tres titulares del padrón, uno por grupo:
  //   p1 → lo factura Treinta en firme
  //   p2 → lo reclama un contacto sin resolver
  //   p3 → nadie lo nombra
  const titulares = [
    titular({ perfil_id: "p1", nombre: "Uno", refs: ["ESI-0001"] }),
    titular({ perfil_id: "p2", nombre: "Dos", refs: ["ESI-0002"] }),
    titular({ perfil_id: "p3", nombre: "Tres", refs: ["ESI-0003", "ESI-0004"], cuentas: 2 }),
  ];

  const propuestas = [
    propuesta({ contacto: "Uno", confianza: "ALTA", elegido: candidato({ perfil_id: "p1" }) }),
    propuesta({ contacto: "Doss", confianza: "MEDIA", candidatos: [candidato({ perfil_id: "p2" })] }),
  ];

  const cuentas = [
    cuenta({ softguard_ref: "ESI-0001", perfil_id: "p1", titular: "Uno", importeMensual: 20000 }),
    cuenta({ softguard_ref: "ESI-0002", perfil_id: "p2", titular: "Dos", importeMensual: 20000 }),
    cuenta({ softguard_ref: "ESI-0003", perfil_id: "p3", titular: "Tres", importeMensual: 15000 }),
    cuenta({ softguard_ref: "ESI-0004", perfil_id: "p3", titular: "Tres", importeMensual: 22000 }),
  ];

  const informe = armarBrecha({ cuentas, titulares, propuestas, ahora: AHORA });

  it("los tres grupos suman todo lo que el portal cobra", () => {
    expect(informe.grupos.map((g) => [g.clase, g.titulares, g.cuentas])).toEqual([
      ["FACTURADAS", 1, 1],
      ["RECLAMADAS", 1, 1],
      ["SIN_RASTRO", 1, 2],
    ]);
    expect(informe.grupos.reduce((a, g) => a + g.cuentas, 0)).toBe(informe.cuentasPortal);
    expect(informe.importeCobrado).toBe(77000);
  });

  it("las candidatas salen SÓLO del grupo sin rastro, por plata descendente", () => {
    expect(informe.candidatas.map((c) => c.softguard_ref)).toEqual(["ESI-0004", "ESI-0003"]);
    expect(informe.techoMensual).toBe(37000);
  });

  it("el techo es mayor que la diferencia neta: son dos preguntas distintas", () => {
    // 4 cuentas en el portal contra 2 en Treinta = +2 neto; pero las cuentas sin
    // ningún rastro son 2 y valen $37.000, que es la cota superior real.
    expect(informe.diferencia).toBe(2);
    expect(informe.techoMensual).toBeGreaterThan(0);
  });

  it("una cuenta que no se cobra no infla el techo: va a subfacturación", () => {
    const conSuspendida = armarBrecha({
      cuentas: [...cuentas, cuenta({ softguard_ref: "ESI-0005", perfil_id: "p3", titular: "Tres", estado: "SUSPENDIDA_PAGO", importeMensual: 30000 })],
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(conSuspendida.techoMensual).toBe(37000);
    expect(conSuspendida.candidatas).toHaveLength(2);
    expect(conSuspendida.subfacturacion.cuentas.map((c) => c.softguard_ref)).toEqual(["ESI-0005"]);
    expect(conSuspendida.subfacturacion.importeDelPadron).toBe(30000);
  });

  it("con el historial de pagos vacío la señal 3 no cuenta y se explica", () => {
    // Las dos candidatas nunca pagaron: la señal daría positiva para las dos y
    // las dejaría a las dos en MEDIA sin distinguir nada.
    expect(informe.senalPagos.vale).toBe(false);
    expect(informe.senalPagos.positivas).toBe(2);
    expect(informe.senalPagos.motivo).toContain("no distingue nada");
    expect(informe.candidatas.every((c) => c.senales.sinPagosRecientes === false)).toBe(true);
    expect(informe.candidatas.every((c) => c.fuerza === "DEBIL")).toBe(true);
  });

  it("con la proyección de SoftGuard vencida la señal 2 no cuenta y se explica", () => {
    const vencida = armarBrecha({
      cuentas: cuentas.map((c) => ({ ...c, sgSyncedAt: HACE_47_DIAS, sgSituacion: "Inhabilitado" })),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(vencida.senalSoftguard.vale).toBe(false);
    expect(vencida.senalSoftguard.motivo).toContain("22/06/2026");
    expect(vencida.candidatas.every((c) => c.senales.softguardInactiva === false)).toBe(true);
    expect(vencida.candidatas[0].detalleSoftguard).toContain("no dice cómo está la central hoy");
  });

  it("una señal que separa a unas de otras SÍ cuenta", () => {
    const conBaja = armarBrecha({
      cuentas: cuentas.map((c) =>
        c.softguard_ref === "ESI-0004" ? { ...c, sgSituacion: "Inhabilitado" } : c,
      ),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(conBaja.senalSoftguard.vale).toBe(true);
    expect(conBaja.senalSoftguard.positivas).toBe(1);
    expect(conBaja.candidatas[0].softguard_ref).toBe("ESI-0004");
    expect(conBaja.candidatas[0].fuerza).toBe("MEDIA");
    expect(conBaja.candidatas[1].fuerza).toBe("DEBIL");
  });

  it("si la central las da caídas a TODAS, la señal se descarta", () => {
    const todasCaidas = armarBrecha({
      cuentas: cuentas.map((c) => ({ ...c, sgSituacion: "Inhabilitado" })),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(todasCaidas.senalSoftguard.vale).toBe(false);
    expect(todasCaidas.senalSoftguard.motivo).toContain("no separa a ninguna");
    expect(todasCaidas.candidatas.every((c) => c.fuerza === "DEBIL")).toBe(true);
  });

  it("los perfiles de prueba no entran en ningún grupo", () => {
    const conSemilla = armarBrecha({
      cuentas: [...cuentas, cuenta({ softguard_ref: "TST-001", perfil_id: "p9", titular: "Semilla" })],
      titulares: [...titulares, titular({ perfil_id: "p9", nombre: "Semilla", refs: ["TST-001"] })],
      propuestas,
      ahora: AHORA,
    });

    expect(conSemilla.grupos.reduce((a, g) => a + g.cuentas, 0)).toBe(4);
    expect(conSemilla.candidatas.map((c) => c.softguard_ref)).toEqual(["ESI-0004", "ESI-0003"]);
  });

  it("un titular reclamado por un contacto sin resolver NO es candidato", () => {
    expect(informe.candidatas.some((c) => c.perfil_id === "p2")).toBe(false);
  });
});
