import { describe, it, expect } from "vitest";
import {
  resumirServiciosDelTitular,
  opcionesContratables,
  cuentaPortadoraSugerida,
  dependientesDe,
  type CuentaParaResumen,
} from "./resumen";
import {
  conceptosDeCuenta,
  importeMensual,
  DESCRIPCION_ABONO_LEGACY,
  type ContratacionVigente,
  type ServicioCatalogo,
} from "@/lib/tarifario";

// ── Fixtures del catálogo real (mismos códigos y precios que el seed) ────────

function servicio(parcial: Partial<ServicioCatalogo> & { codigo: string }): ServicioCatalogo {
  return {
    nombre: parcial.codigo,
    tipo: "ADDON",
    ambito: "CUENTA",
    facturable: true,
    contratable_online: false,
    activo: true,
    grupo_exclusivo: null,
    requiere_codigo: null,
    permite_cantidad: false,
    precios: [],
    ...parcial,
  };
}

const DESDE = new Date("2026-09-01");
const AL = new Date("2026-10-01");

const ABONO_BASE = servicio({
  codigo: "ABONO_BASE",
  nombre: "Abono base",
  tipo: "ABONO_BASE",
  ambito: "CUENTA",
  precios: [{ monto: 20000, vigente_desde: DESDE }],
});

const SP_BASE = servicio({
  codigo: "SP_BASE",
  nombre: "SmartPanics base",
  tipo: "APP_MODULO",
  ambito: "TITULAR",
  grupo_exclusivo: "SMARTPANICS",
  contratable_online: true,
  precios: [{ monto: 10000, vigente_desde: DESDE }],
});

const SP_FULL = servicio({
  codigo: "SP_FULL",
  nombre: "SmartPanics full",
  tipo: "APP_MODULO",
  ambito: "TITULAR",
  grupo_exclusivo: "SMARTPANICS",
  contratable_online: true,
  precios: [{ monto: 25000, vigente_desde: DESDE }],
});

const SP_EXP_15 = servicio({
  codigo: "SP_EXP_15",
  nombre: "Expansión a 15 dispositivos",
  ambito: "TITULAR",
  requiere_codigo: "SP_FULL",
  contratable_online: true,
  precios: [{ monto: 4500, vigente_desde: DESDE }],
});

/** Sin precio de lista: se cotiza caso por caso. */
const SP_FLOTA = servicio({
  codigo: "SP_FLOTA",
  nombre: "Tracking de flota",
  tipo: "APP_MODULO",
  ambito: "TITULAR",
  contratable_online: true,
  permite_cantidad: true,
  precios: [],
});

/** Sólo lo vende el back office (requiere instalación y OT). */
const CAMARA_EXTRA = servicio({
  codigo: "CAMARA_EXTRA",
  nombre: "Cámara adicional",
  ambito: "CUENTA",
  precios: [{ monto: 3000, vigente_desde: DESDE }],
});

const CATALOGO = new Map<string, ServicioCatalogo>(
  [ABONO_BASE, SP_BASE, SP_FULL, SP_EXP_15, SP_FLOTA, CAMARA_EXTRA].map((s) => [s.codigo, s]),
);

const TARIFA_ESTANDAR = 15000;

function contratacion(
  parcial: Partial<ContratacionVigente> & { servicio_codigo: string },
): ContratacionVigente {
  return {
    cantidad: 1,
    precio_pactado: null,
    estado: "ACTIVA",
    vigente_desde: DESDE,
    vigente_hasta: null,
    ...parcial,
  };
}

function cuenta(parcial: Partial<CuentaParaResumen> & { id: string }): CuentaParaResumen {
  return {
    descripcion: parcial.id,
    costoMensual: null,
    contrataciones: [],
    ...parcial,
  };
}

// ── resumirServiciosDelTitular ──────────────────────────────────────────────

describe("resumirServiciosDelTitular", () => {
  it("separa lo que vale para todo el titular de lo que paga cada instalación", () => {
    const resumen = resumirServiciosDelTitular({
      cuentas: [
        cuenta({
          id: "casa",
          descripcion: "Casa",
          contrataciones: [
            contratacion({ servicio_codigo: "ABONO_BASE" }),
            // SmartPanics cuelga de la cuenta portadora, pero es del titular.
            contratacion({ servicio_codigo: "SP_FULL" }),
          ],
        }),
        cuenta({
          id: "local",
          descripcion: "Local",
          contrataciones: [contratacion({ servicio_codigo: "ABONO_BASE" })],
        }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: TARIFA_ESTANDAR,
      al: AL,
    });

    expect(resumen.lineasTitular.map((l) => l.servicio_codigo)).toEqual(["SP_FULL"]);
    expect(resumen.subtotalTitular).toBe(25000);

    expect(resumen.cuentas.map((c) => c.id)).toEqual(["casa", "local"]);
    expect(resumen.cuentas[0].lineas.map((l) => l.servicio_codigo)).toEqual(["ABONO_BASE"]);
    expect(resumen.cuentas[0].subtotal).toBe(20000);
    expect(resumen.cuentas[1].subtotal).toBe(20000);

    expect(resumen.total).toBe(65000);
  });

  it("la línea del titular conserva en qué cuenta está registrada", () => {
    const resumen = resumirServiciosDelTitular({
      cuentas: [
        cuenta({ id: "casa", descripcion: "Casa" }),
        cuenta({
          id: "local",
          descripcion: "Local",
          contrataciones: [
            contratacion({ servicio_codigo: "ABONO_BASE" }),
            contratacion({ servicio_codigo: "SP_BASE" }),
          ],
        }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: TARIFA_ESTANDAR,
      al: AL,
    });

    expect(resumen.lineasTitular).toHaveLength(1);
    expect(resumen.lineasTitular[0].cuentaId).toBe("local");
    expect(resumen.lineasTitular[0].cuentaDescripcion).toBe("Local");
  });

  it("el total coincide con lo que cobra el cierre mensual cuenta por cuenta", () => {
    const cuentas = [
      cuenta({
        id: "casa",
        costoMensual: 22000,
        contrataciones: [contratacion({ servicio_codigo: "SP_FULL" })],
      }),
      cuenta({
        id: "chacra",
        costoMensual: null,
        contrataciones: [
          contratacion({ servicio_codigo: "ABONO_BASE" }),
          contratacion({ servicio_codigo: "CAMARA_EXTRA", cantidad: 2 }),
        ],
      }),
      cuenta({ id: "local", costoMensual: null }),
    ];

    const resumen = resumirServiciosDelTitular({
      cuentas,
      catalogo: CATALOGO,
      tarifaEstandar: TARIFA_ESTANDAR,
      al: AL,
    });

    const esperado = cuentas.reduce(
      (acc, c) =>
        acc +
        importeMensual(
          conceptosDeCuenta({
            costoMensual: c.costoMensual,
            contrataciones: c.contrataciones,
            catalogo: CATALOGO,
            tarifaEstandar: TARIFA_ESTANDAR,
            al: AL,
          }),
        ),
      0,
    );

    expect(resumen.total).toBe(esperado);
  });

  it("una cuenta sin contrataciones muestra el abono de siempre como línea de la instalación", () => {
    const resumen = resumirServiciosDelTitular({
      cuentas: [cuenta({ id: "casa", costoMensual: null })],
      catalogo: CATALOGO,
      tarifaEstandar: TARIFA_ESTANDAR,
      al: AL,
    });

    expect(resumen.lineasTitular).toHaveLength(0);
    expect(resumen.cuentas[0].lineas).toHaveLength(1);
    expect(resumen.cuentas[0].lineas[0].descripcion).toBe(DESCRIPCION_ABONO_LEGACY);
    expect(resumen.cuentas[0].lineas[0].ambito).toBe("CUENTA");
    expect(resumen.cuentas[0].subtotal).toBe(TARIFA_ESTANDAR);
  });

  it("marca los servicios a cotizar sin sumarlos al total", () => {
    const resumen = resumirServiciosDelTitular({
      cuentas: [
        cuenta({
          id: "flota",
          contrataciones: [
            contratacion({ servicio_codigo: "ABONO_BASE" }),
            contratacion({ servicio_codigo: "SP_FLOTA", cantidad: 3 }),
          ],
        }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: TARIFA_ESTANDAR,
      al: AL,
    });

    const flota = resumen.lineasTitular.find((l) => l.servicio_codigo === "SP_FLOTA");
    expect(flota?.aCotizar).toBe(true);
    expect(flota?.subtotal).toBe(0);
    expect(resumen.total).toBe(20000);
  });

  it("un precio pactado deja de marcarse como a cotizar", () => {
    const resumen = resumirServiciosDelTitular({
      cuentas: [
        cuenta({
          id: "flota",
          contrataciones: [
            contratacion({ servicio_codigo: "ABONO_BASE" }),
            contratacion({ servicio_codigo: "SP_FLOTA", precio_pactado: 18000 }),
          ],
        }),
      ],
      catalogo: CATALOGO,
      tarifaEstandar: TARIFA_ESTANDAR,
      al: AL,
    });

    const flota = resumen.lineasTitular.find((l) => l.servicio_codigo === "SP_FLOTA");
    expect(flota?.aCotizar).toBe(false);
    expect(flota?.subtotal).toBe(18000);
    expect(resumen.total).toBe(38000);
  });
});

// ── opcionesContratables ────────────────────────────────────────────────────

describe("opcionesContratables", () => {
  it("desde el portal sólo ofrece lo que se vende online", () => {
    const opciones = opcionesContratables({
      catalogo: CATALOGO,
      vigentes: [],
      al: AL,
      soloOnline: true,
    });

    expect(opciones.map((o) => o.servicio.codigo).sort()).toEqual([
      "SP_BASE",
      "SP_EXP_15",
      "SP_FLOTA",
      "SP_FULL",
    ]);
  });

  it("el back office ve también lo que requiere instalación", () => {
    const codigos = opcionesContratables({ catalogo: CATALOGO, vigentes: [], al: AL }).map(
      (o) => o.servicio.codigo,
    );

    expect(codigos).toContain("ABONO_BASE");
    expect(codigos).toContain("CAMARA_EXTRA");
  });

  it("bloquea con motivo el servicio que choca con el grupo exclusivo", () => {
    const opciones = opcionesContratables({
      catalogo: CATALOGO,
      vigentes: [contratacion({ servicio_codigo: "SP_BASE" })],
      al: AL,
      soloOnline: true,
    });

    const full = opciones.find((o) => o.servicio.codigo === "SP_FULL");
    expect(full?.disponible).toBe(false);
    expect(full?.motivo).toContain("SmartPanics base");

    const base = opciones.find((o) => o.servicio.codigo === "SP_BASE");
    expect(base?.disponible).toBe(false);
    expect(base?.motivo).toContain("ya está contratado");
  });

  it("bloquea la expansión mientras falte su prerequisito y la habilita cuando está", () => {
    const sinFull = opcionesContratables({
      catalogo: CATALOGO,
      vigentes: [],
      al: AL,
      soloOnline: true,
    }).find((o) => o.servicio.codigo === "SP_EXP_15");
    expect(sinFull?.disponible).toBe(false);
    expect(sinFull?.motivo).toContain("SmartPanics full");

    const conFull = opcionesContratables({
      catalogo: CATALOGO,
      vigentes: [contratacion({ servicio_codigo: "SP_FULL" })],
      al: AL,
      soloOnline: true,
    }).find((o) => o.servicio.codigo === "SP_EXP_15");
    expect(conFull?.disponible).toBe(true);
    expect(conFull?.motivo).toBeNull();
  });

  it("no ofrece la expansión en una instalación distinta a la de su prerequisito", () => {
    // SP_FULL vive en la cuenta "casa"; el panel de "local" no puede ofrecer la
    // expansión, porque ahí `conceptosDeCuenta` no vería el prerequisito y no la
    // cobraría nunca.
    const vigentes = [contratacion({ servicio_codigo: "SP_FULL", cuenta_id: "casa" })];

    const enLocal = opcionesContratables({
      catalogo: CATALOGO,
      vigentes,
      al: AL,
      cuentaId: "local",
    }).find((o) => o.servicio.codigo === "SP_EXP_15");
    expect(enLocal?.disponible).toBe(false);
    expect(enLocal?.motivo).toContain("misma instalación");

    const enCasa = opcionesContratables({
      catalogo: CATALOGO,
      vigentes,
      al: AL,
      cuentaId: "casa",
    }).find((o) => o.servicio.codigo === "SP_EXP_15");
    expect(enCasa?.disponible).toBe(true);
  });

  it("una solicitud pendiente ya ocupa el lugar", () => {
    const opciones = opcionesContratables({
      catalogo: CATALOGO,
      vigentes: [contratacion({ servicio_codigo: "SP_BASE", estado: "SOLICITADA" })],
      al: AL,
      soloOnline: true,
    });

    expect(opciones.find((o) => o.servicio.codigo === "SP_BASE")?.motivo).toContain(
      "solicitud pendiente",
    );
  });

  it("expone el precio de lista y deja en null los que se cotizan", () => {
    const opciones = opcionesContratables({ catalogo: CATALOGO, vigentes: [], al: AL });

    expect(opciones.find((o) => o.servicio.codigo === "SP_FULL")?.precio).toBe(25000);
    expect(opciones.find((o) => o.servicio.codigo === "SP_FLOTA")?.precio).toBeNull();
  });

  it("no ofrece lo que dejó de comercializarse", () => {
    const discontinuado = new Map(CATALOGO);
    discontinuado.set("SP_BASE", { ...SP_BASE, activo: false });

    const opciones = opcionesContratables({
      catalogo: discontinuado,
      vigentes: [],
      al: AL,
      soloOnline: true,
    });

    expect(opciones.map((o) => o.servicio.codigo)).not.toContain("SP_BASE");
  });

  it("un catálogo sin el dato comercial no ofrece nada online (falla cerrado)", () => {
    const sinDato = new Map<string, ServicioCatalogo>([
      ["SP_FULL", { ...SP_FULL, contratable_online: undefined }],
    ]);

    expect(opcionesContratables({ catalogo: sinDato, vigentes: [], al: AL, soloOnline: true }))
      .toHaveLength(0);
  });
});

// ── dependientesDe ──────────────────────────────────────────────────────────

describe("dependientesDe", () => {
  it("encuentra la expansión que quedaría huérfana al dar de baja el servicio que amplía", () => {
    const vigentes = [
      contratacion({ servicio_codigo: "SP_FULL" }),
      contratacion({ servicio_codigo: "SP_EXP_15" }),
      contratacion({ servicio_codigo: "ABONO_BASE" }),
    ];

    expect(dependientesDe("SP_FULL", vigentes, CATALOGO).map((c) => c.servicio_codigo)).toEqual([
      "SP_EXP_15",
    ]);
    expect(dependientesDe("ABONO_BASE", vigentes, CATALOGO)).toHaveLength(0);
  });

  it("ignora las contrataciones que ya se cerraron o se cancelaron", () => {
    const vigentes = [
      contratacion({ servicio_codigo: "SP_FULL" }),
      contratacion({ servicio_codigo: "SP_EXP_15", vigente_hasta: new Date("2026-09-15") }),
    ];
    expect(dependientesDe("SP_FULL", vigentes, CATALOGO)).toHaveLength(0);

    const canceladas = [
      contratacion({ servicio_codigo: "SP_FULL" }),
      contratacion({ servicio_codigo: "SP_EXP_15", estado: "CANCELADA" }),
    ];
    expect(dependientesDe("SP_FULL", canceladas, CATALOGO)).toHaveLength(0);
  });
});

// ── cuentaPortadoraSugerida ─────────────────────────────────────────────────

describe("cuentaPortadoraSugerida", () => {
  it("manda la expansión a la instalación donde ya está su prerequisito", () => {
    const portadora = cuentaPortadoraSugerida({
      servicio: SP_EXP_15,
      vigentes: [contratacion({ servicio_codigo: "SP_FULL", cuenta_id: "local" })],
      porDefecto: "casa",
      al: AL,
    });

    expect(portadora).toBe("local");
  });

  it("usa la instalación por defecto cuando el servicio no tiene prerequisito", () => {
    const portadora = cuentaPortadoraSugerida({
      servicio: SP_FULL,
      vigentes: [contratacion({ servicio_codigo: "SP_BASE", cuenta_id: "local" })],
      porDefecto: "casa",
      al: AL,
    });

    expect(portadora).toBe("casa");
  });

  it("no se cuelga de un prerequisito que todavía no rige o ya se cerró", () => {
    const futuro = cuentaPortadoraSugerida({
      servicio: SP_EXP_15,
      vigentes: [
        contratacion({
          servicio_codigo: "SP_FULL",
          cuenta_id: "local",
          vigente_desde: new Date("2026-12-01"),
        }),
      ],
      porDefecto: "casa",
      al: AL,
    });

    expect(futuro).toBe("casa");
  });
});
