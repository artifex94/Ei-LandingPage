import { describe, expect, it } from "vitest";
import {
  renglonesExcedidos,
  topeDeRenglon,
  type ProductoEnCarrito,
} from "./carrito-limites";

/**
 * El caso que motiva todo esto: el sensor tiene 10 unidades libres y el kit
 * "Casa segura" lleva 2 de ellas. La vitrina ofrece 5 kits Y 10 sensores, y
 * las dos cosas son ciertas por separado — pero salen del mismo estante.
 */
const sensor: ProductoEnCarrito = {
  id: "sensor",
  nombre: "Sensor PIR",
  disponible: 10,
  componentes: [],
};

const kit: ProductoEnCarrito = {
  id: "kit",
  nombre: "Casa segura",
  disponible: 5,
  componentes: [
    { productoId: "sensor", nombre: "Sensor PIR", cantidad: 2, disponibleParte: 10 },
  ],
};

const catalogo = [sensor, kit];

describe("topeDeRenglon", () => {
  it("con el carrito vacío el tope es el disponible del producto", () => {
    expect(topeDeRenglon("sensor", [], catalogo).tope).toBe(10);
    expect(topeDeRenglon("kit", [], catalogo).tope).toBe(5);
  });

  it("el kit del carrito le come unidades al sensor suelto", () => {
    // 3 kits se llevan 6 sensores: quedan 4 para vender sueltos.
    const tope = topeDeRenglon("sensor", [{ productoId: "kit", cantidad: 3 }], catalogo);
    expect(tope.tope).toBe(4);
    expect(tope.limitadoPor).toEqual(["Sensor PIR"]);
  });

  it("el sensor suelto del carrito le come kits armables", () => {
    // 7 sensores sueltos dejan 3 libres: alcanza para UN kit, no para cinco.
    const tope = topeDeRenglon("kit", [{ productoId: "sensor", cantidad: 7 }], catalogo);
    expect(tope.tope).toBe(1);
    expect(tope.limitadoPor).toEqual(["Sensor PIR"]);
  });

  it("el propio renglón NO se descuenta a sí mismo", () => {
    // Si lo hiciera, tener 5 sensores en el carrito daría tope 5 y subir uno
    // más sería imposible aunque el depósito lo permita.
    expect(topeDeRenglon("sensor", [{ productoId: "sensor", cantidad: 5 }], catalogo).tope).toBe(10);
  });

  it("no nombra al limitante cuando el techo es el del propio producto", () => {
    expect(topeDeRenglon("sensor", [], catalogo).limitadoPor).toEqual([]);
  });

  it("el componente más escaso marca el techo del kit", () => {
    const sirena: ProductoEnCarrito = {
      id: "sirena",
      nombre: "Sirena",
      disponible: 1,
      componentes: [],
    };
    const combo: ProductoEnCarrito = {
      id: "combo",
      nombre: "Combo",
      disponible: 1,
      componentes: [
        { productoId: "sensor", nombre: "Sensor PIR", cantidad: 2, disponibleParte: 10 },
        { productoId: "sirena", nombre: "Sirena", cantidad: 1, disponibleParte: 1 },
      ],
    };
    const tope = topeDeRenglon("combo", [], [sensor, sirena, combo]);
    expect(tope.tope).toBe(1);
  });

  it("un producto que ya no está en el catálogo no se puede agregar", () => {
    expect(topeDeRenglon("fantasma", [], catalogo).tope).toBe(0);
  });

  it("una receta con cantidad inválida no ofrece el kit al infinito", () => {
    const roto: ProductoEnCarrito = {
      id: "roto",
      nombre: "Kit roto",
      disponible: 0,
      componentes: [
        { productoId: "sensor", nombre: "Sensor PIR", cantidad: 0, disponibleParte: 10 },
      ],
    };
    expect(topeDeRenglon("roto", [], [sensor, roto]).tope).toBe(0);
  });
});

describe("renglonesExcedidos", () => {
  it("un carrito que entra no tiene renglones excedidos", () => {
    expect(
      renglonesExcedidos(
        [
          { productoId: "kit", cantidad: 3 },
          { productoId: "sensor", cantidad: 4 },
        ],
        catalogo,
      ),
    ).toEqual([]);
  });

  it("detecta la combinación que el checkout iba a rechazar siempre", () => {
    // 5 kits (10 sensores) + 10 sensores = 20 sensores sobre 10 libres.
    const excedidos = renglonesExcedidos(
      [
        { productoId: "kit", cantidad: 5 },
        { productoId: "sensor", cantidad: 10 },
      ],
      catalogo,
    );
    expect(excedidos.map((e) => e.productoId).sort()).toEqual(["kit", "sensor"]);
    expect(excedidos.find((e) => e.productoId === "sensor")?.tope).toBe(0);
    expect(excedidos.find((e) => e.productoId === "kit")?.tope).toBe(0);
  });

  it("el renglón justo en el tope no está excedido", () => {
    expect(
      renglonesExcedidos(
        [
          { productoId: "kit", cantidad: 5 },
          { productoId: "sensor", cantidad: 0 },
        ],
        catalogo,
      ),
    ).toEqual([]);
  });

  it("ignora lo que ya no está en el catálogo (el carrito lo muestra aparte)", () => {
    expect(renglonesExcedidos([{ productoId: "fantasma", cantidad: 2 }], catalogo)).toEqual([]);
  });
});
