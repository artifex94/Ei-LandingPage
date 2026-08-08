import { describe, expect, it } from "vitest";
import {
  armarBrecha,
  armarSubfacturacion,
  detalleDePagos,
  evaluarSenales,
  fuerzaDeEvidencia,
  mesesSinCobrar,
  mesesSinPagar,
  proyeccionVigente,
  ultimoSyncDelPadron,
  type CuentaDelPadron,
  type CuentaEvaluable,
  type FacturacionDelTitular,
  type SenalesCuenta,
} from "./brecha";
import type { CandidatoTitular, PropuestaVinculo, TitularBase } from "./tipos";

const AHORA = new Date("2026-08-08T12:00:00Z");
const AYER = new Date("2026-08-07T12:00:00Z");
const HACE_47_DIAS = new Date("2026-06-22T04:00:00Z");
const ESTE_MES = { mes: 8, anio: 2026 };

function cuenta(parcial: Partial<CuentaDelPadron> & { softguard_ref: string }): CuentaDelPadron {
  return {
    cuenta_id: `id-${parcial.softguard_ref}`,
    perfil_id: "p1",
    titular: "Cliente Uno",
    telefono: null,
    descripcion: "Casa",
    estado: "ACTIVA",
    importeMensual: 20000,
    sgSituacion: "Habilitado",
    sgEnFalloTst: false,
    sgFalloTstDesde: null,
    sgSyncedAt: AYER,
    ultimoPagoPeriodo: null,
    // El portal le emite cuota desde este mismo mes: es el estado real del
    // padrón hoy y el que hace que la señal 3 no pueda acusar a nadie.
    primerPeriodoFacturado: ESTE_MES,
    ...parcial,
  };
}

function evaluable(parcial: Partial<CuentaEvaluable> & { softguard_ref: string }): CuentaEvaluable {
  return { ...cuenta(parcial), ausenteEnTreinta: true, ...parcial };
}

/**
 * Un titular como lo arma `aTitularBase`: `cuentas` SALE de `refs`, nunca se
 * fija a mano.
 *
 * No es prolijidad del fixture. En producción los dos campos salen del mismo
 * array (`perfil.cuentas`), así que un test que los desacopla puede afirmar que
 * los tres grupos suman `cuentasPortal` mientras en la pantalla real no suman.
 */
function titular(parcial: Partial<Omit<TitularBase, "cuentas">> & { perfil_id: string }): TitularBase {
  const refs = parcial.refs ?? [`ESI-${parcial.perfil_id}`];
  return {
    nombre: `Titular ${parcial.perfil_id}`,
    telefono: null,
    ...parcial,
    refs,
    cuentas: refs.length,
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

function facturacion(
  entradas: Record<string, FacturacionDelTitular>,
): ReadonlyMap<string, FacturacionDelTitular> {
  return new Map(Object.entries(entradas));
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

describe("ultimoSyncDelPadron", () => {
  it("es el sync más nuevo de todo el padrón", () => {
    const cuentas = [
      cuenta({ softguard_ref: "ESI-1", sgSyncedAt: HACE_47_DIAS }),
      cuenta({ softguard_ref: "ESI-2", sgSyncedAt: AYER }),
      cuenta({ softguard_ref: "ESI-3", sgSyncedAt: null }),
    ];

    expect(ultimoSyncDelPadron(cuentas)).toEqual(AYER);
  });

  it("null si nunca se sincronizó ninguna", () => {
    expect(ultimoSyncDelPadron([cuenta({ softguard_ref: "ESI-1", sgSyncedAt: null })])).toBeNull();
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

describe("mesesSinCobrar", () => {
  it("con pagos, cuenta desde el último pago", () => {
    const conPago = cuenta({ softguard_ref: "ESI-1", ultimoPagoPeriodo: { mes: 5, anio: 2026 } });

    expect(mesesSinCobrar(conPago, AHORA)).toBe(3);
  });

  it("sin pagos, cuenta desde la PRIMERA cuota emitida", () => {
    // El cliente de siempre al que el portal le viene emitiendo desde febrero y
    // nunca pagó: ahí sí lleva 6 meses de silencio.
    const viejo = cuenta({ softguard_ref: "ESI-1", primerPeriodoFacturado: { mes: 2, anio: 2026 } });

    expect(mesesSinCobrar(viejo, AHORA)).toBe(6);
  });

  it("el alta de este mes da CERO, no «nunca pagó»", () => {
    expect(mesesSinCobrar(cuenta({ softguard_ref: "ESI-1" }), AHORA)).toBe(0);
  });

  it("null si el portal nunca le emitió una cuota: no hay con qué medir", () => {
    const sinCuotas = cuenta({ softguard_ref: "ESI-1", primerPeriodoFacturado: null });

    expect(mesesSinCobrar(sinCuotas, AHORA)).toBeNull();
  });
});

describe("detalleDePagos", () => {
  it("dice desde cuándo se le emite cuando nunca pagó", () => {
    const texto = detalleDePagos(cuenta({ softguard_ref: "ESI-1" }), AHORA);

    expect(texto).toContain("agosto 2026");
    expect(texto).toContain("muy pronto");
  });

  it("no afirma nada si el portal nunca le emitió una cuota", () => {
    const texto = detalleDePagos(cuenta({ softguard_ref: "ESI-1", primerPeriodoFacturado: null }), AHORA);

    expect(texto).toContain("no hay con qué juzgar");
  });

  it("con historial largo sin pagos sí lo dice", () => {
    const texto = detalleDePagos(
      cuenta({ softguard_ref: "ESI-1", primerPeriodoFacturado: { mes: 2, anio: 2026 } }),
      AHORA,
    );

    expect(texto).toContain("6 meses");
  });
});

describe("evaluarSenales", () => {
  it("la central inhabilitada con proyección fresca prende la señal 2", () => {
    const senales = evaluarSenales(evaluable({ softguard_ref: "ESI-1", sgSituacion: "Inhabilitado" }), AHORA, AYER);

    expect(senales.softguardInactiva).toBe(true);
  });

  it("acepta la situación con otra grafía", () => {
    const senales = evaluarSenales(evaluable({ softguard_ref: "ESI-1", sgSituacion: " INHABILITADO " }), AHORA, AYER);

    expect(senales.softguardInactiva).toBe(true);
  });

  it("un fallo de test periódico SOSTENIDO la prende", () => {
    const caido = evaluable({
      softguard_ref: "ESI-1",
      sgEnFalloTst: true,
      sgFalloTstDesde: new Date("2026-07-20T03:10:00Z"),
    });

    expect(evaluarSenales(caido, AHORA, AYER).softguardInactiva).toBe(true);
  });

  it("un fallo de test de unas horas NO la prende: es un técnico, no una baja", () => {
    // Se le cayó la comunicación a las 03:10 por una tormenta. A las 09:00 no
    // llega ni al umbral que manda al técnico, mucho menos a una baja.
    const tormenta = evaluable({
      softguard_ref: "ESI-1",
      sgEnFalloTst: true,
      sgFalloTstDesde: new Date("2026-08-08T06:10:00Z"),
    });

    expect(evaluarSenales(tormenta, AHORA, AYER).softguardInactiva).toBe(false);
  });

  it("un fallo de test sin fecha de inicio tampoco: no se sabe cuánto lleva", () => {
    const sinFecha = evaluable({ softguard_ref: "ESI-1", sgEnFalloTst: true, sgFalloTstDesde: null });

    expect(evaluarSenales(sinFecha, AHORA, AYER).softguardInactiva).toBe(false);
  });

  it("una proyección vieja NO prende la señal aunque diga inhabilitado", () => {
    const vieja = evaluable({ softguard_ref: "ESI-1", sgSituacion: "Inhabilitado", sgSyncedAt: HACE_47_DIAS });

    expect(evaluarSenales(vieja, AHORA, HACE_47_DIAS).softguardInactiva).toBe(false);
  });

  it("sin situación en la central NO se la da por caída", () => {
    // `sg_situacion` es null en toda cuenta que nunca se sincronizó: con la
    // regla invertida ("distinto de Habilitado") las acusaría a todas.
    const senales = evaluarSenales(evaluable({ softguard_ref: "SG-1", sgSituacion: null }), AHORA, AYER);

    expect(senales.softguardInactiva).toBe(false);
  });

  it("un valor desconocido de la central cae del lado seguro", () => {
    const senales = evaluarSenales(evaluable({ softguard_ref: "ESI-1", sgSituacion: "En revisión" }), AHORA, AYER);

    expect(senales.softguardInactiva).toBe(false);
  });

  it("nunca haber pagado NO prende la señal 3 si el portal recién empezó a cobrarle", () => {
    expect(evaluarSenales(evaluable({ softguard_ref: "ESI-1" }), AHORA, AYER).sinPagosRecientes).toBe(false);
  });

  it("nunca haber pagado SÍ la prende si hace meses que se le emite cuota", () => {
    const viejo = evaluable({ softguard_ref: "ESI-1", primerPeriodoFacturado: { mes: 2, anio: 2026 } });

    expect(evaluarSenales(viejo, AHORA, AYER).sinPagosRecientes).toBe(true);
  });

  it("un pago del mes pasado la apaga", () => {
    const alDia = evaluable({ softguard_ref: "ESI-1", ultimoPagoPeriodo: { mes: 7, anio: 2026 } });

    expect(evaluarSenales(alDia, AHORA, AYER).sinPagosRecientes).toBe(false);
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
      facturacion({ p2: { cuentasEnTreinta: 1, cuentasCobradas: 0 } }),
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
      facturacion({}),
    );

    expect(informe.cuentasDelPadron).toBe(1);
    expect(informe.importeDelPadron).toBe(20000);
    expect(informe.importeMensual).toBe(38000);
  });

  it("las cuentas ACTIVA no entran", () => {
    const informe = armarSubfacturacion([cuenta({ softguard_ref: "ESI-1" })], facturacion({}));

    expect(informe.cuentas).toHaveLength(0);
    expect(informe.importeMensual).toBe(0);
  });

  it("una cuenta dada de baja tampoco: no es plata que se pierda", () => {
    const informe = armarSubfacturacion(
      [cuenta({ softguard_ref: "ESI-9", estado: "BAJA_DEFINITIVA", importeMensual: 20000 })],
      facturacion({}),
    );

    expect(informe.cuentas).toHaveLength(0);
    expect(informe.importeMensual).toBe(0);
  });

  it("que Treinta le facture al titular NO prueba que se pierda plata por ESTA cuenta", () => {
    // El cliente tiene 9 cuentas, Treinta le factura 7 y el portal le cobra 8:
    // suspender una más no deja ninguna cuota de Treinta sin cobrar.
    const informe = armarSubfacturacion(
      [cuenta({ softguard_ref: "ESI-18", perfil_id: "p7", estado: "SUSPENDIDA_PAGO" })],
      facturacion({ p7: { cuentasEnTreinta: 7, cuentasCobradas: 8 } }),
    );

    expect(informe.cuentas[0].titularFacturadoEnTreinta).toBe(true);
    expect(informe.cuentas[0].treintaFacturaDeMas).toBe(0);
    expect(informe.conTreintaDeMas).toBe(0);
  });

  it("la plata se pierde cuando Treinta factura MÁS cuentas de las que el portal cobra", () => {
    const informe = armarSubfacturacion(
      [cuenta({ softguard_ref: "ESI-18", perfil_id: "p7", estado: "SUSPENDIDA_PAGO" })],
      facturacion({ p7: { cuentasEnTreinta: 3, cuentasCobradas: 1 } }),
    );

    expect(informe.cuentas[0].treintaFacturaDeMas).toBe(2);
    expect(informe.conTreintaDeMas).toBe(1);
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
    titular({ perfil_id: "p3", nombre: "Tres", refs: ["ESI-0003", "ESI-0004"] }),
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
    expect(informe.grupos.reduce((a, g) => a + g.cuentas, 0)).toBe(informe.cuentasCobradas);
    expect(informe.importeCobrado).toBe(77000);
  });

  it("sin cuentas suspendidas, lo que el portal cobra y lo que tiene coinciden", () => {
    expect(informe.cuentasCobradas).toBe(informe.cuentasPortal);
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

  it("la diferencia se puede rearmar término a término", () => {
    const { reconciliacion } = informe;
    const rearmada =
      reconciliacion.ajusteFirmes +
      reconciliacion.cuentasPortalSueltas -
      reconciliacion.cuentasTreintaAResolver -
      reconciliacion.cuentasTreintaDecididas;

    expect(rearmada).toBe(informe.diferencia);
  });

  it("cuenta los CLIENTES además de las cuentas: la lista se ejecuta llamando", () => {
    expect(informe.candidatas.length).toBe(2);
    expect(informe.clientesCandidatos).toBe(1);
    expect(informe.candidatas.every((c) => c.cuentasDelTitular === 2)).toBe(true);
  });

  it("una cuenta que no se cobra no infla el techo: va a subfacturación", () => {
    const conSuspendida = armarBrecha({
      cuentas: [...cuentas, cuenta({ softguard_ref: "ESI-0005", perfil_id: "p3", titular: "Tres", estado: "SUSPENDIDA_PAGO", importeMensual: 30000 })],
      titulares: [
        titular({ perfil_id: "p1", nombre: "Uno", refs: ["ESI-0001"] }),
        titular({ perfil_id: "p2", nombre: "Dos", refs: ["ESI-0002"] }),
        titular({ perfil_id: "p3", nombre: "Tres", refs: ["ESI-0003", "ESI-0004", "ESI-0005"] }),
      ],
      propuestas,
      ahora: AHORA,
    });

    expect(conSuspendida.techoMensual).toBe(37000);
    expect(conSuspendida.candidatas).toHaveLength(2);
    expect(conSuspendida.subfacturacion.cuentas.map((c) => c.softguard_ref)).toEqual(["ESI-0005"]);
    expect(conSuspendida.subfacturacion.importeDelPadron).toBe(30000);
  });

  it("lo que el portal COBRA no es lo que el portal TIENE cuando hay una suspendida", () => {
    // El encabezado de la pantalla titula los tres grupos con `cuentasCobradas`:
    // con `cuentasPortal` afirmaría un total que las tarjetas no suman.
    const conSuspendida = armarBrecha({
      cuentas: [...cuentas, cuenta({ softguard_ref: "ESI-0005", perfil_id: "p3", titular: "Tres", estado: "SUSPENDIDA_PAGO", importeMensual: 30000 })],
      titulares: [
        titular({ perfil_id: "p1", nombre: "Uno", refs: ["ESI-0001"] }),
        titular({ perfil_id: "p2", nombre: "Dos", refs: ["ESI-0002"] }),
        titular({ perfil_id: "p3", nombre: "Tres", refs: ["ESI-0003", "ESI-0004", "ESI-0005"] }),
      ],
      propuestas,
      ahora: AHORA,
    });

    expect(conSuspendida.cuentasPortal).toBe(5);
    expect(conSuspendida.cuentasCobradas).toBe(4);
    expect(conSuspendida.grupos.reduce((a, g) => a + g.cuentas, 0)).toBe(conSuspendida.cuentasCobradas);
  });

  it("con el ciclo de cobros recién arrancado la señal 3 no cuenta y se explica", () => {
    // Las dos candidatas nunca pagaron, pero tampoco acumulan meses: el portal
    // les emitió su primera cuota este mes.
    expect(informe.senalPagos.vale).toBe(false);
    expect(informe.senalPagos.positivas).toBe(0);
    expect(informe.senalPagos.motivo).toContain("menos de 3 meses");
    expect(informe.candidatas.every((c) => c.senales.sinPagosRecientes === false)).toBe(true);
    expect(informe.candidatas.every((c) => c.fuerza === "DEBIL")).toBe(true);
  });

  it("un solo pago acreditado NO asciende al resto de las candidatas", () => {
    // El bug que esto cubre: con el guard viejo (`conHistorial === 0`), acreditar
    // UN pago prendía la señal para todas las demás con el motivo "N de las M
    // llevan 3 meses o más sin pagar" sobre cuentas que nunca tuvieron historial.
    const conUnPago = armarBrecha({
      cuentas: cuentas.map((c) =>
        c.softguard_ref === "ESI-0003" ? { ...c, ultimoPagoPeriodo: ESTE_MES } : c,
      ),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(conUnPago.senalPagos.vale).toBe(false);
    expect(conUnPago.candidatas.every((c) => c.fuerza === "DEBIL")).toBe(true);
  });

  it("cuando el historial alcanza, la señal 3 sí separa a unas de otras", () => {
    const conHistorial = armarBrecha({
      cuentas: cuentas.map((c) =>
        c.softguard_ref === "ESI-0004"
          ? { ...c, primerPeriodoFacturado: { mes: 1, anio: 2026 } }
          : { ...c, ultimoPagoPeriodo: { mes: 7, anio: 2026 } },
      ),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(conHistorial.senalPagos.vale).toBe(true);
    expect(conHistorial.senalPagos.positivas).toBe(1);
    expect(conHistorial.senalPagos.evaluadas).toBe(2);
    expect(conHistorial.candidatas[0].softguard_ref).toBe("ESI-0004");
    expect(conHistorial.candidatas[0].fuerza).toBe("MEDIA");
    expect(conHistorial.candidatas[1].fuerza).toBe("DEBIL");
  });

  it("una candidata sin cuotas emitidas queda SIN DATO, no negativa", () => {
    const sinCuotas = armarBrecha({
      cuentas: cuentas.map((c) =>
        c.softguard_ref === "ESI-0003"
          ? { ...c, primerPeriodoFacturado: null }
          : { ...c, primerPeriodoFacturado: { mes: 1, anio: 2026 } },
      ),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(sinCuotas.senalPagos.evaluadas).toBe(1);
    expect(sinCuotas.senalPagos.sinDato).toBe(1);
    expect(sinCuotas.candidatas.find((c) => c.softguard_ref === "ESI-0003")!.datos.pagos).toBe(false);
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

  it("el diagnóstico de SoftGuard sólo habla de las cuentas de las que hay dato", () => {
    // Una fresca de dos: el motivo NO puede afirmar nada de la otra.
    const mixto = armarBrecha({
      cuentas: cuentas.map((c) =>
        c.softguard_ref === "ESI-0003" ? { ...c, sgSyncedAt: HACE_47_DIAS } : c,
      ),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(mixto.senalSoftguard.evaluadas).toBe(1);
    expect(mixto.senalSoftguard.sinDato).toBe(1);
    expect(mixto.senalSoftguard.motivo).toContain("de las que hoy dice algo");
    expect(mixto.senalSoftguard.motivo).toContain("no son cuentas sanas");
  });

  it("la fila con la proyección vencida queda SIN DATO aunque la señal valga", () => {
    // Con el flag global solo, esta fila se pintaba "No · Caída en la central",
    // que se lee como "la central confirma que está viva y reportando".
    // Hacen falta tres candidatas para que la señal valga: una vencida (sin
    // dato), una fresca y sana, y una fresca e inhabilitada.
    const mixto = armarBrecha({
      cuentas: [
        ...cuentas,
        cuenta({ softguard_ref: "ESI-0006", perfil_id: "p3", titular: "Tres", importeMensual: 10000 }),
      ].map((c) => {
        if (c.softguard_ref === "ESI-0003") return { ...c, sgSyncedAt: HACE_47_DIAS };
        if (c.softguard_ref === "ESI-0004") return { ...c, sgSituacion: "Inhabilitado" };
        return c;
      }),
      titulares: [
        titular({ perfil_id: "p1", nombre: "Uno", refs: ["ESI-0001"] }),
        titular({ perfil_id: "p2", nombre: "Dos", refs: ["ESI-0002"] }),
        titular({ perfil_id: "p3", nombre: "Tres", refs: ["ESI-0003", "ESI-0004", "ESI-0006"] }),
      ],
      propuestas,
      ahora: AHORA,
    });

    expect(mixto.senalSoftguard.vale).toBe(true);
    expect(mixto.senalSoftguard.evaluadas).toBe(2);
    expect(mixto.senalSoftguard.sinDato).toBe(1);
    expect(mixto.candidatas.find((c) => c.softguard_ref === "ESI-0003")!.datos.softguard).toBe(false);
    expect(mixto.candidatas.find((c) => c.softguard_ref === "ESI-0004")!.datos.softguard).toBe(true);
    // Y la fila sin dato NO sube de fuerza por el hallazgo de otra.
    expect(mixto.candidatas.find((c) => c.softguard_ref === "ESI-0003")!.fuerza).toBe("DEBIL");
  });

  it("la cuenta que el último sync no trajo queda sin dato y lo dice", () => {
    // `syncCuentasWebApi` sólo recorre las cuentas que devuelve el CRM: la que
    // desapareció de la grilla conserva su `sg_synced_at` viejo para siempre.
    const anteayer = new Date("2026-08-06T12:00:00Z");
    const dejada = armarBrecha({
      cuentas: cuentas.map((c) =>
        c.softguard_ref === "ESI-0003" ? { ...c, sgSyncedAt: anteayer } : c,
      ),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    const fila = dejada.candidatas.find((c) => c.softguard_ref === "ESI-0003")!;
    expect(fila.sgDejoDeListarla).toBe(true);
    expect(fila.datos.softguard).toBe(false);
    expect(fila.detalleSoftguard).toContain("NO trajo esta cuenta");
    expect(fila.senales.softguardInactiva).toBe(false);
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

  it("la candidata trae el teléfono del titular: la lista se baja al teléfono", () => {
    const conTelefono = armarBrecha({
      cuentas: cuentas.map((c) => ({ ...c, telefono: c.perfil_id === "p3" ? "3436 12-3456" : null })),
      titulares,
      propuestas,
      ahora: AHORA,
    });

    expect(conTelefono.candidatas.every((c) => c.telefono === "3436 12-3456")).toBe(true);
  });
});
