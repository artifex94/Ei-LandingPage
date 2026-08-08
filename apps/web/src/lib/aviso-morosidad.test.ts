import { describe, it, expect } from "vitest";
import { prepararAvisoMorosidad, type CuentaParaAviso } from "./aviso-morosidad";
import type { Periodo } from "./deuda-vencida";

const JUNIO: Periodo = { mes: 6, anio: 2026 };

const cuenta = (descripcion: string, pagos: CuentaParaAviso["pagos"]): CuentaParaAviso => ({
  descripcion,
  pagos,
});

describe("prepararAvisoMorosidad", () => {
  it("la cuota del mes en curso NO genera aviso — es la que el cierre acaba de emitir", () => {
    const aviso = prepararAvisoMorosidad(
      [cuenta("Local", [{ mes: 6, anio: 2026, estado: "PENDIENTE", importe: 15000 }])],
      JUNIO,
    );
    expect(aviso).toBeNull();
  });

  it("una cuota PENDIENTE de un mes anterior SÍ genera aviso", () => {
    const aviso = prepararAvisoMorosidad(
      [cuenta("Local", [{ mes: 5, anio: 2026, estado: "PENDIENTE", importe: 15000 }])],
      JUNIO,
    );
    expect(aviso).not.toBeNull();
    expect(aviso!.totalImporte).toBe(15000);
    expect(aviso!.meses).toEqual(["mayo 2026"]);
    expect(aviso!.lineas).toEqual(["• Local: mayo 2026"]);
  });

  it("un VENCIDO siempre genera aviso, aunque sea del período en curso", () => {
    const aviso = prepararAvisoMorosidad(
      [cuenta("Local", [{ mes: 6, anio: 2026, estado: "VENCIDO", importe: 15000 }])],
      JUNIO,
    );
    expect(aviso).not.toBeNull();
    expect(aviso!.lineas).toEqual(["• Local: junio 2026 (VENCIDO)"]);
  });

  it("con deuda vencida + cuota del mes, avisa listando SOLO la vencida", () => {
    const aviso = prepararAvisoMorosidad(
      [
        cuenta("Local", [
          { mes: 6, anio: 2026, estado: "PENDIENTE", importe: 15000 },
          { mes: 5, anio: 2026, estado: "VENCIDO", importe: 12000 },
        ]),
      ],
      JUNIO,
    );
    expect(aviso).not.toBeNull();
    // Ni el importe ni el texto pueden nombrar el mes recién emitido.
    expect(aviso!.totalImporte).toBe(12000);
    expect(aviso!.meses).toEqual(["mayo 2026"]);
    expect(aviso!.mesesTexto).toBe("mayo 2026");
    expect(aviso!.lineas).toEqual(["• Local: mayo 2026 (VENCIDO)"]);
    expect(aviso!.resumen).toBe("Aviso de morosidad: 1 pago(s) vencido(s)");
  });

  it("un titular al día no genera aviso — ni WhatsApp ni NotificacionCliente", () => {
    const aviso = prepararAvisoMorosidad(
      [
        cuenta("Local", [{ mes: 6, anio: 2026, estado: "PENDIENTE", importe: 15000 }]),
        cuenta("Casa", [{ mes: 5, anio: 2026, estado: "PAGADO", importe: 15000 }]),
        cuenta("Depósito", [{ mes: 4, anio: 2026, estado: "PROCESANDO", importe: 15000 }]),
      ],
      JUNIO,
    );
    expect(aviso).toBeNull();
  });

  it("sin cuentas devuelve null", () => {
    expect(prepararAvisoMorosidad([], JUNIO)).toBeNull();
  });

  it("deber $0 no es adeudar: una cuenta bonificada no genera aviso", () => {
    const aviso = prepararAvisoMorosidad(
      [cuenta("Local bonificado", [{ mes: 4, anio: 2026, estado: "VENCIDO", importe: 0 }])],
      JUNIO,
    );
    expect(aviso).toBeNull();
  });

  it("caso MIXTO: con una cuenta bonificada y otra que debe, el mensaje solo nombra la que debe", () => {
    // El filtro por monto se aplica pago por pago, no sobre el total: si no, el
    // total daba $15.000 (> 0) y el aviso salía nombrando los cuatro meses de
    // $0 de la cuenta bonificada, que el cliente no adeuda.
    const aviso = prepararAvisoMorosidad(
      [
        cuenta("Depósito bonificado", [
          { mes: 1, anio: 2026, estado: "VENCIDO", importe: 0 },
          { mes: 2, anio: 2026, estado: "VENCIDO", importe: 0 },
          { mes: 3, anio: 2026, estado: "VENCIDO", importe: 0 },
          { mes: 4, anio: 2026, estado: "VENCIDO", importe: 0 },
        ]),
        cuenta("Local", [{ mes: 5, anio: 2026, estado: "VENCIDO", importe: 15000 }]),
      ],
      JUNIO,
    );
    expect(aviso).not.toBeNull();
    expect(aviso!.totalImporte).toBe(15000);
    expect(aviso!.meses).toEqual(["mayo 2026"]);
    expect(aviso!.mesesTexto).toBe("mayo 2026");
    expect(aviso!.lineas).toEqual(["• Local: mayo 2026 (VENCIDO)"]);
    expect(aviso!.resumen).toBe("Aviso de morosidad: 1 pago(s) vencido(s)");
  });

  it("caso MIXTO dentro de UNA cuenta: los períodos de $0 no viajan en el mensaje", () => {
    const aviso = prepararAvisoMorosidad(
      [
        cuenta("Casa", [
          { mes: 3, anio: 2026, estado: "VENCIDO", importe: 0 },
          { mes: 4, anio: 2026, estado: "VENCIDO", importe: 12000 },
        ]),
      ],
      JUNIO,
    );
    expect(aviso!.totalImporte).toBe(12000);
    expect(aviso!.meses).toEqual(["abril 2026"]);
    expect(aviso!.lineas).toEqual(["• Casa: abril 2026 (VENCIDO)"]);
  });

  it("suma varias cuentas y ordena períodos y líneas del más antiguo al más reciente", () => {
    const aviso = prepararAvisoMorosidad(
      [
        cuenta("Local", [
          { mes: 4, anio: 2026, estado: "VENCIDO", importe: 10000 },
          { mes: 6, anio: 2026, estado: "PENDIENTE", importe: 10000 },
        ]),
        cuenta("Casa", [
          { mes: 5, anio: 2026, estado: "PENDIENTE", importe: 8000 },
          { mes: 12, anio: 2025, estado: "VENCIDO", importe: 7000 },
        ]),
      ],
      JUNIO,
    );
    expect(aviso).not.toBeNull();
    expect(aviso!.totalImporte).toBe(25000);
    expect(aviso!.meses).toEqual(["diciembre 2025", "abril 2026", "mayo 2026"]);
    expect(aviso!.lineas).toEqual([
      "• Local: abril 2026 (VENCIDO)",
      "• Casa: diciembre 2025 (VENCIDO)",
      "• Casa: mayo 2026",
    ]);
    expect(aviso!.resumen).toBe("Aviso de morosidad: 3 pago(s) vencido(s)");
  });

  it("dedupe de períodos: dos cuentas que deben el mismo mes lo nombran una vez", () => {
    const aviso = prepararAvisoMorosidad(
      [
        cuenta("Local", [{ mes: 5, anio: 2026, estado: "VENCIDO", importe: 15000 }]),
        cuenta("Casa", [{ mes: 5, anio: 2026, estado: "VENCIDO", importe: 15000 }]),
      ],
      JUNIO,
    );
    expect(aviso!.meses).toEqual(["mayo 2026"]);
    expect(aviso!.totalImporte).toBe(30000);
    expect(aviso!.lineas).toHaveLength(2);
  });
});
