import { describe, it, expect } from "vitest";
import {
  parsearExtractoCSV,
  proponerMatches,
  proponerMatchesCobros,
  calcularHashMovimiento,
  type CobroConciliable,
  type PagoCandidato,
  type MovimientoConciliable,
} from "./conciliacion-bancaria";

describe("parsearExtractoCSV", () => {
  it("parsea CSV con separador coma y formato de fecha dd/mm/yyyy", () => {
    const csv = ["Fecha,Descripcion,Importe", "01/07/2026,Transferencia recibida,15000.00"].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(errores).toHaveLength(0);
    expect(movimientos).toHaveLength(1);
    expect(movimientos[0].importe).toBe(15000);
    expect(movimientos[0].descripcion).toBe("Transferencia recibida");
    expect(movimientos[0].fecha.toISOString().slice(0, 10)).toBe("2026-07-01");
  });

  it("parsea CSV con separador punto y coma, columnas Crédito/Débito e importe formato AR", () => {
    const csv = [
      "Fecha;Concepto;Débito;Crédito",
      "02/07/2026;Transferencia EI-ABCDEF123456;;15.000,50",
      "03/07/2026;Pago de servicio;500,00;",
    ].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(errores).toHaveLength(0);
    // La fila de débito (columna Crédito vacía → importe 0) se descarta sin error.
    expect(movimientos).toHaveLength(1);
    expect(movimientos[0].importe).toBe(15000.5);
    expect(movimientos[0].descripcion).toBe("Transferencia EI-ABCDEF123456");
  });

  it("acepta headers flexibles (Fecha Valor / Detalle / Monto) y fecha ISO yyyy-mm-dd", () => {
    const csv = ["Fecha Valor,Detalle,Monto", "2026-07-05,Transferencia,20000"].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(errores).toHaveLength(0);
    expect(movimientos).toHaveLength(1);
    expect(movimientos[0].fecha.toISOString().slice(0, 10)).toBe("2026-07-05");
    expect(movimientos[0].importe).toBe(20000);
  });

  it("filtra débitos (importe <= 0) sin generar error", () => {
    const csv = [
      "Fecha,Descripcion,Importe",
      "01/07/2026,Débito varios,-500",
      "01/07/2026,Cobro tarjeta,0",
      "01/07/2026,Transferencia recibida,10000",
    ].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(errores).toHaveLength(0);
    expect(movimientos).toHaveLength(1);
    expect(movimientos[0].descripcion).toBe("Transferencia recibida");
  });

  it("reporta filas rotas (fecha inválida, importe inválido, columnas insuficientes) sin abortar el resto", () => {
    const csv = [
      "Fecha,Descripcion,Importe",
      "31/02/2026,Fecha inexistente,1000",
      "01/07/2026,Importe roto,abc",
      "01/07/2026,Sin columnas",
      "01/07/2026,Transferencia OK,5000",
    ].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(movimientos).toHaveLength(1);
    expect(movimientos[0].descripcion).toBe("Transferencia OK");
    expect(errores).toHaveLength(3);
  });

  it("sin columnas detectables devuelve error y ningún movimiento", () => {
    const csv = ["A,B,C", "1,2,3"].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(movimientos).toHaveLength(0);
    expect(errores.length).toBeGreaterThan(0);
  });

  it("calcularHashMovimiento es determinístico para la misma fecha/importe/descripción", () => {
    const fecha = new Date(Date.UTC(2026, 6, 1));
    const h1 = calcularHashMovimiento(fecha, 15000, "Transferencia recibida");
    const h2 = calcularHashMovimiento(fecha, 15000, "Transferencia recibida");
    const h3 = calcularHashMovimiento(fecha, 15000.01, "Transferencia recibida");
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it("calcularHashMovimiento con distinta 'ocurrencia' da hashes distintos (desambigua duplicados)", () => {
    const fecha = new Date(Date.UTC(2026, 6, 1));
    const h0 = calcularHashMovimiento(fecha, 15000, "Transferencia recibida", 0);
    const h1 = calcularHashMovimiento(fecha, 15000, "Transferencia recibida", 1);
    expect(h0).not.toBe(h1);
  });

  it("respeta comillas dobles: un separador dentro de un campo entrecomillado no parte la fila", () => {
    const csv = [
      "Fecha,Descripcion,Importe",
      '01/07/2026,"Transferencia, ref. varios",15000.00',
    ].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(errores).toHaveLength(0);
    expect(movimientos).toHaveLength(1);
    expect(movimientos[0].descripcion).toBe("Transferencia, ref. varios");
    expect(movimientos[0].importe).toBe(15000);
  });

  it("respeta comillas escapadas (\"\") dentro de un campo entrecomillado", () => {
    const csv = [
      "Fecha,Descripcion,Importe",
      '01/07/2026,"Pago, ref. ""EI-ABCDEF123456""",15000.00',
    ].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(errores).toHaveLength(0);
    expect(movimientos).toHaveLength(1);
    expect(movimientos[0].descripcion).toBe('Pago, ref. "EI-ABCDEF123456"');
  });

  it("dos filas idénticas (mismo día, importe y descripción) generan hashes distintos y no se pierden por idempotencia", () => {
    const csv = [
      "Fecha,Descripcion,Importe",
      "01/07/2026,Transferencia recibida,15000.00",
      "01/07/2026,Transferencia recibida,15000.00",
    ].join("\n");
    const { movimientos, errores } = parsearExtractoCSV(csv);
    expect(errores).toHaveLength(0);
    expect(movimientos).toHaveLength(2);
    expect(movimientos[0].hash).not.toBe(movimientos[1].hash);
  });

  it("re-parsear el mismo texto produce exactamente los mismos hashes (idempotencia estable entre re-imports)", () => {
    const csv = [
      "Fecha,Descripcion,Importe",
      "01/07/2026,Transferencia recibida,15000.00",
      "01/07/2026,Transferencia recibida,15000.00",
      "01/07/2026,Otra transferencia,5000.00",
    ].join("\n");
    const r1 = parsearExtractoCSV(csv);
    const r2 = parsearExtractoCSV(csv);
    expect(r2.movimientos.map((m) => m.hash)).toEqual(r1.movimientos.map((m) => m.hash));
  });
});

describe("proponerMatches", () => {
  const movimiento = (over: Partial<MovimientoConciliable> = {}): MovimientoConciliable => ({
    id: "mov-1",
    fecha: new Date(Date.UTC(2026, 6, 1)),
    importe: 15000,
    descripcion: "Transferencia recibida",
    ...over,
  });

  const pago = (over: Partial<PagoCandidato> = {}): PagoCandidato => ({
    id: "pago-1",
    importe: 15000,
    ref_externa: null,
    updated_at: new Date(Date.UTC(2026, 6, 1)),
    ...over,
  });

  it("clasifica confiable por ref_externa cuando el importe SÍ coincide, aunque la fecha esté lejana", () => {
    const mov = movimiento({ descripcion: "Transferencia EI-ABCDEF123456 recibida" });
    const p = pago({ id: "pago-ref", ref_externa: "EI-ABCDEF123456", updated_at: new Date(Date.UTC(2020, 0, 1)) });

    const [resultado] = proponerMatches([mov], [p]);
    expect(resultado.clasificacion).toBe("confiable");
    expect(resultado.motivo).toBe("ref_externa");
    expect(resultado.pago_id).toBe("pago-ref");
  });

  it("ref_externa coincide pero el importe difiere: ambiguo con detalle, NO se pre-tilda como confiable", () => {
    const mov = movimiento({ descripcion: "Transferencia EI-ABCDEF123456 recibida", importe: 15000 });
    const p = pago({ id: "pago-ref", ref_externa: "EI-ABCDEF123456", importe: 12000 });

    const [resultado] = proponerMatches([mov], [p]);
    expect(resultado.clasificacion).toBe("ambiguo");
    expect(resultado.motivo).toBe("ref_externa_importe_distinto");
    expect(resultado.pago_id).toBeNull();
    expect(resultado.candidatos).toEqual([{ pago_id: "pago-ref", importe: 12000 }]);
    expect(resultado.detalle).toContain("$15000.00");
    expect(resultado.detalle).toContain("$12000.00");
  });

  it("clasifica confiable por importe exacto cuando hay un único candidato en la ventana de ±2 días", () => {
    const mov = movimiento();
    const p = pago({ id: "pago-unico", updated_at: new Date(Date.UTC(2026, 6, 2)) }); // 1 día de diferencia

    const [resultado] = proponerMatches([mov], [p]);
    expect(resultado.clasificacion).toBe("confiable");
    expect(resultado.motivo).toBe("importe_unico");
    expect(resultado.pago_id).toBe("pago-unico");
  });

  it("clasifica ambiguo cuando hay 2+ candidatos con el mismo importe en la ventana", () => {
    const mov = movimiento();
    const p1 = pago({ id: "pago-a" });
    const p2 = pago({ id: "pago-b" });

    const [resultado] = proponerMatches([mov], [p1, p2]);
    expect(resultado.clasificacion).toBe("ambiguo");
    expect(resultado.pago_id).toBeNull();
    expect(resultado.candidatos.map((c) => c.pago_id).sort()).toEqual(["pago-a", "pago-b"]);
  });

  it("clasifica sin_match cuando no hay candidatos por importe ni por ref_externa", () => {
    const mov = movimiento({ importe: 99999 });
    const p = pago();

    const [resultado] = proponerMatches([mov], [p]);
    expect(resultado.clasificacion).toBe("sin_match");
    expect(resultado.candidatos).toHaveLength(0);
  });

  it("matchea por ref_externa guardada CON sufijo de acreditación (formato 'REF:xxxxxxxx')", () => {
    const mov = movimiento({ descripcion: "Transferencia EI-ABCDEF123456 recibida" });
    const p = pago({ id: "pago-sufijo", ref_externa: "EI-ABCDEF123456:ab12cd34" });

    const [resultado] = proponerMatches([mov], [p]);
    expect(resultado.clasificacion).toBe("confiable");
    expect(resultado.motivo).toBe("ref_externa");
    expect(resultado.pago_id).toBe("pago-sufijo");
  });

  it("matchea por ref_externa guardada SIN sufijo (formato viejo) exactamente igual que antes", () => {
    const mov = movimiento({ descripcion: "Transferencia EI-ABCDEF123456 recibida" });
    const p = pago({ id: "pago-viejo", ref_externa: "EI-ABCDEF123456" });

    const [resultado] = proponerMatches([mov], [p]);
    expect(resultado.clasificacion).toBe("confiable");
    expect(resultado.motivo).toBe("ref_externa");
    expect(resultado.pago_id).toBe("pago-viejo");
  });

  it("descarta candidatos fuera de la ventana de ±2 días aunque el importe coincida", () => {
    const mov = movimiento();
    const pFueraDeVentana = pago({ id: "pago-lejos", updated_at: new Date(Date.UTC(2026, 5, 1)) }); // 30 días antes

    const [resultado] = proponerMatches([mov], [pFueraDeVentana]);
    expect(resultado.clasificacion).toBe("sin_match");
  });
});

describe("proponerMatchesCobros — cuotas y ventas de la tienda juntas", () => {
  const mov = (importe: number, descripcion: string, fecha = new Date("2026-07-02")): MovimientoConciliable => ({
    id: "mov-1",
    fecha,
    importe,
    descripcion,
  });

  const cuota = (id: string, importe: number, ref: string | null, fecha = new Date("2026-07-02")): CobroConciliable => ({
    tipo: "CUOTA",
    id,
    importe,
    ref_externa: ref,
    fecha,
  });

  const pedido = (id: string, importe: number, ref: string | null, fecha = new Date("2026-07-02")): CobroConciliable => ({
    tipo: "PEDIDO",
    id,
    importe,
    ref_externa: ref,
    fecha,
  });

  it("matchea un pedido por su código EI- igual que una cuota", () => {
    const [r] = proponerMatchesCobros(
      [mov(80000, "TRANSFERENCIA EI-ABCDEF123456 RECIBIDA")],
      [pedido("ped-1", 80000, "EI-ABCDEF123456")],
    );
    expect(r.clasificacion).toBe("confiable");
    expect(r.motivo).toBe("ref_externa");
    expect(r.cobro).toEqual({ tipo: "PEDIDO", id: "ped-1", importe: 80000 });
  });

  it("el tipo viaja con el candidato: el que acredita sabe contra qué tabla escribir", () => {
    const [r] = proponerMatchesCobros(
      [mov(15000, "Transferencia sin referencia")],
      [cuota("pago-1", 15000, null)],
    );
    expect(r.cobro?.tipo).toBe("CUOTA");
  });

  it("una cuota y un pedido del mismo importe en la ventana dan AMBIGUO, no un match a ciegas", () => {
    // Es el caso peligroso: acreditar el pedido cuando era la cuota (o al revés)
    // descontaría stock que nadie compró. Que decida el tesorero.
    const [r] = proponerMatchesCobros(
      [mov(15000, "Transferencia recibida")],
      [cuota("pago-1", 15000, null), pedido("ped-1", 15000, null)],
    );
    expect(r.clasificacion).toBe("ambiguo");
    expect(r.cobro).toBeNull();
    expect(r.candidatos.map((c) => c.tipo).sort()).toEqual(["CUOTA", "PEDIDO"]);
  });

  it("la referencia gana sobre el importe: desempata el caso ambiguo", () => {
    const [r] = proponerMatchesCobros(
      [mov(15000, "TRANSF EI-111111111111")],
      [cuota("pago-1", 15000, null), pedido("ped-1", 15000, "EI-111111111111")],
    );
    expect(r.clasificacion).toBe("confiable");
    expect(r.cobro).toEqual({ tipo: "PEDIDO", id: "ped-1", importe: 15000 });
  });

  it("ref correcta con importe distinto queda ambiguo también para pedidos", () => {
    const [r] = proponerMatchesCobros(
      [mov(70000, "TRANSF EI-222222222222")],
      [pedido("ped-1", 80000, "EI-222222222222")],
    );
    expect(r.clasificacion).toBe("ambiguo");
    expect(r.motivo).toBe("ref_externa_importe_distinto");
    expect(r.detalle).toContain("80000.00");
  });

  it("respeta la ventana de ±2 días también para los pedidos", () => {
    const [r] = proponerMatchesCobros(
      [mov(80000, "Transferencia recibida", new Date("2026-07-10"))],
      [pedido("ped-1", 80000, null, new Date("2026-07-02"))],
    );
    expect(r.clasificacion).toBe("sin_match");
    expect(r.candidatos).toHaveLength(0);
  });
});

describe("proponerMatches — compatibilidad con el formato de sólo cuotas", () => {
  it("sigue devolviendo candidatos con la forma { pago_id, importe }", () => {
    const mov: MovimientoConciliable = {
      id: "mov-1",
      fecha: new Date("2026-07-02"),
      importe: 12000,
      descripcion: "TRANSF EI-ABCDEF123456",
    };
    const pago: PagoCandidato = {
      id: "pago-ref",
      importe: 12000,
      ref_externa: "EI-ABCDEF123456",
      updated_at: new Date("2026-07-02"),
    };

    const [r] = proponerMatches([mov], [pago]);
    expect(r.pago_id).toBe("pago-ref");
    expect(r.candidatos).toEqual([{ pago_id: "pago-ref", importe: 12000 }]);
  });

  it("no arrastra la propiedad `detalle` cuando no corresponde", () => {
    const mov: MovimientoConciliable = {
      id: "mov-1",
      fecha: new Date("2026-07-02"),
      importe: 999,
      descripcion: "Sin candidatos",
    };
    const [r] = proponerMatches([mov], []);
    expect(r).not.toHaveProperty("detalle");
  });
});
