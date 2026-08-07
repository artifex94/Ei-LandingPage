import { describe, it, expect } from "vitest";
import {
  parsearReferenciaExterna,
  refCuotas,
  refPedido,
  refExternaAcreditada,
  refBaseDePasarela,
} from "./referencia-externa";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";

describe("parsearReferenciaExterna", () => {
  it("un UUID solo → CUOTAS con un pagoId", () => {
    expect(parsearReferenciaExterna(U1)).toEqual({ tipo: "CUOTAS", pagoIds: [U1] });
  });

  it("lista de UUIDs separados por coma (con espacios) → CUOTAS", () => {
    expect(parsearReferenciaExterna(`${U1}, ${U2},${U3}`)).toEqual({
      tipo: "CUOTAS",
      pagoIds: [U1, U2, U3],
    });
  });

  it("PED:uuid → PEDIDO", () => {
    expect(parsearReferenciaExterna(`PED:${U1}`)).toEqual({ tipo: "PEDIDO", pedidoId: U1 });
  });

  it("PED: con algo que no es UUID → DESCONOCIDA", () => {
    expect(parsearReferenciaExterna("PED:factura-99")).toEqual({
      tipo: "DESCONOCIDA",
      raw: "PED:factura-99",
    });
  });

  it("basura arbitraria → DESCONOCIDA con el raw original", () => {
    expect(parsearReferenciaExterna("mp-checkout-123")).toEqual({
      tipo: "DESCONOCIDA",
      raw: "mp-checkout-123",
    });
  });

  it("string vacío → DESCONOCIDA", () => {
    expect(parsearReferenciaExterna("")).toEqual({ tipo: "DESCONOCIDA", raw: "" });
  });

  it("un UUID inválido en la lista invalida TODA la referencia → DESCONOCIDA", () => {
    const raw = `${U1},no-es-uuid,${U2}`;
    expect(parsearReferenciaExterna(raw)).toEqual({ tipo: "DESCONOCIDA", raw });
  });

  it("coma colgante deja un segmento vacío → DESCONOCIDA (refCuotas nunca la genera)", () => {
    const raw = `${U1},${U2},`;
    expect(parsearReferenciaExterna(raw)).toEqual({ tipo: "DESCONOCIDA", raw });
  });

  it("roundtrip con los builders: refCuotas y refPedido se parsean de vuelta", () => {
    expect(parsearReferenciaExterna(refCuotas([U1, U2]))).toEqual({
      tipo: "CUOTAS",
      pagoIds: [U1, U2],
    });
    expect(parsearReferenciaExterna(refCuotas([U1]))).toEqual({ tipo: "CUOTAS", pagoIds: [U1] });
    expect(parsearReferenciaExterna(refPedido(U3))).toEqual({ tipo: "PEDIDO", pedidoId: U3 });
  });
});

describe("refExternaAcreditada", () => {
  it("bulk: agrega sufijo determinístico con los primeros 8 chars del pagoId", () => {
    expect(refExternaAcreditada("987654321", U1, true)).toBe("987654321:11111111");
    // Determinístico: la misma entrada produce siempre la misma salida (idempotencia entre reintentos).
    expect(refExternaAcreditada("987654321", U1, true)).toBe(refExternaAcreditada("987654321", U1, true));
  });

  it("bulk: pagos distintos del mismo cobro producen refs distintas (no chocan el unique)", () => {
    expect(refExternaAcreditada("987654321", U1, true)).not.toBe(refExternaAcreditada("987654321", U2, true));
  });

  it("single: devuelve la ref de pasarela sin sufijo (compat con datos existentes)", () => {
    expect(refExternaAcreditada("987654321", U1, false)).toBe("987654321");
  });
});

describe("refBaseDePasarela", () => {
  it("con sufijo: extrae la parte previa al ':'", () => {
    expect(refBaseDePasarela("987654321:11111111")).toBe("987654321");
  });

  it("sin sufijo (formato viejo): devuelve el valor tal cual", () => {
    expect(refBaseDePasarela("987654321")).toBe("987654321");
    expect(refBaseDePasarela("EI-ABCDEF123456")).toBe("EI-ABCDEF123456");
  });

  it("es inversa de refExternaAcreditada para ambos formatos", () => {
    expect(refBaseDePasarela(refExternaAcreditada("555", U1, true))).toBe("555");
    expect(refBaseDePasarela(refExternaAcreditada("555", U1, false))).toBe("555");
  });
});
