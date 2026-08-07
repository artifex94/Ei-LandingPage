import { describe, expect, it } from "vitest";
import {
  MAX_UNIDADES,
  disponible,
  estaDisponible,
  necesitaReposicion,
  nivelStock,
  ordenarParaReserva,
  resolverConteoStock,
  totalPedido,
  validarAjusteStock,
  validarDevolucion,
  validarSalidaReservada,
} from "./stock";

describe("disponible", () => {
  it("resta lo reservado al stock físico", () => {
    expect(disponible({ stock: 10, stock_reservado: 3 })).toBe(7);
  });

  it("con stock 0 devuelve 0", () => {
    expect(disponible({ stock: 0, stock_reservado: 0 })).toBe(0);
  });

  it("con todo reservado devuelve 0 aunque el depósito esté lleno", () => {
    expect(disponible({ stock: 8, stock_reservado: 8 })).toBe(0);
  });

  it("nunca devuelve negativo aunque el invariante esté roto en la base", () => {
    expect(disponible({ stock: 2, stock_reservado: 5 })).toBe(0);
  });

  it("sin reservas el disponible es todo el stock", () => {
    expect(disponible({ stock: 4, stock_reservado: 0 })).toBe(4);
  });
});

describe("estaDisponible", () => {
  it("por defecto pregunta por una unidad", () => {
    expect(estaDisponible({ stock: 1, stock_reservado: 0 })).toBe(true);
    expect(estaDisponible({ stock: 1, stock_reservado: 1 })).toBe(false);
  });

  it("alcanza cuando el disponible iguala a la cantidad pedida", () => {
    expect(estaDisponible({ stock: 5, stock_reservado: 2 }, 3)).toBe(true);
  });

  it("no alcanza cuando la cantidad supera al disponible por una unidad", () => {
    expect(estaDisponible({ stock: 5, stock_reservado: 2 }, 4)).toBe(false);
  });

  it("stock 0 nunca está disponible", () => {
    expect(estaDisponible({ stock: 0, stock_reservado: 0 }, 1)).toBe(false);
  });

  it("cantidad cero o negativa es false: no es una venta", () => {
    expect(estaDisponible({ stock: 10, stock_reservado: 0 }, 0)).toBe(false);
    expect(estaDisponible({ stock: 10, stock_reservado: 0 }, -2)).toBe(false);
  });

  it("cantidad con decimales es false: los productos se cuentan de a uno", () => {
    expect(estaDisponible({ stock: 10, stock_reservado: 0 }, 1.5)).toBe(false);
  });
});

describe("necesitaReposicion", () => {
  it("pide reposición cuando el stock cae al mínimo", () => {
    expect(necesitaReposicion({ stock: 3, stock_minimo: 3 })).toBe(true);
  });

  it("pide reposición cuando el stock quedó por debajo del mínimo", () => {
    expect(necesitaReposicion({ stock: 1, stock_minimo: 3 })).toBe(true);
  });

  it("no pide reposición con stock por encima del mínimo", () => {
    expect(necesitaReposicion({ stock: 4, stock_minimo: 3 })).toBe(false);
  });

  it("sin mínimo cargado sólo avisa cuando no queda nada", () => {
    expect(necesitaReposicion({ stock: 1, stock_minimo: 0 })).toBe(false);
    expect(necesitaReposicion({ stock: 0, stock_minimo: 0 })).toBe(true);
  });

  it("mira el stock físico, no el disponible: lo reservado no dispara la compra", () => {
    // 10 en el depósito, todas prometidas: hay que entregarlas, no reponerlas.
    expect(necesitaReposicion({ stock: 10, stock_minimo: 2 })).toBe(false);
  });
});

describe("nivelStock", () => {
  it("SIN_STOCK cuando no queda nada para vender", () => {
    expect(nivelStock({ stock: 0, stock_reservado: 0, stock_minimo: 2 })).toBe("SIN_STOCK");
  });

  it("SIN_STOCK cuando todo está reservado, aunque el depósito esté lleno", () => {
    expect(nivelStock({ stock: 10, stock_reservado: 10, stock_minimo: 2 })).toBe("SIN_STOCK");
  });

  it("BAJO cuando hay para vender pero el físico tocó el mínimo", () => {
    expect(nivelStock({ stock: 2, stock_reservado: 0, stock_minimo: 2 })).toBe("BAJO");
  });

  it("NORMAL cuando hay margen sobre el mínimo", () => {
    expect(nivelStock({ stock: 9, stock_reservado: 1, stock_minimo: 3 })).toBe("NORMAL");
  });

  it("sin mínimo cargado, cualquier unidad libre es NORMAL", () => {
    expect(nivelStock({ stock: 1, stock_reservado: 0, stock_minimo: 0 })).toBe("NORMAL");
  });

  it("SIN_STOCK gana sobre BAJO cuando coinciden", () => {
    expect(nivelStock({ stock: 0, stock_reservado: 0, stock_minimo: 5 })).toBe("SIN_STOCK");
  });
});

describe("totalPedido", () => {
  it("lista vacía suma 0", () => {
    expect(totalPedido([])).toBe(0);
  });

  it("multiplica cantidad por precio y suma los renglones", () => {
    expect(
      totalPedido([
        { cantidad: 2, precio_unit: 15000 },
        { cantidad: 1, precio_unit: 42500 },
      ]),
    ).toBe(72500);
  });

  it("un solo renglón de una unidad devuelve el precio", () => {
    expect(totalPedido([{ cantidad: 1, precio_unit: 9999.99 }])).toBe(9999.99);
  });

  it("redondea a dos decimales y no arrastra basura de punto flotante", () => {
    expect(totalPedido([
      { cantidad: 3, precio_unit: 0.1 },
      { cantidad: 1, precio_unit: 0.2 },
    ])).toBe(0.5);
  });

  it("precio 0 (producto promocional) no rompe el total", () => {
    expect(totalPedido([
      { cantidad: 5, precio_unit: 0 },
      { cantidad: 1, precio_unit: 1000 },
    ])).toBe(1000);
  });
});

describe("ordenarParaReserva", () => {
  it("ordena por producto_id de forma ascendente", () => {
    const items = [{ producto_id: "c" }, { producto_id: "a" }, { producto_id: "b" }];
    expect(ordenarParaReserva(items).map((i) => i.producto_id)).toEqual(["a", "b", "c"]);
  });

  it("dos pedidos con los mismos productos en distinto orden terminan igual", () => {
    const pedidoA = [{ producto_id: "uuid-camara" }, { producto_id: "uuid-sensor" }];
    const pedidoB = [{ producto_id: "uuid-sensor" }, { producto_id: "uuid-camara" }];
    expect(ordenarParaReserva(pedidoA)).toEqual(ordenarParaReserva(pedidoB));
  });

  it("no muta el array de entrada", () => {
    const items = [{ producto_id: "z" }, { producto_id: "a" }];
    ordenarParaReserva(items);
    expect(items.map((i) => i.producto_id)).toEqual(["z", "a"]);
  });

  it("conserva los demás campos del renglón", () => {
    const items = [
      { producto_id: "b", cantidad: 2 },
      { producto_id: "a", cantidad: 7 },
    ];
    expect(ordenarParaReserva(items)).toEqual([
      { producto_id: "a", cantidad: 7 },
      { producto_id: "b", cantidad: 2 },
    ]);
  });

  it("lista vacía devuelve lista vacía", () => {
    expect(ordenarParaReserva([])).toEqual([]);
  });

  it("un solo renglón queda igual", () => {
    expect(ordenarParaReserva([{ producto_id: "x" }])).toEqual([{ producto_id: "x" }]);
  });
});

describe("validarAjusteStock", () => {
  it("acepta un ingreso sobre stock existente", () => {
    expect(validarAjusteStock({ stock: 5, stock_reservado: 2 }, 10)).toEqual({ ok: true });
  });

  it("acepta un ingreso sobre stock 0", () => {
    expect(validarAjusteStock({ stock: 0, stock_reservado: 0 }, 3)).toEqual({ ok: true });
  });

  it("acepta una salida que deja el stock justo en lo reservado", () => {
    expect(validarAjusteStock({ stock: 5, stock_reservado: 2 }, -3)).toEqual({ ok: true });
  });

  it("acepta una salida que deja el stock exactamente en 0 sin reservas", () => {
    expect(validarAjusteStock({ stock: 4, stock_reservado: 0 }, -4)).toEqual({ ok: true });
  });

  it("rechaza dejar el stock negativo", () => {
    const r = validarAjusteStock({ stock: 2, stock_reservado: 0 }, -3);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain("en el depósito hay 2");
  });

  it("rechaza dejar el stock por debajo de lo ya reservado", () => {
    const r = validarAjusteStock({ stock: 5, stock_reservado: 4 }, -2);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain("4 reservadas");
  });

  it("rechaza sacar cuando todo está reservado", () => {
    expect(validarAjusteStock({ stock: 3, stock_reservado: 3 }, -1).ok).toBe(false);
  });

  it("rechaza el delta cero: escribiría un movimiento que no mueve nada", () => {
    const r = validarAjusteStock({ stock: 5, stock_reservado: 0 }, 0);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain("no puede ser cero");
  });

  it("rechaza un delta con decimales", () => {
    const r = validarAjusteStock({ stock: 5, stock_reservado: 0 }, 1.5);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain("entero");
  });

  it("rechaza un delta no numérico (NaN de un input vacío)", () => {
    expect(validarAjusteStock({ stock: 5, stock_reservado: 0 }, Number.NaN).ok).toBe(false);
  });
});

describe("resolverConteoStock", () => {
  it("contar menos de lo cargado pide sacar la diferencia", () => {
    expect(resolverConteoStock(10, 7)).toEqual({ tipo: "MOVER", delta: -3 });
  });

  it("contar más de lo cargado pide sumar la diferencia", () => {
    expect(resolverConteoStock(10, 14)).toEqual({ tipo: "MOVER", delta: 4 });
  });

  it("contar lo mismo no mueve nada", () => {
    expect(resolverConteoStock(10, 10)).toEqual({ tipo: "SIN_CAMBIO" });
  });

  it("contar cero sobre un depósito con stock lo vacía", () => {
    expect(resolverConteoStock(3, 0)).toEqual({ tipo: "MOVER", delta: -3 });
  });

  it("el delta sale del número VISTO, no de una lectura nueva", () => {
    // Dos conteos concurrentes de 7: los dos calculan -3 contra el 10 que vieron.
    // Que la base sea la misma es lo que deja al UPDATE condicional detectar al
    // segundo (exige stock = 10 y ya vale 7) en vez de restar 3 otra vez.
    expect(resolverConteoStock(10, 7)).toEqual({ tipo: "MOVER", delta: -3 });
    expect(resolverConteoStock(7, 7)).toEqual({ tipo: "SIN_CAMBIO" });
  });

  it("rechaza un conteo negativo", () => {
    const r = resolverConteoStock(10, -1);
    expect(r.tipo).toBe("INVALIDO");
    expect(r.tipo === "INVALIDO" && r.error).toContain("cero para arriba");
  });

  it("rechaza un conteo con decimales", () => {
    expect(resolverConteoStock(10, 7.5).tipo).toBe("INVALIDO");
  });

  it("rechaza un conteo no numérico (input vacío)", () => {
    expect(resolverConteoStock(10, Number.NaN).tipo).toBe("INVALIDO");
  });

  it("rechaza un conteo por encima del techo", () => {
    expect(resolverConteoStock(0, MAX_UNIDADES).tipo).toBe("MOVER");
    expect(resolverConteoStock(0, MAX_UNIDADES + 1).tipo).toBe("INVALIDO");
  });

  it("rechaza un stock visto inválido: sin base no hay conteo confiable", () => {
    const r = resolverConteoStock(Number.NaN, 7);
    expect(r.tipo).toBe("INVALIDO");
    expect(r.tipo === "INVALIDO" && r.error).toContain("Recargá");
  });
});

describe("validarSalidaReservada", () => {
  it("deja convertir en venta lo que el pedido tenía apartado", () => {
    expect(validarSalidaReservada({ stock: 10, stock_reservado: 3 }, 3)).toEqual({ ok: true });
  });

  it("deja vender parte de lo reservado (varios pedidos sobre el mismo producto)", () => {
    expect(validarSalidaReservada({ stock: 10, stock_reservado: 5 }, 2)).toEqual({ ok: true });
  });

  it("rechaza si la reserva ya no existe: alguien la liberó en el medio", () => {
    // Sin este chequeo, acreditar sacaría del depósito mercadería que ya está
    // ofrecida a otro cliente.
    const r = validarSalidaReservada({ stock: 10, stock_reservado: 1 }, 3);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("reserva");
  });

  it("rechaza si no hay stock físico suficiente aunque el reservado diga que sí", () => {
    const r = validarSalidaReservada({ stock: 2, stock_reservado: 5 }, 3);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("stock físico");
  });

  it("rechaza cantidades que no son enteros positivos", () => {
    for (const cantidad of [0, -2, 1.5]) {
      expect(validarSalidaReservada({ stock: 10, stock_reservado: 10 }, cantidad).ok).toBe(false);
    }
  });
});

describe("validarDevolucion", () => {
  it("acepta una cantidad entera positiva", () => {
    expect(validarDevolucion(3)).toEqual({ ok: true });
  });

  it("rechaza cero, negativos y decimales", () => {
    for (const cantidad of [0, -1, 2.5]) {
      expect(validarDevolucion(cantidad).ok).toBe(false);
    }
  });

  it("rechaza una cantidad por encima del techo de seguridad", () => {
    expect(validarDevolucion(MAX_UNIDADES).ok).toBe(true);
    expect(validarDevolucion(MAX_UNIDADES + 1).ok).toBe(false);
  });
});
