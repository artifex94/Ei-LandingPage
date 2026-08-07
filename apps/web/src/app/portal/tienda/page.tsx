import type { Metadata } from "next";
import Link from "next/link";
import { Package, PackageSearch, Wrench } from "lucide-react";
import { requireSesion } from "@/lib/auth/session";
import { estadoFinancieroTitular, MENSAJE_CHECKOUT_BLOQUEADO } from "@/lib/billing-titular";
import { cargarCuentasElegibles, cargarVitrina, type ProductoVitrina } from "@/lib/tienda/vitrina";
import { CATEGORIA_PRODUCTO_LABEL } from "@/lib/constants/stock";
import { pesos } from "@/lib/constants/servicios";
import { PortalPageHeader } from "@/components/portal/PortalPageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { AgregarAlCarrito } from "@/components/portal/tienda/AgregarAlCarrito";
import { CarritoTienda } from "@/components/portal/tienda/CarritoTienda";

export const metadata: Metadata = { title: "Tienda" };

/**
 * Vitrina de la tienda.
 *
 * Regla central: un producto se ofrece SOLO si `disponible > 0`. Los agotados no
 * se listan grises ni con un "sin stock" — directamente no están. Mostrar lo que
 * no se puede comprar convierte el catálogo en una lista de frustraciones, y el
 * cliente que ve el producto y no puede agregarlo termina llamando para
 * preguntar por qué.
 *
 * El filtro por categoría viaja en la URL (`?categoria=SENSOR`) en vez de en un
 * estado del cliente: así se puede compartir, sobrevive al botón "atrás" y
 * funciona sin JavaScript.
 *
 * La tienda SE VE SIEMPRE, incluso con el servicio suspendido: lo que se bloquea
 * es el checkout, y con un mensaje que explica cómo destrabarlo.
 */

const TODAS = "TODAS";

export default async function TiendaPage({
  searchParams,
}: {
  searchParams: Promise<{ categoria?: string }>;
}) {
  const { userId } = await requireSesion();
  const { categoria } = await searchParams;
  const filtro = categoria && categoria in CATEGORIA_PRODUCTO_LABEL ? categoria : TODAS;

  const [vitrina, cuentas, estadoFinanciero] = await Promise.all([
    cargarVitrina(),
    cargarCuentasElegibles(userId),
    estadoFinancieroTitular(userId),
  ]);

  const categoriasConStock = [...new Set(vitrina.map((p) => p.categoria))].sort();
  const mostrados = filtro === TODAS ? vitrina : vitrina.filter((p) => p.categoria === filtro);
  const bloqueado = estadoFinanciero.tipo === "SUSPENDED";

  return (
    <section className="space-y-7 pb-24 lg:pb-0" aria-labelledby="tienda-heading">
      <PortalPageHeader
        eyebrow="Mi Central"
        title="Tienda"
        titleId="tienda-heading"
        description="Sensores, cámaras y accesorios para sumar a tu sistema. Lo que ves es lo que tenemos hoy en el depósito."
        action={
          <Link href="/portal/tienda/pedidos" className="portal-action shrink-0">
            Mis pedidos
          </Link>
        }
      />

      {bloqueado && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-amber-700/60 bg-amber-950/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-sm text-amber-100">{MENSAJE_CHECKOUT_BLOQUEADO}</p>
          <Link href="/portal/pagos" className="portal-action shrink-0">
            Regularizar mi deuda
          </Link>
        </div>
      )}

      {vitrina.length === 0 ? (
        <EmptyState
          icon={PackageSearch}
          title="Por ahora no tenemos productos disponibles"
          description="Estamos reponiendo. Escribinos y te avisamos apenas entre mercadería."
        />
      ) : (
        <>
          <nav aria-label="Filtrar por categoría" className="flex flex-wrap gap-2">
            <FiltroCategoria valor={TODAS} activo={filtro === TODAS} etiqueta="Todo" />
            {categoriasConStock.map((cat) => (
              <FiltroCategoria
                key={cat}
                valor={cat}
                activo={filtro === cat}
                etiqueta={CATEGORIA_PRODUCTO_LABEL[cat] ?? cat}
              />
            ))}
          </nav>

          <p className="text-sm text-slate-400" role="status">
            {mostrados.length} producto{mostrados.length === 1 ? "" : "s"} disponible
            {mostrados.length === 1 ? "" : "s"}
            {filtro !== TODAS && ` en ${CATEGORIA_PRODUCTO_LABEL[filtro] ?? filtro}`}.
          </p>

          {mostrados.length === 0 ? (
            <EmptyState
              icon={PackageSearch}
              title="No hay nada en esta categoría"
              description="Probá con otra o mirá todo el catálogo."
              action={{ label: "Ver todo", href: "/portal/tienda" }}
            />
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" role="list">
              {mostrados.map((producto) => (
                <li key={producto.id} className="min-w-0">
                  {/*
                    Cada tarjeta recibe la vitrina ENTERA: un kit y sus partes
                    comparten estante, así que cuánto se puede agregar de este
                    producto depende de lo que el carrito ya se llevó de los
                    otros (ver src/lib/tienda/carrito-limites.ts).
                  */}
                  <TarjetaProducto producto={producto} catalogo={vitrina} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <CarritoTienda
        productos={vitrina}
        cuentas={cuentas}
        bloqueado={bloqueado}
        mensajeBloqueo={MENSAJE_CHECKOUT_BLOQUEADO}
      />
    </section>
  );
}

function FiltroCategoria({
  valor,
  activo,
  etiqueta,
}: {
  valor: string;
  activo: boolean;
  etiqueta: string;
}) {
  return (
    <Link
      href={valor === TODAS ? "/portal/tienda" : `/portal/tienda?categoria=${valor}`}
      aria-current={activo ? "page" : undefined}
      className={`portal-action ${activo ? "border-tactical-500/70 bg-tactical-500/15 text-white" : ""}`}
    >
      {etiqueta}
    </Link>
  );
}

function TarjetaProducto({
  producto,
  catalogo,
}: {
  producto: ProductoVitrina;
  catalogo: ProductoVitrina[];
}) {
  return (
    <article className="portal-panel flex h-full flex-col overflow-hidden">
      {producto.imagenUrl ? (
        // La foto es una URL que carga el operador desde /admin/productos: puede
        // ser de cualquier host y next/image exigiría declarar cada dominio en
        // next.config. `alt=""` porque el nombre del producto está al lado: una
        // descripción duplicada sólo agrega ruido al lector de pantalla.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={producto.imagenUrl}
          alt=""
          loading="lazy"
          className="h-40 w-full bg-slate-800 object-cover"
        />
      ) : (
        <div
          aria-hidden="true"
          className="flex h-40 w-full items-center justify-center bg-slate-800/70"
        >
          <PackageSearch className="h-8 w-8 text-slate-500" />
        </div>
      )}

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {CATEGORIA_PRODUCTO_LABEL[producto.categoria] ?? producto.categoria}
          </p>
          <h3 className="mt-0.5 text-base font-semibold text-white">
            <Link
              href={`/portal/tienda/${producto.sku}`}
              className="transition-colors hover:text-tactical-400"
            >
              {producto.nombre}
            </Link>
          </h3>
          {producto.descripcion && (
            <p className="mt-1 line-clamp-3 text-sm text-slate-300">{producto.descripcion}</p>
          )}
        </div>

        <div className="mt-auto space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-mono text-lg font-bold tabular-nums text-white">
              {pesos(producto.precio)}
            </span>
            <span className="text-xs text-slate-400">
              {producto.disponible} disponible{producto.disponible === 1 ? "" : "s"}
            </span>
          </div>

          {/*
            Un kit se arma con varios productos: decirlo acá (y cuántos trae)
            invita a abrir la ficha, que es donde está el detalle. Sin esto, el
            combo se ve igual que un SKU suelto y el precio no se entiende.
          */}
          {producto.componentes.length > 0 && (
            <p className="flex items-center gap-1.5 text-xs text-slate-300">
              <Package className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Kit con {producto.componentes.length} producto
              {producto.componentes.length === 1 ? "" : "s"}
            </p>
          )}

          {producto.requiereInstalacion && (
            <p className="flex items-center gap-1.5 text-xs text-sky-300">
              <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Lo instalamos nosotros
            </p>
          )}

          <AgregarAlCarrito
            productoId={producto.id}
            nombre={producto.nombre}
            catalogo={catalogo}
          />
        </div>
      </div>
    </article>
  );
}
