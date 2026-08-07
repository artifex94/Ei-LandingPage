import type { Metadata } from "next";
import { prisma } from "@/lib/prisma/client";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import { disponible, esVirtual, nivelStock } from "@/lib/stock";
import { SELECT_COMPONENTES_STOCK } from "@/lib/tienda/kits";
import {
  ACCION_FALTANTE_OT_CONCILIADO,
  ACCION_FALTANTE_OT_CUBIERTO,
  ACCION_STOCK_INSUFICIENTE_OT,
} from "@/lib/ot-consumo-stock";
import { faltantesAbiertos } from "@/lib/ot-faltantes-stock";
import { CatalogoProductos } from "./CatalogoProductos";
import { CatalogoMateriales } from "./CatalogoMateriales";
import { FaltantesOT } from "./FaltantesOT";
import type {
  FaltanteFila,
  MaterialFila,
  ProductoFila,
  ProductoVinculable,
} from "./tipos";

export const metadata: Metadata = { title: "Productos" };

/**
 * Cuántas filas de auditoría se miran para armar el panel de faltantes.
 *
 * El agrupador necesita ver las conciliaciones JUNTO con los faltantes para
 * saber cuáles siguen abiertos, así que la ventana tiene que ser generosa: con
 * un límite corto, un producto conciliado hace mucho podría quedar con su
 * conciliación fuera del corte y el faltante volvería a aparecer como abierto.
 */
const FILAS_AUDIT_FALTANTES = 500;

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
    titulo: "Kits: se arman, no se cuentan",
    descripcion:
      "Un producto con componentes es un kit: no tiene stock propio y su disponibilidad sale de sus partes (la más escasa manda). Venderlo descuenta los componentes. Si preferís armar los kits a mano y contarlos en el estante, no le cargues componentes: así es un producto común.",
  },
  {
    titulo: "Stock mínimo y faltantes",
    descripcion:
      "Cargá el mínimo de cada producto y el sistema avisa cuando hay que reponer, con el contador del menú lateral y el filtro “Solo con faltante”.",
  },
  {
    titulo: "Insumos de OT",
    descripcion:
      "Lo que el técnico carga al cerrar una orden. Si vinculás un insumo con un producto de la tienda, cerrar la OT descuenta esas unidades del depósito solo. Los insumos que se miden a metros no se vinculan: el stock se cuenta de a uno.",
  },
];

export default async function ProductosAdminPage() {
  const [productos, materiales, candidatosVinculo, filasAudit] = await Promise.all([
    prisma.producto.findMany({
      orderBy: [{ activo: "desc" }, { categoria: "asc" }, { nombre: "asc" }],
      include: {
        componentes: SELECT_COMPONENTES_STOCK,
        material: { select: { nombre: true } },
      },
    }),
    prisma.materialCatalogo.findMany({
      orderBy: [{ activo: "desc" }, { nombre: "asc" }],
      select: {
        id: true,
        nombre: true,
        unidad: true,
        costo_referencia: true,
        activo: true,
        producto: { select: { id: true, sku: true, nombre: true } },
        _count: { select: { usos: true } },
      },
    }),
    // El catálogo ENTERO, con lo que hace falta para saber cuáles se pueden
    // ofrecer. Filtrar acá los kits (o los ya tomados) dejaba afuera al producto
    // que el insumo YA tiene vinculado, y un `<Select>` sin su propio valor cae
    // en "Sin vincular": el siguiente guardado borraba el vínculo en silencio.
    // Quién es elegible lo decide el diálogo, que sí sabe qué insumo se edita.
    prisma.producto.findMany({
      orderBy: [{ activo: "desc" }, { nombre: "asc" }],
      select: {
        id: true,
        sku: true,
        nombre: true,
        material_id: true,
        _count: { select: { componentes: true } },
      },
    }),
    prisma.auditLog.findMany({
      where: {
        entidad: "producto",
        accion: {
          in: [
            ACCION_STOCK_INSUFICIENTE_OT,
            ACCION_FALTANTE_OT_CONCILIADO,
            ACCION_FALTANTE_OT_CUBIERTO,
          ],
        },
      },
      orderBy: { created_at: "desc" },
      take: FILAS_AUDIT_FALTANTES,
      select: {
        accion: true,
        entidad_id: true,
        admin_nombre: true,
        detalle: true,
        created_at: true,
      },
    }),
  ]);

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
    // Con componentes cargados esto NO es la resta: es cuántos kits se pueden
    // armar. La misma función que usa la vitrina y la reserva.
    disponible: disponible(p),
    stockMinimo: p.stock_minimo,
    nivel: nivelStock(p),
    requiereInstalacion: p.requiere_instalacion,
    imagenUrl: p.imagen_url,
    activo: p.activo,
    esKit: esVirtual(p),
    componentes: p.componentes.length,
    materialNombre: p.material?.nombre ?? null,
  }));

  const filasMateriales: MaterialFila[] = materiales.map((m) => ({
    id: m.id,
    nombre: m.nombre,
    unidad: m.unidad,
    costoReferencia: m.costo_referencia === null ? null : Number(m.costo_referencia),
    activo: m.activo,
    productoId: m.producto?.id ?? null,
    productoNombre: m.producto?.nombre ?? null,
    productoSku: m.producto?.sku ?? null,
    usos: m._count.usos,
  }));

  const candidatosVinculoFila: ProductoVinculable[] = candidatosVinculo.map((p) => ({
    id: p.id,
    sku: p.sku,
    nombre: p.nombre,
    materialId: p.material_id,
    esKit: p._count.componentes > 0,
  }));

  const faltantes: FaltanteFila[] = faltantesAbiertos(filasAudit).map((f) => ({
    productoId: f.productoId,
    sku: f.sku,
    nombre: f.nombre,
    faltante: f.faltante,
    ordenes: f.ordenes.map((o) => ({
      otId: o.otId,
      otNumero: o.otNumero,
      material: o.material,
      faltante: o.faltante,
      bloqueo: o.bloqueo,
      creadoEl: o.ocurridoEl,
    })),
    ultimoEl: f.ultimoEl,
    detectadoPor: f.detectadoPor,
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

      {/*
        El panel de faltantes va PRIMERO y sólo aparece si hay algo: es lo único
        de esta pantalla que reclama una acción concreta. Cuando no hay huecos,
        no ocupa ni una línea.
      */}
      {faltantes.length > 0 && (
        <section aria-labelledby="faltantes-heading">
          <h2 id="faltantes-heading" className="mb-4 text-lg font-semibold text-white">
            Faltantes por órdenes de trabajo
          </h2>
          <FaltantesOT faltantes={faltantes} />
        </section>
      )}

      <section aria-labelledby="catalogo-heading">
        <h2 id="catalogo-heading" className="mb-4 text-lg font-semibold text-white">
          Catálogo y depósito
        </h2>
        <CatalogoProductos productos={filas} />
      </section>

      <section aria-labelledby="materiales-heading">
        <h2 id="materiales-heading" className="mb-1 text-lg font-semibold text-white">
          Insumos de órdenes de trabajo
        </h2>
        <p className="mb-4 text-sm text-slate-400">
          Lo que el técnico carga al cerrar una visita: cable, precintos, tarugos. No se venden ni tienen stock propio.
          Si vinculás uno con un producto de la tienda, cerrar la orden descuenta esas unidades del depósito.
        </p>
        <CatalogoMateriales materiales={filasMateriales} productos={candidatosVinculoFila} />
      </section>

      <TutorialContextual
        section="productos"
        titulo="Guía rápida — Productos"
        steps={TUTORIAL_PRODUCTOS}
      />
    </div>
  );
}
