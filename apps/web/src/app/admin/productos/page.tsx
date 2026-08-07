import type { Metadata } from "next";
import { prisma } from "@/lib/prisma/client";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import { disponible, nivelStock } from "@/lib/stock";
import { CatalogoProductos } from "./CatalogoProductos";
import type { ProductoFila } from "./tipos";

export const metadata: Metadata = { title: "Productos" };

const TUTORIAL_PRODUCTOS = [
  {
    titulo: "Qué es esta pantalla",
    descripcion:
      "El catálogo de la tienda y el depósito, juntos. Cada fila es un producto vendible con su SKU, su precio y cuántas unidades hay realmente en el estante.",
  },
  {
    titulo: "Depósito, reservado y disponible",
    descripcion:
      "“Depósito” es lo que hay físicamente. “Reservado” es lo apartado por pedidos que todavía no se pagaron. “Disponible” es la resta: es el único número que decide si el producto se le ofrece al cliente.",
  },
  {
    titulo: "El stock no se edita a mano",
    descripcion:
      "Se mueve con “Ingreso” (entra mercadería) y con “Ajustar” (el conteo no coincide). Cada movimiento queda en el kardex con el stock antes y después, así siempre se puede reconstruir qué pasó.",
  },
  {
    titulo: "Stock mínimo y faltantes",
    descripcion:
      "Cargá el mínimo de cada producto y el sistema avisa cuando hay que reponer, con el contador del menú lateral y el filtro “Solo con faltante”.",
  },
];

export default async function ProductosAdminPage() {
  const productos = await prisma.producto.findMany({
    orderBy: [{ activo: "desc" }, { categoria: "asc" }, { nombre: "asc" }],
  });

  const filas: ProductoFila[] = productos.map((p) => ({
    id: p.id,
    sku: p.sku,
    nombre: p.nombre,
    descripcion: p.descripcion,
    categoria: p.categoria,
    // Decimal → number explícito: sin esto viajan como string al componente
    // cliente y cualquier suma o comparación se vuelve alfabética.
    precioVenta: Number(p.precio_venta),
    costoReferencia: p.costo_referencia === null ? null : Number(p.costo_referencia),
    stock: p.stock,
    stockReservado: p.stock_reservado,
    disponible: disponible(p),
    stockMinimo: p.stock_minimo,
    nivel: nivelStock(p),
    requiereInstalacion: p.requiere_instalacion,
    imagenUrl: p.imagen_url,
    activo: p.activo,
  }));

  return (
    <div className="max-w-6xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-white">Productos</h1>
        <p className="mt-1 text-sm text-slate-400">
          Catálogo de la tienda y control del depósito. Un producto se le ofrece al cliente solo si tiene unidades
          disponibles: lo que hay en el estante menos lo reservado por pedidos sin pagar.
        </p>
      </div>

      <section aria-labelledby="catalogo-heading">
        <h2 id="catalogo-heading" className="mb-4 text-lg font-semibold text-white">
          Catálogo y depósito
        </h2>
        <CatalogoProductos productos={filas} />
      </section>

      <TutorialContextual
        section="productos"
        titulo="Guía rápida — Productos"
        steps={TUTORIAL_PRODUCTOS}
      />
    </div>
  );
}
