import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Package, PackageSearch, Wrench } from "lucide-react";
import { requireSesion } from "@/lib/auth/session";
import { estadoFinancieroTitular, MENSAJE_CHECKOUT_BLOQUEADO } from "@/lib/billing-titular";
import { cargarCuentasElegibles, cargarVitrina } from "@/lib/tienda/vitrina";
import { CATEGORIA_PRODUCTO_LABEL } from "@/lib/constants/stock";
import { pesos } from "@/lib/constants/servicios";
import { PortalPageHeader } from "@/components/portal/PortalPageHeader";
import { CarritoTienda } from "@/components/portal/tienda/CarritoTienda";
import { SelectorCantidad } from "@/components/portal/tienda/SelectorCantidad";

export const metadata: Metadata = { title: "Producto" };

/**
 * Ficha de un producto.
 *
 * La URL usa el SKU y no el uuid porque es el código con el que se etiqueta la
 * caja en el depósito: si el cliente llama preguntando por "SENS-PIR-01", quien
 * atiende encuentra exactamente lo que él está mirando. El SKU además no cambia
 * nunca (ver la edición de producto en /admin/productos), así que el link no se
 * rompe con el tiempo.
 *
 * Un producto sin unidades libres devuelve 404 igual que uno inexistente: en la
 * tienda, "no está disponible" y "no existe" son lo mismo para el cliente.
 */
export default async function ProductoPage({ params }: { params: Promise<{ sku: string }> }) {
  const { userId } = await requireSesion();
  const { sku } = await params;
  const buscado = decodeURIComponent(sku).toUpperCase();

  // El catálogo completo se necesita igual para el carrito (que puede tener
  // productos de otras pantallas), así que la ficha sale de ahí en vez de pegarle
  // otra vez a la base.
  const [vitrina, cuentas, estadoFinanciero] = await Promise.all([
    cargarVitrina(),
    cargarCuentasElegibles(userId),
    estadoFinancieroTitular(userId),
  ]);

  const ficha = vitrina.find((p) => p.sku === buscado);
  if (!ficha) notFound();

  const bloqueado = estadoFinanciero.tipo === "SUSPENDED";

  return (
    <section className="space-y-6 pb-24 lg:pb-0" aria-labelledby="producto-heading">
      <PortalPageHeader
        eyebrow={CATEGORIA_PRODUCTO_LABEL[ficha.categoria] ?? ficha.categoria}
        title={ficha.nombre}
        titleId="producto-heading"
        action={
          <Link href="/portal/tienda" className="portal-action shrink-0">
            ← Volver a la tienda
          </Link>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        {ficha.imagenUrl ? (
          // Ver la nota de la vitrina: la URL la carga el operador y puede ser
          // de cualquier host, así que next/image no sirve sin allowlist.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={ficha.imagenUrl}
            alt=""
            className="portal-panel h-64 w-full object-cover lg:h-80"
          />
        ) : (
          <div
            aria-hidden="true"
            className="portal-panel flex h-64 w-full items-center justify-center lg:h-80"
          >
            <PackageSearch className="h-10 w-10 text-slate-500" />
          </div>
        )}

        <div className="space-y-5">
          <div className="portal-panel p-5">
            <p className="font-mono text-3xl font-bold tabular-nums text-white">
              {pesos(ficha.precio)}
            </p>
            <p className="mt-1 text-sm text-slate-300">
              Quedan {ficha.disponible} unidad{ficha.disponible === 1 ? "" : "es"} disponible
              {ficha.disponible === 1 ? "" : "s"}.
            </p>
            <p className="mt-1 font-mono text-xs text-slate-400">SKU {ficha.sku}</p>
          </div>

          {ficha.descripcion && (
            <div className="portal-panel p-5">
              <h2 className="mb-2 text-xs font-black uppercase tracking-[0.14em] text-slate-400">
                Qué es
              </h2>
              <p className="text-sm leading-6 text-slate-200">{ficha.descripcion}</p>
            </div>
          )}

          {/*
            Qué trae el kit. Es la información que decide la compra —"¿el combo
            incluye la sirena o la tengo que sumar aparte?"— y sin ella el
            cliente tiene que llamar para preguntar. La cantidad va delante del
            nombre, como en un remito.
          */}
          {ficha.componentes.length > 0 && (
            <div className="portal-panel p-5">
              <h2 className="mb-3 text-xs font-black uppercase tracking-[0.14em] text-slate-400">
                Qué incluye
              </h2>
              <ul role="list" className="space-y-2">
                {ficha.componentes.map((parte) => (
                  <li
                    key={parte.nombre}
                    className="flex items-baseline gap-2.5 text-sm text-slate-200"
                  >
                    <Package className="h-4 w-4 shrink-0 translate-y-0.5 text-slate-400" aria-hidden="true" />
                    <span className="font-mono tabular-nums text-white">{parte.cantidad}×</span>
                    <span className="min-w-0">{parte.nombre}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-slate-400">
                El kit se arma con estos productos al momento de prepararlo.
              </p>
            </div>
          )}

          {ficha.requiereInstalacion && (
            <p className="flex items-start gap-2 rounded-xl border border-sky-800/50 bg-sky-950/30 px-4 py-3 text-sm text-sky-100">
              <Wrench className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Este producto lo instalamos nosotros. Al pagarlo generamos la orden de instalación y
                coordinamos la visita con vos.
              </span>
            </p>
          )}

          {bloqueado ? (
            <div className="space-y-3 rounded-xl border border-amber-700/60 bg-amber-950/30 px-4 py-3">
              <p className="text-sm text-amber-100">{MENSAJE_CHECKOUT_BLOQUEADO}</p>
              <Link href="/portal/pagos" className="portal-action portal-action-primary w-full">
                Ir a Mis pagos
              </Link>
            </div>
          ) : (
            <SelectorCantidad
              productoId={ficha.id}
              nombre={ficha.nombre}
              disponible={ficha.disponible}
              precio={ficha.precio}
            />
          )}
        </div>
      </div>

      <CarritoTienda
        productos={vitrina}
        cuentas={cuentas}
        bloqueado={bloqueado}
        mensajeBloqueo={MENSAJE_CHECKOUT_BLOQUEADO}
      />
    </section>
  );
}
