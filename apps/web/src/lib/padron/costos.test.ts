import { describe, expect, it } from "vitest";
import {
  desalineacionesDeCosto,
  precioAbonoContratado,
  resumirDesalineaciones,
  type CuentaConAbono,
} from "./costos";
import type { ContratacionVigente, ServicioCatalogo } from "@/lib/tarifario";

const AL = new Date("2026-08-07T00:00:00Z");

function servicio(parcial: Partial<ServicioCatalogo> & { codigo: string }): ServicioCatalogo {
  return {
    nombre: parcial.codigo,
    tipo: "ABONO_BASE",
    ambito: "CUENTA",
    facturable: true,
    activo: true,
    grupo_exclusivo: null,
    requiere_codigo: null,
    permite_cantidad: false,
    precios: [],
    ...parcial,
  };
}

function catalogoCon(...servicios: ServicioCatalogo[]): Map<string, ServicioCatalogo> {
  return new Map(servicios.map((s) => [s.codigo, s]));
}

function contratacion(parcial: Partial<ContratacionVigente> = {}): ContratacionVigente {
  return {
    servicio_codigo: "ABONO_BASE",
    cantidad: 1,
    precio_pactado: null,
    estado: "ACTIVA",
    vigente_desde: new Date("2026-06-02T00:00:00Z"),
    vigente_hasta: null,
    ...parcial,
  };
}

const ABONO = servicio({
  codigo: "ABONO_BASE",
  precios: [{ monto: 20000, vigente_desde: new Date("2026-06-02T00:00:00Z") }],
});

describe("precioAbonoContratado", () => {
  it("devuelve el precio de lista vigente del abono contratado", () => {
    expect(precioAbonoContratado([contratacion()], catalogoCon(ABONO), AL)).toBe(20000);
  });

  it("el precio pactado pisa al de lista", () => {
    const pactada = contratacion({ precio_pactado: 9500 });

    expect(precioAbonoContratado([pactada], catalogoCon(ABONO), AL)).toBe(9500);
  });

  it("una contratación que todavía no arrancó no cobra nada", () => {
    const futura = contratacion({ vigente_desde: new Date("2026-12-01T00:00:00Z") });

    expect(precioAbonoContratado([futura], catalogoCon(ABONO), AL)).toBeNull();
  });

  it("una contratación cerrada no cobra nada", () => {
    const cerrada = contratacion({ vigente_hasta: new Date("2026-07-01T00:00:00Z") });

    expect(precioAbonoContratado([cerrada], catalogoCon(ABONO), AL)).toBeNull();
  });

  it("una solicitud todavía sin confirmar no cobra nada", () => {
    expect(precioAbonoContratado([contratacion({ estado: "SOLICITADA" })], catalogoCon(ABONO), AL)).toBeNull();
  });

  it("ignora los servicios que no son el abono", () => {
    const addon = servicio({ codigo: "SP_BASE", tipo: "ADDON", precios: [{ monto: 5000, vigente_desde: AL }] });
    const contratada = contratacion({ servicio_codigo: "SP_BASE" });

    expect(precioAbonoContratado([contratada], catalogoCon(addon), AL)).toBeNull();
  });

  it("un abono sin precio resoluble es como no tener abono: tampoco cobra", () => {
    const sinPrecio = servicio({ codigo: "ABONO_BASE", precios: [] });

    expect(precioAbonoContratado([contratacion()], catalogoCon(sinPrecio), AL)).toBeNull();
  });
});

describe("desalineacionesDeCosto", () => {
  function cuenta(parcial: Partial<CuentaConAbono> = {}): CuentaConAbono {
    return {
      cuenta_id: "c1",
      perfil_id: "p1",
      titular: "Tecno Vic",
      ref: "ESI-0190",
      descripcion: "Rawson 255",
      costo: 15000,
      abonoContratado: 20000,
      ...parcial,
    };
  }

  it("marca la cuenta cuyo precio de respaldo quedó viejo", () => {
    const [caso] = desalineacionesDeCosto([cuenta()]);

    expect(caso.costoActual).toBe(15000);
    expect(caso.costoAlineado).toBe(20000);
  });

  it("no marca las que ya coinciden", () => {
    expect(desalineacionesDeCosto([cuenta({ costo: 20000 })])).toEqual([]);
  });

  it("no marca las que no tienen precio propio: heredan la tarifa estándar", () => {
    expect(desalineacionesDeCosto([cuenta({ costo: null })])).toEqual([]);
  });

  it("no marca las que no tienen abono contratado: su costo_mensual ES lo que cobran", () => {
    expect(desalineacionesDeCosto([cuenta({ abonoContratado: null })])).toEqual([]);
  });

  it("pone primero donde más plata hay en juego", () => {
    const desalineadas = desalineacionesDeCosto([
      cuenta({ cuenta_id: "c1", ref: "ESI-0001", costo: 18000 }),
      cuenta({ cuenta_id: "c2", ref: "ESI-0002", costo: 7400 }),
    ]);

    expect(desalineadas.map((d) => d.ref)).toEqual(["ESI-0002", "ESI-0001"]);
  });
});

describe("resumirDesalineaciones", () => {
  it("cuenta cuentas, titulares y la plata que sostiene una sola contratación", () => {
    const resumen = resumirDesalineaciones([
      { cuenta_id: "c1", perfil_id: "p1", titular: "A", ref: "ESI-0001", descripcion: "", costoActual: 15000, costoAlineado: 20000 },
      { cuenta_id: "c2", perfil_id: "p1", titular: "A", ref: "ESI-0002", descripcion: "", costoActual: 15000, costoAlineado: 20000 },
    ]);

    expect(resumen).toEqual({ cuentas: 2, titulares: 1, riesgoMensual: 10000 });
  });

  it("una cuenta con el respaldo MÁS caro no descuenta riesgo", () => {
    const resumen = resumirDesalineaciones([
      { cuenta_id: "c1", perfil_id: "p1", titular: "A", ref: "ESI-0001", descripcion: "", costoActual: 15000, costoAlineado: 20000 },
      { cuenta_id: "c2", perfil_id: "p2", titular: "B", ref: "ESI-0002", descripcion: "", costoActual: 25000, costoAlineado: 20000 },
    ]);

    expect(resumen.riesgoMensual).toBe(5000);
  });

  it("sin desalineaciones, todo en cero", () => {
    expect(resumirDesalineaciones([])).toEqual({ cuentas: 0, titulares: 0, riesgoMensual: 0 });
  });
});
