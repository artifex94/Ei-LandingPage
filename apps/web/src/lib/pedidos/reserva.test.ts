import { describe, expect, it } from "vitest";
import {
  MAX_RENGLONES_PEDIDO,
  MAX_UNIDADES_POR_RENGLON,
  MINUTOS_RESERVA_STOCK,
  calcularVencimientoReserva,
  minutosRestantesReserva,
  normalizarItemsPedido,
  reservaVencida,
} from "./reserva";

const AHORA = new Date("2026-08-09T12:00:00.000Z");

describe("normalizarItemsPedido", () => {
  it("deja pasar un carrito válido", () => {
    const r = normalizarItemsPedido([
      { productoId: "p1", cantidad: 2 },
      { productoId: "p2", cantidad: 1 },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items).toEqual([
      { productoId: "p1", cantidad: 2 },
      { productoId: "p2", cantidad: 1 },
    ]);
  });

  it("AGRUPA el mismo producto repetido en un solo renglón", () => {
    // Sin esto habría DOS reservas sobre la misma fila y `ordenarParaReserva`
    // dejaría de dar un orden total (dos entradas con la misma clave), que es
    // justo lo que evita el deadlock entre pedidos concurrentes.
    const r = normalizarItemsPedido([
      { productoId: "p1", cantidad: 2 },
      { productoId: "p2", cantidad: 1 },
      { productoId: "p1", cantidad: 3 },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.items).toHaveLength(2);
      expect(r.items.find((i) => i.productoId === "p1")?.cantidad).toBe(5);
    }
  });

  it("rechaza un carrito vacío", () => {
    const r = normalizarItemsPedido([]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("vacío");
  });

  it("rechaza cantidades que no son enteros positivos", () => {
    for (const cantidad of [0, -1, 1.5, Number.NaN]) {
      const r = normalizarItemsPedido([{ productoId: "p1", cantidad }]);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("enteros");
    }
  });

  it("rechaza un producto sin id", () => {
    const r = normalizarItemsPedido([{ productoId: "   ", cantidad: 1 }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("inválido");
  });

  it("aplica el tope de unidades por renglón, incluso repartido en varios renglones", () => {
    const r = normalizarItemsPedido([
      { productoId: "p1", cantidad: MAX_UNIDADES_POR_RENGLON },
      { productoId: "p1", cantidad: 1 },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(String(MAX_UNIDADES_POR_RENGLON));
  });

  it("aplica el tope de renglones distintos", () => {
    const carrito = Array.from({ length: MAX_RENGLONES_PEDIDO + 1 }, (_, i) => ({
      productoId: `p${i}`,
      cantidad: 1,
    }));
    const r = normalizarItemsPedido(carrito);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(String(MAX_RENGLONES_PEDIDO));
  });

  it("justo en el tope pasa", () => {
    const carrito = Array.from({ length: MAX_RENGLONES_PEDIDO }, (_, i) => ({
      productoId: `p${i}`,
      cantidad: MAX_UNIDADES_POR_RENGLON,
    }));
    expect(normalizarItemsPedido(carrito).ok).toBe(true);
  });
});

describe("calcularVencimientoReserva", () => {
  it("suma los minutos pedidos", () => {
    const vence = calcularVencimientoReserva(AHORA, 60);
    expect(vence.toISOString()).toBe("2026-08-09T13:00:00.000Z");
  });

  it("usa el default cuando no le pasan minutos", () => {
    const vence = calcularVencimientoReserva(AHORA);
    expect(vence.getTime() - AHORA.getTime()).toBe(MINUTOS_RESERVA_STOCK * 60_000);
  });

  it("SANEA un parámetro roto en vez de vencer la reserva al instante", () => {
    // MINUTOS_RESERVA_STOCK es editable desde la UI: un 0 o un texto que parsea
    // a NaN dejaría cada pedido nuevo vencido de entrada y el barrido cancelaría
    // compras legítimas.
    for (const minutos of [0, -30, Number.NaN, Number.POSITIVE_INFINITY]) {
      const vence = calcularVencimientoReserva(AHORA, minutos);
      expect(vence.getTime()).toBe(AHORA.getTime() + MINUTOS_RESERVA_STOCK * 60_000);
    }
  });

  it("trunca los minutos fraccionarios", () => {
    const vence = calcularVencimientoReserva(AHORA, 10.9);
    expect(vence.getTime() - AHORA.getTime()).toBe(10 * 60_000);
  });
});

describe("reservaVencida", () => {
  it("es true cuando la expiración ya pasó", () => {
    expect(reservaVencida(new Date("2026-08-09T11:59:00.000Z"), AHORA)).toBe(true);
  });

  it("es false cuando todavía falta", () => {
    expect(reservaVencida(new Date("2026-08-09T12:01:00.000Z"), AHORA)).toBe(false);
  });

  it("el instante exacto ya cuenta como vencida", () => {
    expect(reservaVencida(new Date(AHORA), AHORA)).toBe(true);
  });

  it("null NO es vencida: un pedido sin expiración es uno que ya no reserva nada", () => {
    // Tratarlo como vencido haría que el barrido intente devolver unidades que
    // nunca estuvieron apartadas.
    expect(reservaVencida(null, AHORA)).toBe(false);
  });

  it("acepta la fecha como string ISO (lo que viaja al cliente)", () => {
    expect(reservaVencida("2026-08-09T11:00:00.000Z", AHORA)).toBe(true);
    expect(reservaVencida("2026-08-09T13:00:00.000Z", AHORA)).toBe(false);
  });

  it("una fecha ilegible no vence nada (fail-safe: no se libera stock por un dato roto)", () => {
    expect(reservaVencida("no es una fecha", AHORA)).toBe(false);
  });
});

describe("minutosRestantesReserva", () => {
  it("redondea hacia arriba para no apurar al cliente de más", () => {
    // Faltan 40 segundos: mostrar "0 min" mentiría sobre el tiempo que queda.
    expect(minutosRestantesReserva("2026-08-09T12:00:40.000Z", AHORA)).toBe(1);
  });

  it("devuelve los minutos que faltan", () => {
    expect(minutosRestantesReserva("2026-08-09T12:45:00.000Z", AHORA)).toBe(45);
  });

  it("devuelve 0 cuando ya venció", () => {
    expect(minutosRestantesReserva("2026-08-09T11:00:00.000Z", AHORA)).toBe(0);
  });

  it("devuelve null si el pedido no reserva nada", () => {
    expect(minutosRestantesReserva(null, AHORA)).toBeNull();
  });
});
