import { describe, expect, it } from "vitest";
import {
  ACCION_INCIDENTE_RESUELTO,
  incidentesAbiertos,
  type FilaAuditIncidente,
} from "./incidentes-pago";

function fila(
  accion: string,
  entidad_id: string,
  created_at: string,
  extra: Partial<FilaAuditIncidente> = {},
): FilaAuditIncidente {
  return {
    accion,
    entidad_id,
    admin_nombre: "Webhook Mercado Pago",
    detalle: null,
    created_at,
    ...extra,
  };
}

describe("incidentesAbiertos", () => {
  it("devuelve el incidente de un pedido que nadie revisó", () => {
    const r = incidentesAbiertos([
      fila("PEDIDO_PAGO_HUERFANO", "ped-1", "2026-08-07T10:00:00.000Z"),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].pedidoId).toBe("ped-1");
    expect(r[0].etiqueta).toContain("cancelado");
  });

  it("ignora acciones de auditoría que no son incidentes de cobro", () => {
    expect(incidentesAbiertos([fila("PEDIDO_ACREDITADO", "ped-1", "2026-08-07T10:00:00.000Z")]))
      .toEqual([]);
  });

  it("cierra el incidente cuando hay una resolución POSTERIOR", () => {
    const r = incidentesAbiertos([
      fila("PEDIDO_MONTO_DISCREPANTE", "ped-1", "2026-08-07T10:00:00.000Z"),
      fila(ACCION_INCIDENTE_RESUELTO, "ped-1", "2026-08-07T11:00:00.000Z"),
    ]);
    expect(r).toEqual([]);
  });

  it("NO lo cierra si la resolución es anterior — es un incidente nuevo", () => {
    const r = incidentesAbiertos([
      fila(ACCION_INCIDENTE_RESUELTO, "ped-1", "2026-08-07T10:00:00.000Z"),
      fila("PEDIDO_ACREDITACION_FALLIDA", "ped-1", "2026-08-07T12:00:00.000Z"),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].accion).toBe("PEDIDO_ACREDITACION_FALLIDA");
  });

  it("colapsa varios incidentes del mismo pedido en el más reciente", () => {
    const r = incidentesAbiertos([
      fila("PEDIDO_ACREDITACION_FALLIDA", "ped-1", "2026-08-07T10:00:00.000Z"),
      fila("PEDIDO_PAGO_HUERFANO", "ped-1", "2026-08-07T13:00:00.000Z"),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].accion).toBe("PEDIDO_PAGO_HUERFANO");
  });

  it("ordena de más nuevo a más viejo y no mezcla pedidos", () => {
    const r = incidentesAbiertos([
      fila("PEDIDO_PAGO_HUERFANO", "ped-viejo", "2026-08-01T10:00:00.000Z"),
      fila("PEDIDO_MONTO_DISCREPANTE", "ped-nuevo", "2026-08-07T10:00:00.000Z"),
    ]);
    expect(r.map((i) => i.pedidoId)).toEqual(["ped-nuevo", "ped-viejo"]);
  });

  it("parsea el detalle del audit y sobrevive a un JSON roto", () => {
    const [bueno, roto] = incidentesAbiertos([
      fila("PEDIDO_MONTO_DISCREPANTE", "ped-ok", "2026-08-07T12:00:00.000Z", {
        detalle: JSON.stringify({ montoInformado: 2000, totalEsperado: 200000 }),
      }),
      fila("PEDIDO_MONTO_DISCREPANTE", "ped-roto", "2026-08-07T11:00:00.000Z", {
        detalle: "{no es json",
      }),
    ]);
    expect(bueno.detalle.montoInformado).toBe(2000);
    expect(roto.detalle).toEqual({});
  });
});
