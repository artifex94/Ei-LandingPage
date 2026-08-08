import { describe, it, expect } from "vitest";
import {
  calcularLiquidez,
  calcularAging,
  calcularIngresosPorOrigen,
  calcularTasaCobranza,
  rankingDeudores,
  type PagoParaLiquidez,
  type PagoImpagoParaAging,
  type PedidoParaIngresos,
  type PerfilParaRanking,
} from "./metricas-financieras";

describe("calcularTasaCobranza", () => {
  it("calcula % pagado sobre generado por mes", () => {
    const r = calcularTasaCobranza([
      {
        mes: 5,
        anio: 2026,
        pagos: [
          { estado: "PAGADO", importe: 15000 },
          { estado: "PAGADO", importe: 15000 },
          { estado: "VENCIDO", importe: 10000 },
        ],
      },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].generado).toBe(40000);
    expect(r[0].pagado).toBe(30000);
    expect(r[0].tasaPct).toBe(75);
  });

  it("mes sin pagos generados → tasaPct 0, no NaN ni división por cero", () => {
    const r = calcularTasaCobranza([{ mes: 3, anio: 2026, pagos: [] }]);
    expect(r[0].generado).toBe(0);
    expect(r[0].pagado).toBe(0);
    expect(r[0].tasaPct).toBe(0);
    expect(Number.isNaN(r[0].tasaPct)).toBe(false);
  });

  it("preserva mes/anio y procesa varios meses en orden", () => {
    const r = calcularTasaCobranza([
      { mes: 1, anio: 2026, pagos: [{ estado: "PAGADO", importe: 100 }] },
      { mes: 2, anio: 2026, pagos: [] },
    ]);
    expect(r.map((m) => `${m.mes}/${m.anio}`)).toEqual(["1/2026", "2/2026"]);
    expect(r[0].tasaPct).toBe(100);
    expect(r[1].tasaPct).toBe(0);
  });
});

describe("calcularLiquidez", () => {
  // "ahora" fijo: martes 2 de julio 2026 (coincide con la fecha real de referencia del proyecto).
  const ahora = new Date(2026, 6, 2, 15, 0, 0);

  const pagoBase: Omit<PagoParaLiquidez, "acreditado_en" | "estado" | "importe"> = {
    mes: 7,
    anio: 2026,
  };

  it("cobradoSemana suma solo lo acreditado en los últimos 7 días", () => {
    const pagos: PagoParaLiquidez[] = [
      { ...pagoBase, estado: "PAGADO", importe: 15000, acreditado_en: new Date(2026, 6, 1) }, // ayer, dentro
      { ...pagoBase, estado: "PAGADO", importe: 20000, acreditado_en: new Date(2026, 5, 26) }, // hace 7 días, borde inclusive
      { ...pagoBase, estado: "PAGADO", importe: 99999, acreditado_en: new Date(2026, 5, 20) }, // hace 13 días, fuera
    ];
    const r = calcularLiquidez(pagos, ahora);
    expect(r.cobradoSemana).toBe(35000);
  });

  it("cobradoMes suma lo acreditado en el mes calendario de 'ahora', sin importar el período que salda", () => {
    const pagos: PagoParaLiquidez[] = [
      { mes: 6, anio: 2026, estado: "PAGADO", importe: 15000, acreditado_en: new Date(2026, 6, 1) }, // salda junio, entró en julio
      { mes: 7, anio: 2026, estado: "PAGADO", importe: 15000, acreditado_en: new Date(2026, 5, 30) }, // entró en junio → no cuenta
    ];
    const r = calcularLiquidez(pagos, ahora);
    expect(r.cobradoMes).toBe(15000);
  });

  it("pendienteMes suma solo PENDIENTE/VENCIDO/PROCESANDO del período del mes actual", () => {
    const pagos: PagoParaLiquidez[] = [
      { mes: 7, anio: 2026, estado: "PENDIENTE", importe: 10000, acreditado_en: null },
      { mes: 7, anio: 2026, estado: "VENCIDO", importe: 5000, acreditado_en: null },
      { mes: 7, anio: 2026, estado: "PROCESANDO", importe: 3000, acreditado_en: null },
      { mes: 7, anio: 2026, estado: "PAGADO", importe: 15000, acreditado_en: new Date(2026, 6, 1) },
      { mes: 6, anio: 2026, estado: "VENCIDO", importe: 8000, acreditado_en: null }, // mes anterior, no cuenta acá
    ];
    const r = calcularLiquidez(pagos, ahora);
    expect(r.pendienteMes).toBe(18000);
  });

  it("proyeccionMes = cobradoMes + pendienteMes × tasa de cobranza del trimestre previo", () => {
    // Trimestre previo a julio 2026: abril, mayo, junio 2026.
    const pagos: PagoParaLiquidez[] = [
      // Trimestre previo: 30000 generado, 15000 pagado → tasa 50%.
      { mes: 4, anio: 2026, estado: "PAGADO", importe: 15000, acreditado_en: new Date(2026, 3, 15) },
      { mes: 4, anio: 2026, estado: "VENCIDO", importe: 15000, acreditado_en: null },
      // Mes actual (julio): 20000 cobrado, 10000 pendiente.
      { mes: 7, anio: 2026, estado: "PAGADO", importe: 20000, acreditado_en: new Date(2026, 6, 1) },
      { mes: 7, anio: 2026, estado: "PENDIENTE", importe: 10000, acreditado_en: null },
    ];
    const r = calcularLiquidez(pagos, ahora);
    expect(r.cobradoMes).toBe(20000);
    expect(r.pendienteMes).toBe(10000);
    expect(r.proyeccionMes).toBe(20000 + 10000 * 0.5);
  });

  it("sin historial en el trimestre previo → tasa 0, proyección = cobradoMes (conservador, sin NaN)", () => {
    const pagos: PagoParaLiquidez[] = [
      { mes: 7, anio: 2026, estado: "PAGADO", importe: 20000, acreditado_en: new Date(2026, 6, 1) },
      { mes: 7, anio: 2026, estado: "PENDIENTE", importe: 10000, acreditado_en: null },
    ];
    const r = calcularLiquidez(pagos, ahora);
    expect(r.proyeccionMes).toBe(20000);
    expect(Number.isNaN(r.proyeccionMes)).toBe(false);
  });
});

describe("calcularAging", () => {
  // Todos los pagos vencen el último día de abril 2026 (mes=4 → new Date(2026,4,0) = 30/04/2026).
  const pagoAbril = (importe: number): PagoImpagoParaAging => ({ mes: 4, anio: 2026, importe });

  it("30 días exactos → hasta30 (borde inclusive)", () => {
    const ahora = new Date(2026, 4, 30); // 30/05/2026
    const r = calcularAging([pagoAbril(1000)], ahora);
    expect(r.hasta30).toEqual({ monto: 1000, cantidad: 1 });
    expect(r.de31a60).toEqual({ monto: 0, cantidad: 0 });
  });

  it("31 días → de31a60 (primer día del siguiente bucket)", () => {
    const ahora = new Date(2026, 4, 31); // 31/05/2026
    const r = calcularAging([pagoAbril(1000)], ahora);
    expect(r.de31a60).toEqual({ monto: 1000, cantidad: 1 });
    expect(r.hasta30).toEqual({ monto: 0, cantidad: 0 });
  });

  it("60 días exactos → de31a60 (borde inclusive)", () => {
    const ahora = new Date(2026, 5, 29); // 29/06/2026
    const r = calcularAging([pagoAbril(1000)], ahora);
    expect(r.de31a60).toEqual({ monto: 1000, cantidad: 1 });
  });

  it("61 días → de61a90", () => {
    const ahora = new Date(2026, 5, 30); // 30/06/2026
    const r = calcularAging([pagoAbril(1000)], ahora);
    expect(r.de61a90).toEqual({ monto: 1000, cantidad: 1 });
  });

  it("90 días exactos → de61a90 (borde inclusive)", () => {
    const ahora = new Date(2026, 6, 29); // 29/07/2026
    const r = calcularAging([pagoAbril(1000)], ahora);
    expect(r.de61a90).toEqual({ monto: 1000, cantidad: 1 });
  });

  it("91 días → mas90", () => {
    const ahora = new Date(2026, 6, 30); // 30/07/2026
    const r = calcularAging([pagoAbril(1000)], ahora);
    expect(r.mas90).toEqual({ monto: 1000, cantidad: 1 });
  });

  it("suma monto y cantidad de varios pagos en el mismo bucket", () => {
    const ahora = new Date(2026, 4, 30); // 30 días → hasta30
    const r = calcularAging([pagoAbril(1000), pagoAbril(2000)], ahora);
    expect(r.hasta30).toEqual({ monto: 3000, cantidad: 2 });
  });

  it("sin impagos → todos los buckets en cero", () => {
    const r = calcularAging([], new Date(2026, 6, 2));
    expect(r).toEqual({
      hasta30: { monto: 0, cantidad: 0 },
      de31a60: { monto: 0, cantidad: 0 },
      de61a90: { monto: 0, cantidad: 0 },
      mas90: { monto: 0, cantidad: 0 },
    });
  });
});

describe("rankingDeudores", () => {
  // `calcDPD` (vía resumenDeudaCuentas) lee `new Date()` internamente, así que
  // los períodos del test se construyen RELATIVOS a hoy: `mesesAtras(2)` es un
  // período cerrado hace 2 meses y siempre está vencido, corra cuando corra.
  function mesesAtras(n: number): { mes: number; anio: number } {
    const hoy = new Date();
    const d = new Date(hoy.getFullYear(), hoy.getMonth() - n, 1);
    return { mes: d.getMonth() + 1, anio: d.getFullYear() };
  }

  function pago(n: number, importe: number, estado = "VENCIDO") {
    return { ...mesesAtras(n), importe, estado };
  }

  const alDia: PerfilParaRanking = {
    id: "p-aldia",
    nombre: "Ana Al Día",
    telefono: "3434000001",
    cuentas: [{ pagos: [{ ...mesesAtras(1), importe: 15000, estado: "PAGADO" }] }],
  };

  it("separa titulares al día de los que adeudan", () => {
    const r = rankingDeudores([
      alDia,
      { id: "p-1", nombre: "Beto Debe", telefono: null, cuentas: [{ pagos: [pago(2, 15000)] }] },
    ]);

    expect(r.alDia).toBe(1);
    expect(r.deudores.map((d) => d.perfil_id)).toEqual(["p-1"]);
    expect(r.totalAdeudado).toBe(15000);
  });

  it("un titular sin cuentas ni pagos cuenta como al día", () => {
    const r = rankingDeudores([{ id: "p-0", nombre: "Sin Cuentas", telefono: null, cuentas: [] }]);
    expect(r.alDia).toBe(1);
    expect(r.deudores).toEqual([]);
    expect(r.totalAdeudado).toBe(0);
  });

  it("consolida la deuda de todas las cuentas del titular y cuenta las que deben", () => {
    const r = rankingDeudores([
      {
        id: "p-multi",
        nombre: "Carla Multi",
        telefono: "3434000002",
        cuentas: [
          { pagos: [pago(2, 15000), pago(1, 15000)] },
          { pagos: [pago(1, 20000)] },
          { pagos: [{ ...mesesAtras(1), importe: 9000, estado: "PAGADO" }] }, // al día → no suma
        ],
      },
    ]);

    const [d] = r.deudores;
    expect(d.deudaTotal).toBe(50000);
    expect(d.cuentas).toBe(2);
    // Dos cuentas deben el mismo período: cuenta UNA vez (períodos distintos).
    expect(d.mesesAdeudados).toBe(2);
    expect(d.dpd).toBeGreaterThan(0);
  });

  it("ignora PROCESANDO y PAGADO — mismo criterio que resumenDeudaCuentas", () => {
    const r = rankingDeudores([
      {
        id: "p-proc",
        nombre: "Diego Procesando",
        telefono: null,
        cuentas: [{ pagos: [pago(1, 15000, "PROCESANDO")] }],
      },
    ]);
    expect(r.alDia).toBe(1);
    expect(r.deudores).toEqual([]);
  });

  it("ordena por deuda desc y desempata por DPD desc", () => {
    const r = rankingDeudores([
      { id: "chico", nombre: "Chico", telefono: null, cuentas: [{ pagos: [pago(1, 10000)] }] },
      { id: "grande", nombre: "Grande", telefono: null, cuentas: [{ pagos: [pago(1, 90000)] }] },
      // Misma deuda que "chico" pero más viejo → va antes.
      { id: "viejo", nombre: "Viejo", telefono: null, cuentas: [{ pagos: [pago(4, 10000)] }] },
    ]);

    expect(r.deudores.map((d) => d.perfil_id)).toEqual(["grande", "viejo", "chico"]);
  });

  it("desempata por nombre cuando deuda y DPD son idénticos (orden estable)", () => {
    const r = rankingDeudores([
      { id: "z", nombre: "Zulema", telefono: null, cuentas: [{ pagos: [pago(1, 10000)] }] },
      { id: "a", nombre: "Abel", telefono: null, cuentas: [{ pagos: [pago(1, 10000)] }] },
    ]);
    expect(r.deudores.map((d) => d.nombre)).toEqual(["Abel", "Zulema"]);
  });

  it("trunca a `limite` pero totalAdeudado suma TODOS los deudores", () => {
    const perfiles: PerfilParaRanking[] = [1, 2, 3, 4].map((i) => ({
      id: `p-${i}`,
      nombre: `Deudor ${i}`,
      telefono: null,
      cuentas: [{ pagos: [pago(1, i * 1000)] }],
    }));

    const r = rankingDeudores(perfiles, 2);
    expect(r.deudores).toHaveLength(2);
    expect(r.deudores.map((d) => d.deudaTotal)).toEqual([4000, 3000]);
    expect(r.totalAdeudado).toBe(10000);
  });

  it("universo vacío → todo en cero, sin romper", () => {
    expect(rankingDeudores([])).toEqual({ alDia: 0, deudores: [], totalAdeudado: 0 });
  });
});

describe("calcularIngresosPorOrigen", () => {
  // Mismo reloj fijo que el resto del archivo: jueves 2 de julio 2026, 15hs UTC.
  const ahora = new Date(Date.UTC(2026, 6, 2, 15, 0, 0));

  const cuota = (importe: number, acreditado_en: string | null): PagoParaLiquidez => ({
    estado: acreditado_en ? "PAGADO" : "PENDIENTE",
    importe,
    mes: 7,
    anio: 2026,
    acreditado_en,
  });

  const venta = (total: number, pagado_en: string | null, estado = "PAGADO"): PedidoParaIngresos => ({
    estado,
    total,
    pagado_en,
  });

  it("separa cuotas de ventas dentro del mes", () => {
    const r = calcularIngresosPorOrigen(
      [cuota(15000, "2026-07-01T10:00:00.000Z"), cuota(15000, "2026-07-02T10:00:00.000Z")],
      [venta(80000, "2026-07-02T11:00:00.000Z")],
      ahora,
    );

    expect(r.cuotasMes).toBe(30000);
    expect(r.ventasMes).toBe(80000);
    expect(r.totalMes).toBe(110000);
    expect(r.ventasCantidadMes).toBe(1);
  });

  it("los pedidos NO se mezclan con las cuotas: cada origen suma por su lado", () => {
    const r = calcularIngresosPorOrigen([], [venta(50000, "2026-07-02T11:00:00.000Z")], ahora);
    expect(r.cuotasMes).toBe(0);
    expect(r.ventasMes).toBe(50000);
    expect(r.participacionVentasPct).toBe(100);
  });

  it("ignora los pedidos sin pagar: reservar no es cobrar", () => {
    const r = calcularIngresosPorOrigen(
      [],
      [venta(50000, null, "PENDIENTE_PAGO"), venta(20000, "2026-07-02T11:00:00.000Z")],
      ahora,
    );
    expect(r.ventasMes).toBe(20000);
    expect(r.ventasCantidadMes).toBe(1);
  });

  it("ignora un pedido cancelado después de haberse pagado", () => {
    // Conserva `pagado_en` como registro de que la plata entró, pero ya no es un
    // ingreso vigente: contarlo contradiría a la caja.
    const r = calcularIngresosPorOrigen(
      [],
      [venta(90000, "2026-07-01T11:00:00.000Z", "CANCELADO")],
      ahora,
    );
    expect(r.ventasMes).toBe(0);
    expect(r.ventasCantidadMes).toBe(0);
  });

  it("cuenta las ventas en preparación y completadas (ya se cobraron)", () => {
    const r = calcularIngresosPorOrigen(
      [],
      [
        venta(10000, "2026-07-01T11:00:00.000Z", "EN_PREPARACION"),
        venta(20000, "2026-07-01T11:00:00.000Z", "COMPLETADO"),
      ],
      ahora,
    );
    expect(r.ventasMes).toBe(30000);
    expect(r.ventasCantidadMes).toBe(2);
  });

  it("la ventana semanal son los últimos 7 días, igual que la liquidez", () => {
    const r = calcularIngresosPorOrigen(
      [cuota(15000, "2026-06-20T10:00:00.000Z")],
      [
        venta(40000, "2026-07-01T10:00:00.000Z"), // dentro
        venta(70000, "2026-06-10T10:00:00.000Z"), // fuera
      ],
      ahora,
    );
    expect(r.ventasSemana).toBe(40000);
    expect(r.cuotasSemana).toBe(0);
    expect(r.totalSemana).toBe(40000);
  });

  it("deja fuera del mes lo acreditado en meses anteriores", () => {
    const r = calcularIngresosPorOrigen(
      [cuota(15000, "2026-06-30T23:00:00.000Z")],
      [venta(40000, "2026-06-30T23:00:00.000Z")],
      ahora,
    );
    expect(r.cuotasMes).toBe(0);
    expect(r.ventasMes).toBe(0);
    expect(r.totalMes).toBe(0);
  });

  it("sin ingresos no devuelve NaN en el ticket ni en el porcentaje", () => {
    const r = calcularIngresosPorOrigen([], [], ahora);
    expect(r.ticketPromedioMes).toBe(0);
    expect(r.participacionVentasPct).toBe(0);
    expect(Number.isNaN(r.participacionVentasPct)).toBe(false);
  });

  it("el ticket promedio y la participación se redondean a algo mostrable", () => {
    const r = calcularIngresosPorOrigen(
      [cuota(20000, "2026-07-01T10:00:00.000Z")],
      [
        venta(10000, "2026-07-01T10:00:00.000Z"),
        venta(10001, "2026-07-01T10:00:00.000Z"),
        venta(10000, "2026-07-01T10:00:00.000Z"),
      ],
      ahora,
    );
    expect(r.ticketPromedioMes).toBe(10000.33);
    // 30001 de 50001 = 60.0009…% → un decimal.
    expect(r.participacionVentasPct).toBe(60);
  });
});
