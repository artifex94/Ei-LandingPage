import { describe, expect, it } from "vitest";
import {
  MAX_CANTIDAD_COMPONENTE,
  MAX_UNIDADES,
  disponible,
  disponibleDeKit,
  esVirtual,
  estaDisponible,
  expandirParaStock,
  necesitaReposicion,
  nivelStock,
  ordenarParaReserva,
  resolverConteoStock,
  totalPedido,
  validarAjusteStock,
  validarComponenteKit,
  validarDevolucion,
  validarSalidaReservada,
  validarVinculoMaterial,
  type RecetaKit,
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

// ── Kits ────────────────────────────────────────────────────────────────────

const parte = (cantidad: number, stock: number, reservado = 0) => ({
  cantidad,
  componente: { stock, stock_reservado: reservado },
});

describe("esVirtual", () => {
  it("un producto sin componentes es físico", () => {
    expect(esVirtual({ componentes: [] })).toBe(false);
    expect(esVirtual({ componentes: null })).toBe(false);
    expect(esVirtual({})).toBe(false);
  });

  it("un producto con componentes es virtual", () => {
    expect(esVirtual({ componentes: [parte(1, 5)] })).toBe(true);
  });
});

describe("disponibleDeKit", () => {
  it("el componente más escaso marca el techo", () => {
    // 10 sensores de a 2 → 5 kits; 3 cámaras de a 1 → 3 kits. Gana el 3.
    expect(disponibleDeKit([parte(2, 10), parte(1, 3)])).toBe(3);
  });

  it("redondea para abajo: medio kit no se vende", () => {
    expect(disponibleDeKit([parte(2, 7)])).toBe(3);
  });

  it("un componente sin stock deja el kit en cero", () => {
    expect(disponibleDeKit([parte(1, 8), parte(1, 0)])).toBe(0);
  });

  it("mira el DISPONIBLE del componente, no su stock físico", () => {
    // 10 en el depósito pero 9 reservadas por otros pedidos: alcanza para 1 kit.
    expect(disponibleDeKit([parte(1, 10, 9)])).toBe(1);
  });

  it("un componente con todo reservado deja el kit en cero", () => {
    expect(disponibleDeKit([parte(1, 6, 6)])).toBe(0);
  });

  it("lista vacía es cero: sin receta no hay nada que armar", () => {
    expect(disponibleDeKit([])).toBe(0);
  });

  it("una cantidad de cero NO hace infinito el kit: fail-closed", () => {
    // Dividir por cero daría Infinity y el kit se ofrecería sin límite.
    expect(disponibleDeKit([parte(0, 10)])).toBe(0);
    expect(disponibleDeKit([parte(1, 5), parte(0, 10)])).toBe(0);
  });

  it("una cantidad negativa o con decimales deja el kit sin vender", () => {
    expect(disponibleDeKit([parte(-1, 10)])).toBe(0);
    expect(disponibleDeKit([parte(1.5, 10)])).toBe(0);
  });

  it("un solo componente que alcanza justo para un kit", () => {
    expect(disponibleDeKit([parte(3, 3)])).toBe(1);
    expect(disponibleDeKit([parte(4, 3)])).toBe(0);
  });
});

describe("disponible con kits", () => {
  it("sin componentes se comporta EXACTAMENTE como antes", () => {
    expect(disponible({ stock: 10, stock_reservado: 3 })).toBe(7);
    expect(disponible({ stock: 10, stock_reservado: 3, componentes: [] })).toBe(7);
    expect(disponible({ stock: 10, stock_reservado: 3, componentes: null })).toBe(7);
  });

  it("con componentes ignora el stock propio y calcula desde las partes", () => {
    // El stock propio de un kit virtual es 0 por invariante; aunque estuviera
    // sucio, la disponibilidad sale de los componentes.
    expect(
      disponible({ stock: 99, stock_reservado: 0, componentes: [parte(2, 10), parte(1, 3)] }),
    ).toBe(3);
  });

  it("estaDisponible usa la disponibilidad del kit", () => {
    const kit = { stock: 0, stock_reservado: 0, componentes: [parte(2, 10)] };
    expect(estaDisponible(kit, 5)).toBe(true);
    expect(estaDisponible(kit, 6)).toBe(false);
  });
});

describe("nivelStock con kits", () => {
  it("un kit que se puede armar es NORMAL aunque su stock propio sea 0", () => {
    // Sin esta regla todo kit figuraría con faltante para siempre: no se repone
    // un kit, se reponen sus partes.
    expect(
      nivelStock({ stock: 0, stock_reservado: 0, stock_minimo: 5, componentes: [parte(1, 9)] }),
    ).toBe("NORMAL");
  });

  it("un kit que no se puede armar es SIN_STOCK", () => {
    expect(
      nivelStock({ stock: 0, stock_reservado: 0, stock_minimo: 0, componentes: [parte(1, 0)] }),
    ).toBe("SIN_STOCK");
  });

  it("los productos físicos no cambian de comportamiento", () => {
    expect(nivelStock({ stock: 2, stock_reservado: 0, stock_minimo: 2 })).toBe("BAJO");
    expect(nivelStock({ stock: 9, stock_reservado: 1, stock_minimo: 3 })).toBe("NORMAL");
  });
});

describe("expandirParaStock", () => {
  const KIT = "kit-casa";
  const SENSOR = "sensor";
  const CAMARA = "camara";
  const recetas = new Map<string, RecetaKit[]>([
    [
      KIT,
      [
        { componente_id: SENSOR, cantidad: 2 },
        { componente_id: CAMARA, cantidad: 1 },
      ],
    ],
  ]);

  it("sin recetas devuelve lo mismo que entró, ordenado", () => {
    expect(
      expandirParaStock(
        [
          { producto_id: "z", cantidad: 1 },
          { producto_id: "a", cantidad: 2 },
        ],
        new Map(),
      ),
    ).toEqual([
      { producto_id: "a", cantidad: 2 },
      { producto_id: "z", cantidad: 1 },
    ]);
  });

  it("explota un kit en sus componentes multiplicando por la cantidad pedida", () => {
    expect(expandirParaStock([{ producto_id: KIT, cantidad: 3 }], recetas)).toEqual([
      { producto_id: CAMARA, cantidad: 3 },
      { producto_id: SENSOR, cantidad: 6 },
    ]);
  });

  it("SUMA el kit y el mismo componente pedido suelto (no se pisan)", () => {
    // 1 kit (2 sensores) + 1 sensor suelto = 3 sensores reservados.
    expect(
      expandirParaStock(
        [
          { producto_id: KIT, cantidad: 1 },
          { producto_id: SENSOR, cantidad: 1 },
        ],
        recetas,
      ),
    ).toEqual([
      { producto_id: CAMARA, cantidad: 1 },
      { producto_id: SENSOR, cantidad: 3 },
    ]);
  });

  it("dos kits que comparten componente suman sus partes en un solo renglón", () => {
    const dosKits = new Map<string, RecetaKit[]>([
      [KIT, [{ componente_id: SENSOR, cantidad: 2 }]],
      ["kit-local", [{ componente_id: SENSOR, cantidad: 3 }]],
    ]);
    expect(
      expandirParaStock(
        [
          { producto_id: KIT, cantidad: 1 },
          { producto_id: "kit-local", cantidad: 2 },
        ],
        dosKits,
      ),
    ).toEqual([{ producto_id: SENSOR, cantidad: 8 }]);
  });

  it("devuelve claves ÚNICAS: es lo que sostiene el orden anti-deadlock", () => {
    const salida = expandirParaStock(
      [
        { producto_id: KIT, cantidad: 1 },
        { producto_id: SENSOR, cantidad: 4 },
        { producto_id: SENSOR, cantidad: 1 },
      ],
      recetas,
    );
    expect(new Set(salida.map((r) => r.producto_id)).size).toBe(salida.length);
    expect(salida).toEqual(ordenarParaReserva(salida));
  });

  it("una receta vacía trata al producto como físico", () => {
    expect(
      expandirParaStock([{ producto_id: KIT, cantidad: 2 }], new Map([[KIT, []]])),
    ).toEqual([{ producto_id: KIT, cantidad: 2 }]);
  });

  it("ignora renglones y partes de cantidad no positiva en vez de escribirlos", () => {
    expect(
      expandirParaStock(
        [
          { producto_id: SENSOR, cantidad: 0 },
          { producto_id: CAMARA, cantidad: 2 },
        ],
        new Map(),
      ),
    ).toEqual([{ producto_id: CAMARA, cantidad: 2 }]);

    expect(
      expandirParaStock(
        [{ producto_id: KIT, cantidad: 1 }],
        new Map([[KIT, [{ componente_id: SENSOR, cantidad: 0 }]]]),
      ),
    ).toEqual([]);
  });

  it("lista vacía devuelve lista vacía", () => {
    expect(expandirParaStock([], recetas)).toEqual([]);
  });
});

describe("validarComponenteKit", () => {
  const base = {
    kit: { id: "kit", stock: 0, stock_reservado: 0, integraKits: 0, materialVinculado: null },
    componente: { id: "sensor", tieneComponentes: false },
    cantidad: 2,
  };

  it("acepta el caso normal", () => {
    expect(validarComponenteKit(base)).toEqual({ ok: true });
  });

  it("rechaza que un kit se lleve a sí mismo", () => {
    const r = validarComponenteKit({ ...base, componente: { id: "kit", tieneComponentes: false } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("sí mismo");
  });

  it("rechaza cantidades que no son enteros positivos", () => {
    for (const cantidad of [0, -1, 1.5, Number.NaN]) {
      expect(validarComponenteKit({ ...base, cantidad }).ok).toBe(false);
    }
  });

  it("rechaza una cantidad por encima del techo", () => {
    expect(validarComponenteKit({ ...base, cantidad: MAX_CANTIDAD_COMPONENTE }).ok).toBe(true);
    expect(validarComponenteKit({ ...base, cantidad: MAX_CANTIDAD_COMPONENTE + 1 }).ok).toBe(false);
  });

  it("rechaza cargarle receta a un producto CON stock propio", () => {
    // Es la regla central: con stock propio Y componentes, la misma mercadería
    // se contaría dos veces.
    const r = validarComponenteKit({ ...base, kit: { ...base.kit, stock: 5 } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("no tiene stock propio");
  });

  it("rechaza cargarle receta a un producto con unidades reservadas", () => {
    expect(
      validarComponenteKit({ ...base, kit: { ...base.kit, stock_reservado: 1 } }).ok,
    ).toBe(false);
  });

  it("rechaza anidar un kit dentro de otro", () => {
    const r = validarComponenteKit({
      ...base,
      componente: { id: "otro-kit", tieneComponentes: true },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("ya es un kit");
  });

  it("rechaza convertir en kit a un producto que ya integra otro kit", () => {
    // Es el anidamiento por la puerta de atrás.
    const r = validarComponenteKit({ ...base, kit: { ...base.kit, integraKits: 1 } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("componente de otro kit");
  });

  it("rechaza convertir en kit a un producto vinculado a un insumo de OT", () => {
    // `validarVinculoMaterial` prohíbe vincular un insumo a un kit; sin esta
    // regla la misma prohibición se esquivaba invirtiendo el orden, y el vínculo
    // quedaba muerto: cerrar la OT no movería el depósito y dejaría un faltante
    // que ningún ajuste puede cerrar.
    const r = validarComponenteKit({
      ...base,
      kit: { ...base.kit, materialVinculado: "Sensor PIR" },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("Sensor PIR");
      expect(r.error).toContain("Desvinculalo");
    }
  });
});

describe("validarVinculoMaterial", () => {
  const base = {
    producto: { id: "prod", materialIdActual: null, esVirtual: false },
    material: { id: "mat", unidad: "unidad", productoIdActual: null },
    unidadAdmiteDecimales: false,
  };

  it("acepta vincular un insumo contable con un producto libre", () => {
    expect(validarVinculoMaterial(base)).toEqual({ ok: true });
  });

  it("acepta re-guardar el vínculo que ya existe", () => {
    expect(
      validarVinculoMaterial({
        producto: { id: "prod", materialIdActual: "mat", esVirtual: false },
        material: { id: "mat", unidad: "unidad", productoIdActual: "prod" },
        unidadAdmiteDecimales: false,
      }),
    ).toEqual({ ok: true });
  });

  it("rechaza un producto ya vinculado a OTRO insumo", () => {
    const r = validarVinculoMaterial({
      ...base,
      producto: { id: "prod", materialIdActual: "otro-mat", esVirtual: false },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("otro insumo");
  });

  it("rechaza un insumo ya vinculado a OTRO producto: el vínculo es 1:1", () => {
    const r = validarVinculoMaterial({
      ...base,
      material: { id: "mat", unidad: "unidad", productoIdActual: "otro-prod" },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("uno a uno");
  });

  it("rechaza un insumo medido en metros: el stock es entero", () => {
    const r = validarVinculoMaterial({
      ...base,
      material: { id: "mat", unidad: "metros", productoIdActual: null },
      unidadAdmiteDecimales: true,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("metros");
  });

  it("rechaza vincular un KIT virtual: no tiene stock propio que descontar", () => {
    const r = validarVinculoMaterial({
      ...base,
      producto: { id: "prod", materialIdActual: null, esVirtual: true },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("kit");
  });
});
