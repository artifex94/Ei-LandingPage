import { describe, expect, it } from "vitest";
import {
  ESTADOS_CON_STOCK_EN_JUEGO,
  ESTADOS_PEDIDO,
  esEstadoFinalPedido,
  esEstadoPedido,
  puedeCancelar,
  puedeTransicionar,
  siguienteAvanceManual,
  tieneReservaViva,
  tieneSalidaFisica,
  tieneStockEnJuego,
  validarAvanceManual,
  validarTransicionPedido,
  type EstadoPedido,
} from "./estado";

describe("esEstadoPedido", () => {
  it("acepta los cinco estados del enum y rechaza cualquier otra cosa", () => {
    for (const estado of ESTADOS_PEDIDO) {
      expect(esEstadoPedido(estado)).toBe(true);
    }
    expect(esEstadoPedido("ENTREGADO")).toBe(false);
    expect(esEstadoPedido("")).toBe(false);
    expect(esEstadoPedido("pendiente_pago")).toBe(false);
  });
});

describe("puedeTransicionar", () => {
  it("recorre el ciclo feliz completo", () => {
    expect(puedeTransicionar("PENDIENTE_PAGO", "PAGADO")).toBe(true);
    expect(puedeTransicionar("PAGADO", "EN_PREPARACION")).toBe(true);
    expect(puedeTransicionar("EN_PREPARACION", "COMPLETADO")).toBe(true);
  });

  it("permite cancelar desde cualquier estado que no sea final", () => {
    expect(puedeTransicionar("PENDIENTE_PAGO", "CANCELADO")).toBe(true);
    expect(puedeTransicionar("PAGADO", "CANCELADO")).toBe(true);
    expect(puedeTransicionar("EN_PREPARACION", "CANCELADO")).toBe(true);
  });

  it("no deja saltear pasos: esperando pago no puede irse a preparación ni a completado", () => {
    expect(puedeTransicionar("PENDIENTE_PAGO", "EN_PREPARACION")).toBe(false);
    expect(puedeTransicionar("PENDIENTE_PAGO", "COMPLETADO")).toBe(false);
    expect(puedeTransicionar("PAGADO", "COMPLETADO")).toBe(false);
  });

  it("no deja volver atrás", () => {
    expect(puedeTransicionar("PAGADO", "PENDIENTE_PAGO")).toBe(false);
    expect(puedeTransicionar("EN_PREPARACION", "PAGADO")).toBe(false);
    expect(puedeTransicionar("COMPLETADO", "EN_PREPARACION")).toBe(false);
  });

  it("COMPLETADO y CANCELADO son finales: no sale nada de ellos", () => {
    for (const destino of ESTADOS_PEDIDO) {
      expect(puedeTransicionar("COMPLETADO", destino)).toBe(false);
      expect(puedeTransicionar("CANCELADO", destino)).toBe(false);
    }
    expect(esEstadoFinalPedido("COMPLETADO")).toBe(true);
    expect(esEstadoFinalPedido("CANCELADO")).toBe(true);
    expect(esEstadoFinalPedido("PAGADO")).toBe(false);
  });
});

describe("validarTransicionPedido", () => {
  it("acepta una transición legal", () => {
    expect(validarTransicionPedido("PAGADO", "EN_PREPARACION")).toEqual({ ok: true });
  });

  it("rechaza quedarse en el mismo estado con un mensaje entendible", () => {
    const r = validarTransicionPedido("PAGADO", "PAGADO");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("ya está pagado");
  });

  it("rechaza salir de un estado final explicando por qué", () => {
    const r = validarTransicionPedido("COMPLETADO", "EN_PREPARACION");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("completado");
  });

  it("rechaza un salto ilegal nombrando los dos estados", () => {
    const r = validarTransicionPedido("PENDIENTE_PAGO", "COMPLETADO");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("esperando pago");
      expect(r.error).toContain("completado");
    }
  });
});

describe("validarAvanceManual", () => {
  it("habilita sólo los dos pasos que da una persona a mano", () => {
    expect(validarAvanceManual("PAGADO", "EN_PREPARACION")).toEqual({ ok: true });
    expect(validarAvanceManual("EN_PREPARACION", "COMPLETADO")).toEqual({ ok: true });
  });

  it("NO deja marcar pagado a mano: el pago es un hecho, no una decisión", () => {
    const r = validarAvanceManual("PENDIENTE_PAGO", "PAGADO");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("Registrar pago");
  });

  it("NO deja cancelar por este camino: la cancelación exige motivo", () => {
    const r = validarAvanceManual("PAGADO", "CANCELADO");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("motivo");
  });

  it("rechaza un avance desde un estado que no tiene siguiente", () => {
    expect(validarAvanceManual("COMPLETADO", "EN_PREPARACION").ok).toBe(false);
    expect(validarAvanceManual("CANCELADO", "COMPLETADO").ok).toBe(false);
  });
});

describe("siguienteAvanceManual", () => {
  it("sugiere el próximo paso del ciclo, o null si no hay", () => {
    expect(siguienteAvanceManual("PAGADO")).toBe("EN_PREPARACION");
    expect(siguienteAvanceManual("EN_PREPARACION")).toBe("COMPLETADO");
    expect(siguienteAvanceManual("PENDIENTE_PAGO")).toBeNull();
    expect(siguienteAvanceManual("COMPLETADO")).toBeNull();
    expect(siguienteAvanceManual("CANCELADO")).toBeNull();
  });
});

describe("tieneReservaViva / tieneSalidaFisica", () => {
  it("sólo PENDIENTE_PAGO tiene mercadería apartada", () => {
    expect(tieneReservaViva("PENDIENTE_PAGO")).toBe(true);
    for (const estado of ESTADOS_PEDIDO.filter((e) => e !== "PENDIENTE_PAGO")) {
      expect(tieneReservaViva(estado)).toBe(false);
    }
  });

  it("PAGADO y EN_PREPARACION ya sacaron la mercadería del depósito", () => {
    expect(tieneSalidaFisica("PAGADO")).toBe(true);
    expect(tieneSalidaFisica("EN_PREPARACION")).toBe(true);
    expect(tieneSalidaFisica("PENDIENTE_PAGO")).toBe(false);
    expect(tieneSalidaFisica("CANCELADO")).toBe(false);
  });

  it("los dos conceptos son excluyentes: ningún estado reserva y descontó a la vez", () => {
    for (const estado of ESTADOS_PEDIDO) {
      expect(tieneReservaViva(estado) && tieneSalidaFisica(estado)).toBe(false);
    }
  });

  it("COMPLETADO no devuelve stock por ninguno de los dos caminos", () => {
    // Es lo que impide que cancelar un pedido entregado sume unidades fantasma
    // al depósito: la devolución de una entrega es un hecho nuevo del depósito.
    expect(tieneReservaViva("COMPLETADO")).toBe(false);
    expect(tieneSalidaFisica("COMPLETADO")).toBe(false);
  });
});

describe("puedeCancelar", () => {
  it("el cliente sólo cancela lo que todavía no pagó", () => {
    expect(puedeCancelar("PENDIENTE_PAGO", "CLIENTE")).toEqual({ ok: true });

    const pagado = puedeCancelar("PAGADO", "CLIENTE");
    expect(pagado.ok).toBe(false);
    if (!pagado.ok) expect(pagado.error).toContain("Escribinos");
  });

  it("el operador cancela cualquier pedido que no esté completado", () => {
    expect(puedeCancelar("PENDIENTE_PAGO", "OPERADOR")).toEqual({ ok: true });
    expect(puedeCancelar("PAGADO", "OPERADOR")).toEqual({ ok: true });
    expect(puedeCancelar("EN_PREPARACION", "OPERADOR")).toEqual({ ok: true });
  });

  it("nadie cancela un pedido entregado: para eso está la devolución en el depósito", () => {
    for (const quien of ["CLIENTE", "OPERADOR"] as const) {
      const r = puedeCancelar("COMPLETADO", quien);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("devolución");
    }
  });

  it("cancelar dos veces avisa que ya estaba cancelado (idempotencia visible)", () => {
    const r = puedeCancelar("CANCELADO", "OPERADOR");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("ya estaba cancelado");
  });
});

describe("cobertura del enum", () => {
  it("toda transición declarada apunta a un estado que existe", () => {
    for (const origen of ESTADOS_PEDIDO) {
      for (const destino of ESTADOS_PEDIDO) {
        // No debe lanzar ni devolver undefined para ninguna combinación.
        expect(typeof puedeTransicionar(origen as EstadoPedido, destino as EstadoPedido)).toBe(
          "boolean",
        );
      }
    }
  });
});

describe("tieneStockEnJuego", () => {
  it("es true mientras el pedido pueda mover stock", () => {
    // Reservado (PENDIENTE_PAGO) o ya salido y devolvible (PAGADO / EN_PREPARACION).
    expect(tieneStockEnJuego("PENDIENTE_PAGO")).toBe(true);
    expect(tieneStockEnJuego("PAGADO")).toBe(true);
    expect(tieneStockEnJuego("EN_PREPARACION")).toBe(true);
  });

  it("es false en los estados que ya no mueven nada", () => {
    // COMPLETADO entregó, CANCELADO devolvió: ninguno vuelve a tocar el depósito.
    expect(tieneStockEnJuego("COMPLETADO")).toBe(false);
    expect(tieneStockEnJuego("CANCELADO")).toBe(false);
  });

  it("es exactamente la unión de reserva viva y salida física", () => {
    for (const estado of ESTADOS_PEDIDO) {
      expect(tieneStockEnJuego(estado)).toBe(
        tieneReservaViva(estado) || tieneSalidaFisica(estado),
      );
    }
  });

  it("ESTADOS_CON_STOCK_EN_JUEGO lista justo esos estados", () => {
    // Es lo que congela la receta de un kit: si la receta cambiara con pedidos
    // en curso, se liberarían cantidades distintas de las apartadas.
    expect([...ESTADOS_CON_STOCK_EN_JUEGO]).toEqual([
      "PENDIENTE_PAGO",
      "PAGADO",
      "EN_PREPARACION",
    ]);
  });
});
