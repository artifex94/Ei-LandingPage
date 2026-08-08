import { describe, expect, it } from "vitest";
import {
  ACCION_FALTANTE_OT_CONCILIADO,
  ACCION_FALTANTE_OT_CUBIERTO,
  ACCION_STOCK_INSUFICIENTE_OT,
} from "./ot-consumo-stock";
import { faltantesAbiertos, type FilaAuditFaltante } from "./ot-faltantes-stock";

const fila = (
  productoId: string,
  detalle: Record<string, unknown> | null,
  creadoEl: string,
  accion = ACCION_STOCK_INSUFICIENTE_OT,
  quien = "Ariel",
): FilaAuditFaltante => ({
  accion,
  entidad_id: productoId,
  admin_nombre: quien,
  detalle: detalle === null ? null : JSON.stringify(detalle),
  created_at: new Date(creadoEl),
});

const faltanteDe = (numero: number, faltante: number, extra: Record<string, unknown> = {}) => ({
  ot_id: `ot-${numero}`,
  ot_numero: numero,
  material: "Sensor PIR",
  sku: "SENS-PIR-01",
  nombre: "Sensor PIR",
  esperado: faltante + 1,
  descontado: 1,
  faltante,
  ...extra,
});

describe("faltantesAbiertos", () => {
  it("sin filas no hay faltantes", () => {
    expect(faltantesAbiertos([])).toEqual([]);
  });

  it("ignora acciones que no son faltantes de OT", () => {
    expect(
      faltantesAbiertos([fila("p1", { faltante: 3 }, "2026-08-09T10:00:00Z", "STOCK_AJUSTE")]),
    ).toEqual([]);
  });

  it("expone el hueco con su producto y su OT", () => {
    const [f] = faltantesAbiertos([fila("p1", faltanteDe(120, 3), "2026-08-09T10:00:00Z")]);
    expect(f.productoId).toBe("p1");
    expect(f.sku).toBe("SENS-PIR-01");
    expect(f.faltante).toBe(3);
    expect(f.detectadoPor).toBe("Ariel");
    expect(f.ordenes).toEqual([
      {
        otId: "ot-120",
        otNumero: 120,
        material: "Sensor PIR",
        faltante: 3,
        bloqueo: null,
        ocurridoEl: "2026-08-09T10:00:00.000Z",
      },
    ]);
  });

  it("una segunda conciliación de la MISMA OT no duplica el hueco", () => {
    // `conciliarStockDeOT` escribe el saldo VIGENTE de la OT, no un incremento:
    // dos corridas sin que entre mercadería dicen las dos 3 y en el estante
    // faltan 3, no 6. Ese número es el que decide el ajuste de inventario.
    const abiertos = faltantesAbiertos([
      fila("p1", faltanteDe(100, 3), "2026-08-09T10:00:00Z"),
      fila("p1", faltanteDe(100, 3), "2026-08-09T10:05:00Z"),
    ]);
    expect(abiertos).toHaveLength(1);
    expect(abiertos[0].faltante).toBe(3);
    expect(abiertos[0].ordenes).toHaveLength(1);
    expect(abiertos[0].ordenes[0].ocurridoEl).toBe("2026-08-09T10:05:00.000Z");
  });

  it("de la misma OT gana la fila más reciente, aunque el hueco haya crecido", () => {
    const abiertos = faltantesAbiertos([
      fila("p1", faltanteDe(100, 3), "2026-08-09T10:00:00Z"),
      fila("p1", faltanteDe(100, 5), "2026-08-09T11:00:00Z"),
    ]);
    expect(abiertos[0].faltante).toBe(5);
  });

  it("dos OT distintas del mismo producto SÍ suman", () => {
    const abiertos = faltantesAbiertos([
      fila("p1", faltanteDe(100, 3), "2026-08-09T10:00:00Z"),
      fila("p1", faltanteDe(101, 2), "2026-08-09T11:00:00Z"),
    ]);
    expect(abiertos[0].faltante).toBe(5);
    expect(abiertos[0].ordenes).toHaveLength(2);
  });

  it("una fila de CUBIERTO posterior cierra el hueco de esa OT", () => {
    // Entró mercadería o el técnico quitó la línea de más: la OT ya no debe nada.
    expect(
      faltantesAbiertos([
        fila("p1", faltanteDe(100, 3), "2026-08-09T10:00:00Z"),
        fila("p1", { ot_id: "ot-100", ot_numero: 100 }, "2026-08-09T12:00:00Z", ACCION_FALTANTE_OT_CUBIERTO),
      ]),
    ).toEqual([]);
  });

  it("el CUBIERTO de una OT no toca el faltante de otra", () => {
    const abiertos = faltantesAbiertos([
      fila("p1", faltanteDe(100, 3), "2026-08-09T10:00:00Z"),
      fila("p1", faltanteDe(101, 2), "2026-08-09T10:30:00Z"),
      fila("p1", { ot_id: "ot-100", ot_numero: 100 }, "2026-08-09T12:00:00Z", ACCION_FALTANTE_OT_CUBIERTO),
    ]);
    expect(abiertos[0].faltante).toBe(2);
    expect(abiertos[0].ordenes.map((o) => o.otNumero)).toEqual([101]);
  });

  it("un faltante POSTERIOR al cubierto vuelve a abrir la OT", () => {
    const abiertos = faltantesAbiertos([
      fila("p1", { ot_id: "ot-100", ot_numero: 100 }, "2026-08-09T10:00:00Z", ACCION_FALTANTE_OT_CUBIERTO),
      fila("p1", faltanteDe(100, 4), "2026-08-09T12:00:00Z"),
    ]);
    expect(abiertos[0].faltante).toBe(4);
  });

  it("expone el motivo del bloqueo cuando el depósito rechazó el movimiento", () => {
    const [f] = faltantesAbiertos([
      fila(
        "p1",
        faltanteDe(100, 2, { bloqueo: "Sensor PIR es un kit que se arma con sus componentes." }),
        "2026-08-09T10:00:00Z",
      ),
    ]);
    expect(f.ordenes[0].bloqueo).toBe("Sensor PIR es un kit que se arma con sus componentes.");
  });

  it("agrupa por PRODUCTO y suma las unidades de todas sus OT", () => {
    // Lo que se concilia es el inventario de un SKU, no cada visita.
    const abiertos = faltantesAbiertos([
      fila("p1", faltanteDe(120, 3), "2026-08-09T10:00:00Z"),
      fila("p1", faltanteDe(121, 2), "2026-08-09T12:00:00Z"),
    ]);
    expect(abiertos).toHaveLength(1);
    expect(abiertos[0].faltante).toBe(5);
    expect(abiertos[0].ordenes.map((o) => o.otNumero)).toEqual([121, 120]);
  });

  it("el más reciente manda para la fecha y el detector", () => {
    const [f] = faltantesAbiertos([
      fila("p1", faltanteDe(120, 1), "2026-08-09T10:00:00Z", ACCION_STOCK_INSUFICIENTE_OT, "Ariel"),
      fila("p1", faltanteDe(121, 1), "2026-08-09T18:00:00Z", ACCION_STOCK_INSUFICIENTE_OT, "Rami"),
    ]);
    expect(f.ultimoEl).toBe("2026-08-09T18:00:00.000Z");
    expect(f.detectadoPor).toBe("Rami");
  });

  it("una conciliación POSTERIOR cierra el faltante", () => {
    expect(
      faltantesAbiertos([
        fila("p1", faltanteDe(120, 3), "2026-08-09T10:00:00Z"),
        fila("p1", null, "2026-08-09T11:00:00Z", ACCION_FALTANTE_OT_CONCILIADO),
      ]),
    ).toEqual([]);
  });

  it("una conciliación ANTERIOR no tapa un faltante nuevo", () => {
    const abiertos = faltantesAbiertos([
      fila("p1", null, "2026-08-09T09:00:00Z", ACCION_FALTANTE_OT_CONCILIADO),
      fila("p1", faltanteDe(121, 4), "2026-08-09T10:00:00Z"),
    ]);
    expect(abiertos).toHaveLength(1);
    expect(abiertos[0].faltante).toBe(4);
  });

  it("la conciliación cierra sólo el producto conciliado", () => {
    const abiertos = faltantesAbiertos([
      fila("p1", faltanteDe(120, 3), "2026-08-09T10:00:00Z"),
      fila("p2", faltanteDe(120, 1, { sku: "CAM-01", nombre: "Cámara" }), "2026-08-09T10:00:00Z"),
      fila("p1", null, "2026-08-09T11:00:00Z", ACCION_FALTANTE_OT_CONCILIADO),
    ]);
    expect(abiertos.map((f) => f.productoId)).toEqual(["p2"]);
  });

  it("ordena por el faltante más reciente primero", () => {
    const abiertos = faltantesAbiertos([
      fila("viejo", faltanteDe(1, 1), "2026-08-01T10:00:00Z"),
      fila("nuevo", faltanteDe(2, 1), "2026-08-09T10:00:00Z"),
    ]);
    expect(abiertos.map((f) => f.productoId)).toEqual(["nuevo", "viejo"]);
  });

  it("acepta las filas en cualquier orden de entrada", () => {
    const desordenado = faltantesAbiertos([
      fila("p1", faltanteDe(121, 2), "2026-08-09T12:00:00Z"),
      fila("p1", faltanteDe(120, 3), "2026-08-09T10:00:00Z"),
    ]);
    expect(desordenado[0].faltante).toBe(5);
    expect(desordenado[0].ultimoEl).toBe("2026-08-09T12:00:00.000Z");
  });

  it("un detalle ilegible NO esconde el faltante", () => {
    // El hueco en el estante existe aunque el payload se haya roto.
    const [f] = faltantesAbiertos([
      { ...fila("p1", null, "2026-08-09T10:00:00Z"), detalle: "{ esto no es json" },
    ]);
    expect(f.productoId).toBe("p1");
    expect(f.faltante).toBe(0);
    expect(f.sku).toBe("—");
    expect(f.nombre).toBe("Producto sin identificar");
  });

  it("tolera campos ausentes o del tipo equivocado en el detalle", () => {
    const [f] = faltantesAbiertos([
      fila("p1", { faltante: "tres", ot_numero: "120", sku: 42 }, "2026-08-09T10:00:00Z"),
    ]);
    expect(f.faltante).toBe(0);
    expect(f.sku).toBe("—");
    expect(f.ordenes[0].otNumero).toBeNull();
  });

  it("acepta fechas en string ISO además de Date", () => {
    const [f] = faltantesAbiertos([
      { ...fila("p1", faltanteDe(120, 2), "2026-08-09T10:00:00Z"), created_at: "2026-08-09T10:00:00Z" },
    ]);
    expect(f.ultimoEl).toBe("2026-08-09T10:00:00.000Z");
  });
});
