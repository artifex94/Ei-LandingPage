"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Minus, Plus, ShoppingCart, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Select from "@/components/ui/Select";
import Textarea from "@/components/ui/Textarea";
import Input from "@/components/ui/Input";
import { pesos } from "@/lib/constants/servicios";
import { crearPedido } from "@/lib/actions/pedidos";
import { renglonesExcedidos, topeDeRenglon } from "@/lib/tienda/carrito-limites";
import type { CuentaElegible, ProductoVitrina } from "@/lib/tienda/vitrina";
import { useCarrito } from "./carrito";
import { OpcionesPagoPedido } from "./OpcionesPagoPedido";

/**
 * Carrito + checkout de la tienda.
 *
 * El checkout tiene DOS pasos y no uno solo, por una razón que no es de diseño
 * sino de stock: confirmar el pedido es lo que APARTA la mercadería, y elegir
 * cómo pagar puede llevar minutos (abrir el homebanking, buscar la tarjeta). Si
 * fuese un solo paso, dos clientes podrían estar decidiendo el método de pago
 * sobre la misma última cámara y uno se enteraría al final. Con el pedido creado
 * primero, el segundo cliente ve "sin stock" antes de invertir tiempo.
 *
 * El botón flotante sólo aparece con algo en el carrito: una barra fija vacía
 * come pantalla en celular sin decir nada.
 */

const OTRO_DOMICILIO = "__otro__";

export function CarritoTienda({
  productos,
  cuentas,
  bloqueado,
  mensajeBloqueo,
}: {
  /** Catálogo disponible, para resolver nombre y precio de lo que hay en el carrito. */
  productos: ProductoVitrina[];
  cuentas: CuentaElegible[];
  bloqueado: boolean;
  mensajeBloqueo: string;
}) {
  const router = useRouter();
  const { items, fijarCantidad, quitar, vaciar } = useCarrito();
  const [abierto, setAbierto] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [creado, setCreado] = useState<{ id: string; numero: number; total: number } | null>(null);

  const [cuentaId, setCuentaId] = useState<string>(cuentas[0]?.id ?? OTRO_DOMICILIO);
  const [direccion, setDireccion] = useState("");
  const [notas, setNotas] = useState("");

  const porId = useMemo(() => new Map(productos.map((p) => [p.id, p])), [productos]);

  // Un producto que se agotó (o se discontinuó) mientras el carrito estaba
  // armado ya no viene en el catálogo: se muestra aparte en vez de desaparecer
  // en silencio, así el total que se ve es el que se va a cobrar.
  //
  // Cada renglón viaja con SU tope, que no es el `disponible` de la ficha: lo
  // que se puede llevar de un sensor baja cuando el carrito ya tiene un kit que
  // lo lleva adentro.
  const renglones = useMemo(
    () =>
      items
        .map((item) => ({ item, producto: porId.get(item.productoId) }))
        .filter((r): r is { item: typeof r.item; producto: ProductoVitrina } => Boolean(r.producto))
        .map((r) => ({ ...r, limite: topeDeRenglon(r.producto.id, items, productos) })),
    [items, porId, productos],
  );

  const idsPerdidos = items
    .filter((item) => !porId.has(item.productoId))
    .map((item) => item.productoId);
  const perdidos = idsPerdidos.length;
  const total = renglones.reduce((suma, r) => suma + r.producto.precio * r.item.cantidad, 0);
  // Las unidades que se cuentan son las que se van a cobrar. Contar también las
  // de un producto agotado dejaba la barra diciendo "3 artículos · $20.000" con
  // dos renglones en la lista: el número y la plata no hablaban de lo mismo.
  const unidadesVendibles = renglones.reduce((suma, r) => suma + r.item.cantidad, 0);
  const necesitaInstalacion = renglones.some((r) => r.producto.requiereInstalacion);
  const eligioOtro = cuentaId === OTRO_DOMICILIO;

  // Un kit y sus partes salen del MISMO estante, así que el tope de cada
  // renglón depende de lo que se llevan los otros. Sin esto, el carrito dejaba
  // armar 5 kits + 10 sensores (los dos topes eran ciertos por separado) y el
  // checkout lo rechazaba siempre, nombrando un producto que la ficha nunca
  // mostró con menos de 10 (ver src/lib/tienda/carrito-limites.ts).
  const excedidos = useMemo(() => renglonesExcedidos(items, productos), [items, productos]);
  const hayExcedidos = excedidos.length > 0;

  /** Saca del carrito lo que ya no está a la venta (no tiene renglón, ni tacho). */
  function sacarPerdidos() {
    for (const id of idsPerdidos) quitar(id);
  }

  function confirmar() {
    setError("");
    startTransition(async () => {
      const resultado = await crearPedido({
        items: renglones.map((r) => ({
          productoId: r.producto.id,
          cantidad: r.item.cantidad,
        })),
        cuentaId: eligioOtro ? null : cuentaId,
        direccionEntrega: eligioOtro ? direccion : null,
        notasCliente: notas,
      });

      if ("error" in resultado) {
        setError(resultado.error);
        // La tienda se refresca: si el error fue por stock, el cliente ve el
        // catálogo actualizado detrás del modal en vez de volver a intentar.
        router.refresh();
        return;
      }

      // El pedido ya existe y tiene la mercadería apartada: el carrito cumplió
      // su función y se vacía para que no quede un duplicado listo para
      // reservar de nuevo.
      vaciar();
      setCreado({ id: resultado.pedidoId, numero: resultado.numero, total: resultado.total });
      router.refresh();
    });
  }

  function cerrar() {
    setAbierto(false);
    setError("");
    // Con el pedido ya creado, cerrar lleva a su ficha: ahí puede pagar más
    // tarde, ver la cuenta regresiva de la reserva y cancelarlo.
    if (creado) {
      const destino = `/portal/tienda/pedidos/${creado.id}`;
      setCreado(null);
      router.push(destino);
    }
  }

  // El carrito vacío no muestra barra, pero el componente NO puede desaparecer
  // mientras haya un pedido recién creado: `confirmar()` vacía el carrito
  // (unidades → 0) en el mismo render en que setea `creado`, así que un guard
  // sobre `unidades` desmontaba el modal justo cuando tenía que mostrar
  // "Pedido #N confirmado" y las opciones de pago. El cliente veía el modal
  // cerrarse solo y creía que la compra había fallado.
  const hayCarrito = items.length > 0;
  if (!hayCarrito && !creado) return null;

  return (
    <>
      {hayCarrito && (
        <div className="fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 px-4 lg:bottom-6">
          <div className="mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl border border-white/10 bg-industrial-950/95 px-4 py-3 shadow-2xl backdrop-blur-xl">
            <div className="min-w-0">
              {unidadesVendibles > 0 ? (
                <>
                  <p className="text-xs text-slate-300">
                    {unidadesVendibles} artículo{unidadesVendibles === 1 ? "" : "s"} en tu carrito
                  </p>
                  <p className="font-mono text-lg font-bold tabular-nums text-white">
                    {pesos(total)}
                  </p>
                </>
              ) : (
                <p className="text-xs text-amber-200">
                  Lo que tenías en el carrito ya no está disponible
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setAbierto(true)}
              className="portal-action portal-action-primary shrink-0"
            >
              <ShoppingCart className="h-4 w-4" aria-hidden="true" />
              Ver carrito
            </button>
          </div>
        </div>
      )}

      {abierto && (
        <Modal
          open
          onClose={cerrar}
          size="lg"
          title={creado ? `Pedido #${creado.numero} confirmado` : "Tu carrito"}
          description={
            creado
              ? "Te guardamos la mercadería. Elegí cómo querés pagarlo."
              : `${unidadesVendibles} artículo${unidadesVendibles === 1 ? "" : "s"} · Total ${pesos(total)}`
          }
        >
          {creado ? (
            <div className="space-y-5">
              <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-100">
                Tu pedido quedó registrado y la mercadería está apartada a tu nombre. Si no llegás a
                pagar ahora, podés hacerlo desde{" "}
                <Link href="/portal/tienda/pedidos" className="underline underline-offset-2">
                  Mis pedidos
                </Link>{" "}
                antes de que venza la reserva.
              </div>

              <OpcionesPagoPedido
                pedidoId={creado.id}
                numero={creado.numero}
                total={creado.total}
                onCambio={() => router.refresh()}
              />
            </div>
          ) : (
            <div className="space-y-5">
              {error && (
                <p
                  role="alert"
                  className="rounded-lg border border-amber-700/60 bg-amber-900/30 px-4 py-3 text-sm text-amber-100"
                >
                  {error}
                </p>
              )}

              {perdidos > 0 && (
                <div className="space-y-3 rounded-lg border border-amber-700/60 bg-amber-900/30 px-4 py-3">
                  <p className="text-sm text-amber-100">
                    {perdidos} producto{perdidos === 1 ? "" : "s"} de tu carrito ya no está
                    disponible y lo sacamos del total.
                  </p>
                  {/* Sin este botón el renglón no tiene tacho (no se lista) y el
                      carrito queda con un ítem imborrable hasta cerrar la pestaña. */}
                  <button type="button" onClick={sacarPerdidos} className="portal-action w-full">
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Sacarlo{perdidos === 1 ? "" : "s"} del carrito
                  </button>
                </div>
              )}

              {bloqueado ? (
                <div className="space-y-4">
                  <p className="rounded-lg border border-amber-700/60 bg-amber-900/30 px-4 py-3 text-sm text-amber-100">
                    {mensajeBloqueo}
                  </p>
                  <Link href="/portal/pagos" className="portal-action portal-action-primary w-full">
                    Ir a Mis pagos
                  </Link>
                </div>
              ) : (
                <>
                  {hayExcedidos && (
                    <div
                      role="alert"
                      className="space-y-1.5 rounded-lg border border-amber-700/60 bg-amber-900/30 px-4 py-3 text-sm text-amber-100"
                    >
                      <p className="font-semibold">
                        Hay renglones que comparten mercadería y no entran juntos
                      </p>
                      <ul role="list" className="space-y-1 text-xs">
                        {excedidos.map((renglon) => (
                          <li key={renglon.productoId}>
                            <span className="font-semibold">{renglon.nombre}</span>: bajalo a{" "}
                            {renglon.tope} o menos
                            {renglon.limitadoPor.length > 0 &&
                              ` — se arma con ${renglon.limitadoPor.join(" y ")}, y el resto de tu carrito ya se los lleva`}
                            .
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <ul className="space-y-2" role="list">
                    {renglones.map(({ item, producto, limite }) => (
                      <li key={producto.id} className="portal-row px-3 py-2.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-white">{producto.nombre}</p>
                            <p className="font-mono text-xs tabular-nums text-slate-300">
                              {pesos(producto.precio)} c/u
                            </p>
                          </div>
                          <p className="shrink-0 font-mono text-sm font-bold tabular-nums text-white">
                            {pesos(producto.precio * item.cantidad)}
                          </p>
                        </div>

                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => fijarCantidad(producto.id, item.cantidad - 1)}
                            className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-600 text-slate-200 hover:bg-slate-700"
                          >
                            <Minus className="h-4 w-4" aria-hidden="true" />
                            <span className="sr-only">Quitar una unidad de {producto.nombre}</span>
                          </button>
                          <span className="min-w-[2.5rem] text-center font-mono tabular-nums text-white">
                            {item.cantidad}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              fijarCantidad(producto.id, item.cantidad + 1, limite.tope)
                            }
                            disabled={item.cantidad >= limite.tope}
                            className="flex h-11 w-11 items-center justify-center rounded-lg border border-slate-600 text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                          >
                            <Plus className="h-4 w-4" aria-hidden="true" />
                            <span className="sr-only">Sumar una unidad de {producto.nombre}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => quitar(producto.id)}
                            className="ml-auto flex h-11 w-11 items-center justify-center rounded-lg text-slate-300 hover:bg-slate-700 hover:text-white"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                            <span className="sr-only">Sacar {producto.nombre} del carrito</span>
                          </button>
                        </div>

                        {item.cantidad >= limite.tope && (
                          <p className="mt-1 text-xs text-amber-200">
                            {limite.limitadoPor.length > 0
                              ? `Es todo lo que entra: se arma con ${limite.limitadoPor.join(" y ")}, que el resto del carrito ya se lleva.`
                              : "Es todo lo que nos queda de este producto."}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>

                  {necesitaInstalacion && (
                    <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-900/50 p-4">
                      <p className="text-sm text-slate-200">
                        Alguno de estos productos lo instalamos nosotros. ¿Dónde va?
                      </p>

                      <FormField label="Instalación">
                        {(field) => (
                          <Select
                            {...field}
                            value={cuentaId}
                            onChange={(e) => setCuentaId(e.target.value)}
                          >
                            {cuentas.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.descripcion}
                              </option>
                            ))}
                            <option value={OTRO_DOMICILIO}>Otro domicilio</option>
                          </Select>
                        )}
                      </FormField>

                      {eligioOtro && (
                        <FormField
                          label="Domicilio donde instalamos"
                          required
                          hint="Calle, número y localidad. Lo coordinamos con vos antes de ir."
                        >
                          {(field) => (
                            <Input
                              {...field}
                              value={direccion}
                              onChange={(e) => setDireccion(e.target.value)}
                              maxLength={300}
                              placeholder="Rawson 255, Victoria"
                            />
                          )}
                        </FormField>
                      )}
                    </div>
                  )}

                  <FormField label="¿Querés aclararnos algo?" hint="Opcional.">
                    {(field) => (
                      <Textarea
                        {...field}
                        value={notas}
                        onChange={(e) => setNotas(e.target.value)}
                        rows={2}
                        maxLength={1000}
                        placeholder="Prefiero que vengan por la mañana"
                      />
                    )}
                  </FormField>

                  <div className="flex items-baseline justify-between gap-3 border-t border-slate-700 pt-4">
                    <span className="text-sm text-slate-200">Total</span>
                    <span className="font-mono text-2xl font-bold tabular-nums text-white">
                      {pesos(total)}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={confirmar}
                    disabled={
                      isPending ||
                      renglones.length === 0 ||
                      hayExcedidos ||
                      (eligioOtro && necesitaInstalacion && direccion.trim().length < 5)
                    }
                    className="portal-action portal-action-primary w-full"
                  >
                    {isPending ? "Confirmando…" : "Confirmar pedido"}
                  </button>
                  <p className="text-center text-xs text-slate-300">
                    Al confirmar te apartamos la mercadería y pasás a elegir cómo pagar.
                  </p>
                </>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
