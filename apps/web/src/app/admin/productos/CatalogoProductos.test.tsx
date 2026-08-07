import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CatalogoProductos } from "./CatalogoProductos";
import { ajustarStock, crearProducto, getKardexProducto, registrarIngresoStock } from "@/lib/actions/productos";
import type { ProductoFila } from "./tipos";

vi.mock("@/lib/actions/productos", () => ({
  actualizarProducto: vi.fn(),
  ajustarStock: vi.fn(),
  crearProducto: vi.fn(),
  getKardexProducto: vi.fn(),
  registrarIngresoStock: vi.fn(),
}));

const PRODUCTO: ProductoFila = {
  id: "11111111-1111-4111-8111-111111111111",
  sku: "SENS-PIR-01",
  nombre: "Sensor PIR",
  descripcion: "Sensor infrarrojo",
  categoria: "SENSOR",
  precioVenta: 45000,
  costoReferencia: 28000,
  stock: 10,
  stockReservado: 0,
  disponible: 10,
  stockMinimo: 2,
  nivel: "NORMAL",
  requiereInstalacion: true,
  imagenUrl: null,
  activo: true,
};

// jsdom no implementa scrollIntoView y `MensajeAccion` lo llama al mostrar un error.
beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(getKardexProducto).mockResolvedValue({ movimientos: [] });
});

const abrirDialogo = (nombre: RegExp) =>
  fireEvent.click(screen.getAllByRole("button", { name: nombre })[0]);

describe("CatalogoProductos — ajuste de stock", () => {
  it("manda el stock que el diálogo tiene A LA VISTA junto con el conteo", async () => {
    // Es lo que ata el delta a una base concreta: sin `stockVisto`, el servidor
    // recalcularía contra una lectura nueva y dos conteos de 7 sobre un stock de
    // 10 dejarían el depósito en 4 sin que nadie vea un error.
    vi.mocked(ajustarStock).mockResolvedValue({ ok: true, mensaje: "Salieron 3 unidad(es)." });
    render(<CatalogoProductos productos={[PRODUCTO]} />);

    abrirDialogo(/^Ajustar/);
    fireEvent.change(screen.getByLabelText(/Unidades contadas/), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "conteo del 07/08" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar ajuste" }));

    await waitFor(() => expect(ajustarStock).toHaveBeenCalled());
    expect(vi.mocked(ajustarStock).mock.calls[0][0]).toMatchObject({
      productoId: PRODUCTO.id,
      nuevoStock: 7,
      stockVisto: 10,
    });
  });

  it("al guardar cierra el diálogo y deja el aviso sobre la tabla ya actualizada", async () => {
    vi.mocked(ajustarStock).mockResolvedValue({
      ok: true,
      mensaje: "Salieron 3 unidad(es) de Sensor PIR. Quedan 7 en el depósito.",
    });
    render(<CatalogoProductos productos={[PRODUCTO]} />);

    abrirDialogo(/^Ajustar/);
    fireEvent.change(screen.getByLabelText(/Unidades contadas/), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "conteo del 07/08" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar ajuste" }));

    // Se espera el aviso y no la desaparición del botón: mientras la acción
    // corre el botón dice "Guardando…", así que buscarlo por su nombre final ya
    // falla antes de que la acción resuelva.
    expect(await screen.findByText(/Quedan 7 en el depósito/)).toBeInTheDocument();

    // Si el diálogo quedara abierto mostraría "En el depósito 10" al lado de un
    // mensaje que dice que quedan 7, y reenviar sumaría el ajuste de nuevo.
    expect(screen.queryByLabelText(/Unidades contadas/)).not.toBeInTheDocument();
  });

  it("si falla, el diálogo queda abierto con el error a la vista", async () => {
    vi.mocked(ajustarStock).mockResolvedValue({ error: "El stock de este producto cambió." });
    render(<CatalogoProductos productos={[PRODUCTO]} />);

    abrirDialogo(/^Ajustar/);
    fireEvent.change(screen.getByLabelText(/Unidades contadas/), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText(/^Motivo/), { target: { value: "conteo del 07/08" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar ajuste" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/el stock.*cambió/i));
    expect(screen.getByRole("button", { name: "Registrar ajuste" })).toBeInTheDocument();
  });
});

describe("CatalogoProductos — ingreso de stock", () => {
  it("al guardar cierra el diálogo, así el campo vacío no invita a sumar de nuevo", async () => {
    vi.mocked(registrarIngresoStock).mockResolvedValue({
      ok: true,
      mensaje: "Entraron 12 unidad(es) de Sensor PIR. Quedan 22 en el depósito.",
    });
    render(<CatalogoProductos productos={[PRODUCTO]} />);

    abrirDialogo(/^Ingreso/);
    fireEvent.change(screen.getByLabelText(/Unidades que entran/), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar ingreso" }));

    expect(await screen.findByText(/Quedan 22 en el depósito/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Unidades que entran/)).not.toBeInTheDocument();
  });
});

describe("CatalogoProductos — alta de producto", () => {
  it("un error conserva lo tipeado en vez de vaciar el formulario", async () => {
    // React 19 resetea el <form action={fn}> en TODO submit; los campos vuelven
    // a su defaultValue. Que la acción devuelva `valores` es lo que hace que ese
    // reset restaure lo tipeado en lugar de borrarlo.
    vi.mocked(crearProducto).mockResolvedValue({
      error: "Ya existe un producto con el SKU SENS-PIR-01.",
      valores: {
        sku: "SENS-PIR-01",
        stock_inicial: "12",
        nombre: "Sensor PIR inalámbrico",
        descripcion: "",
        categoria: "SENSOR",
        precio_venta: "45000",
        costo_referencia: "28000",
        stock_minimo: "3",
        imagen_url: "",
        requiere_instalacion: "on",
      },
    });
    render(<CatalogoProductos productos={[PRODUCTO]} />);

    fireEvent.click(screen.getByRole("button", { name: /Nuevo producto/ }));
    fireEvent.change(screen.getByLabelText(/SKU/), { target: { value: "SENS-PIR-01" } });
    fireEvent.change(screen.getByLabelText(/^Nombre/), { target: { value: "Sensor PIR inalámbrico" } });
    fireEvent.change(screen.getByLabelText(/Precio de venta/), { target: { value: "45000" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear producto" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Ya existe un producto/));
    expect((screen.getByLabelText(/SKU/) as HTMLInputElement).value).toBe("SENS-PIR-01");
    expect((screen.getByLabelText(/^Nombre/) as HTMLInputElement).value).toBe("Sensor PIR inalámbrico");
    expect((screen.getByLabelText(/Precio de venta/) as HTMLInputElement).value).toBe("45000");
    expect((screen.getByLabelText(/Stock mínimo/) as HTMLInputElement).value).toBe("3");
  });

  it("trae el error a la vista: en el modal con scroll el mensaje queda arriba de todo", async () => {
    vi.mocked(crearProducto).mockResolvedValue({ error: "El SKU va en MAYÚSCULAS, sin espacios." });
    render(<CatalogoProductos productos={[PRODUCTO]} />);

    fireEvent.click(screen.getByRole("button", { name: /Nuevo producto/ }));
    fireEvent.change(screen.getByLabelText(/SKU/), { target: { value: "sens pir" } });
    fireEvent.change(screen.getByLabelText(/^Nombre/), { target: { value: "Sensor PIR" } });
    fireEvent.change(screen.getByLabelText(/Precio de venta/), { target: { value: "45000" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear producto" }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });
});
