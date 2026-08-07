"use client";

import { useActionState, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Boxes, CheckCircle2, CircleSlash, PackageSearch, Plus, Trash2, Wrench, X } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Textarea from "@/components/ui/Textarea";
import { cn } from "@/lib/ui/cn";
import { pesos } from "@/lib/constants/servicios";
import {
  CATEGORIA_PRODUCTO_LABEL,
  NIVEL_STOCK,
  TIPO_MOVIMIENTO_LABEL,
  cantidadConSigno,
  nivelStockConfig,
} from "@/lib/constants/stock";
import {
  actualizarProducto,
  ajustarStock,
  crearProducto,
  getComponentesKit,
  getKardexProducto,
  guardarComponenteKit,
  quitarComponenteKit,
  registrarIngresoStock,
} from "@/lib/actions/productos";
import { CamposProducto, FlagCheckbox, type ValoresProducto } from "./ProductoFormFields";
import type { ComponenteFila, MovimientoFila, ProductoFila } from "./tipos";

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors";

type EstadoAccion = {
  ok?: boolean;
  error?: string;
  mensaje?: string;
  /** Eco de lo tipeado cuando la acción falla. Ver `EstadoAccion` en src/lib/actions/productos.ts. */
  valores?: Record<string, string>;
};

/** Ficha guardada → valores del formulario (todo string, como el DOM). */
function valoresDeProducto(p: ProductoFila): ValoresProducto {
  return {
    nombre: p.nombre,
    descripcion: p.descripcion ?? "",
    categoria: p.categoria,
    precioVenta: String(p.precioVenta),
    costoReferencia: p.costoReferencia === null ? "" : String(p.costoReferencia),
    stockMinimo: String(p.stockMinimo),
    imagenUrl: p.imagenUrl ?? "",
    requiereInstalacion: p.requiereInstalacion,
  };
}

/**
 * Eco del intento fallido → valores del formulario. Los checkboxes llegan como
 * "on" o directamente no llegan, igual que en el FormData.
 */
function valoresDelEco(eco: Record<string, string>): ValoresProducto {
  return {
    nombre: eco.nombre,
    descripcion: eco.descripcion,
    categoria: eco.categoria,
    precioVenta: eco.precio_venta,
    costoReferencia: eco.costo_referencia,
    stockMinimo: eco.stock_minimo,
    imagenUrl: eco.imagen_url,
    requiereInstalacion: eco.requiere_instalacion === "on",
  };
}

type Dialogo =
  | { tipo: "nuevo" }
  | { tipo: "editar"; producto: ProductoFila }
  | { tipo: "ingreso"; producto: ProductoFila }
  | { tipo: "ajuste"; producto: ProductoFila }
  | { tipo: "kardex"; producto: ProductoFila }
  | { tipo: "componentes"; producto: ProductoFila }
  | null;

const TODAS = "TODAS";

// ── Celdas ──────────────────────────────────────────────────────────────────

/**
 * Nivel de stock con los TRES canales: color (punto + texto), icono y palabra.
 * El icono va `aria-hidden`: quien usa lector de pantalla lee la etiqueta.
 */
function NivelStockCelda({ producto }: { producto: ProductoFila }) {
  const cfg = nivelStockConfig(producto.nivel);
  const Icono = cfg.icon;
  return (
    <span className="inline-flex items-center gap-1.5" title={cfg.ayuda}>
      <span className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", cfg.ledCls)} aria-hidden="true" />
      <Icono className={cn("h-3.5 w-3.5 flex-shrink-0", cfg.cls)} aria-hidden="true" strokeWidth={2.4} />
      <span className={cn("text-xs font-semibold", cfg.cls)}>{cfg.label}</span>
    </span>
  );
}

/** Estado comercial del producto con los tres canales. */
function EstadoProducto({ activo }: { activo: boolean }) {
  const Icono = activo ? CheckCircle2 : CircleSlash;
  return (
    <Badge variant={activo ? "success" : "neutral"} className="gap-1">
      <Icono className="h-3 w-3" aria-hidden="true" strokeWidth={2.4} />
      {activo ? "Se vende" : "Discontinuado"}
    </Badge>
  );
}

function Numero({ valor, tono }: { valor: number; tono?: string }) {
  return <span className={cn("font-mono tabular-nums", tono ?? "text-slate-300")}>{valor}</span>;
}

/**
 * Un kit no tiene stock propio y el número correcto para esas celdas no es 0:
 * es "no aplica". Un cero se lee como "se quedó sin nada" y manda a reponer un
 * producto que no se repone nunca. El texto sr-only lleva el significado, que
 * el guion solo no transmite.
 */
function SinStockPropio() {
  return (
    <span className="font-mono text-slate-400" title="Un kit no tiene stock propio: se arma con sus componentes.">
      <span aria-hidden="true">—</span>
      <span className="sr-only">No aplica: es un kit y se arma con sus componentes</span>
    </span>
  );
}

function StockPropio({ producto }: { producto: ProductoFila }) {
  return producto.esKit ? <SinStockPropio /> : <Numero valor={producto.stock} />;
}

/**
 * Marcas de lo que el producto ES, más allá de su categoría comercial: si se
 * arma con partes y si además es un insumo que consume el técnico. Las dos
 * cambian por completo de dónde sale y a dónde va su stock, así que tienen que
 * verse en el listado y no sólo al abrir un diálogo.
 *
 * Triple canal (WCAG 2.2 AA — 1.4.1): color, icono y TEXTO. El icono va
 * `aria-hidden`; el significado lo lleva la palabra.
 */
function MarcasProducto({ producto }: { producto: ProductoFila }) {
  if (!producto.esKit && !producto.materialNombre) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
      {producto.esKit && (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-violet-300">
          <Boxes className="h-3.5 w-3.5 shrink-0" aria-hidden="true" strokeWidth={2.4} />
          Kit de {producto.componentes} componente{producto.componentes === 1 ? "" : "s"}
        </span>
      )}
      {producto.materialNombre && (
        <span className="inline-flex items-center gap-1 text-xs text-sky-300">
          <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" strokeWidth={2.4} />
          Insumo de OT: {producto.materialNombre}
        </span>
      )}
    </p>
  );
}

// ── Mensajes de formulario ──────────────────────────────────────────────────

/**
 * Error de una acción, dentro del formulario.
 *
 * Se trae solo a la vista: el mensaje se pinta ARRIBA del form y el alta entra
 * en un modal con scroll propio. Sin esto, quien manda desde el celular con el
 * pulgar abajo de todo no ve nada cambiar y vuelve a apretar.
 *
 * El éxito NO se muestra acá: el diálogo se cierra y el aviso queda en la
 * pantalla de atrás, junto a la tabla ya actualizada (ver `cerrarConExito`).
 */
function MensajeAccion({ estado }: { estado: EstadoAccion | null }) {
  const ref = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!estado?.error) return;
    ref.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    ref.current?.focus?.();
  }, [estado]);

  if (!estado?.error) return null;
  return (
    <p
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200 outline-none"
    >
      {estado.error}
    </p>
  );
}

/**
 * Cierra el diálogo cuando la acción salió bien y le pasa el mensaje a la
 * pantalla de atrás. Vive acá y no en cada diálogo para que ninguno se olvide:
 * un modal que queda abierto después de guardar muestra los números viejos que
 * capturó al abrirse, contradice a su propio mensaje de éxito y empuja a
 * reenviar — que en un ingreso de stock suma la mercadería dos veces.
 */
function useCerrarAlGuardar(estado: EstadoAccion | null, onExito: (mensaje: string) => void) {
  useEffect(() => {
    if (estado?.ok) onExito(estado.mensaje ?? "Listo.");
  }, [estado, onExito]);
}

function BotonEnviar({ pendiente, children }: { pendiente: boolean; children: string }) {
  return (
    <button
      type="submit"
      disabled={pendiente}
      className={cn(btn, "w-full bg-orange-500 text-slate-900 hover:bg-orange-400 disabled:opacity-60")}
    >
      {pendiente ? "Guardando…" : children}
    </button>
  );
}

// ── Listado ─────────────────────────────────────────────────────────────────

export function CatalogoProductos({ productos }: { productos: ProductoFila[] }) {
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [categoria, setCategoria] = useState<string>(TODAS);
  const [soloFaltante, setSoloFaltante] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  // Estable: los diálogos la pasan a un efecto y una identidad nueva por render
  // lo dispararía de nuevo.
  const cerrarConExito = useCallback((mensaje: string) => {
    setAviso(mensaje);
    setDialogo(null);
  }, []);

  const abrir = (d: Dialogo) => {
    setAviso(null);
    setDialogo(d);
  };

  /**
   * "Con faltante" = el producto SE VENDE y su nivel no es NORMAL (se quedó sin
   * unidades libres o el stock físico tocó el mínimo). El `activo` no es un
   * detalle: un producto discontinuado en cero no es un pendiente del depósito,
   * y sin ese filtro el contador de acá diría un número y el badge del menú
   * lateral otro (ver la subquery `stock_bajo` en src/lib/admin-counts.ts).
   */
  const tieneFaltante = (p: ProductoFila) => p.activo && p.nivel !== "NORMAL";

  const filtrados = useMemo(
    () =>
      productos.filter((p) => {
        if (categoria !== TODAS && p.categoria !== categoria) return false;
        if (soloFaltante && !tieneFaltante(p)) return false;
        return true;
      }),
    [productos, categoria, soloFaltante],
  );

  const conFaltante = productos.filter(tieneFaltante).length;

  /*
    Un KIT no ofrece "Ingreso" ni "Ajustar": no tiene stock propio y esos
    movimientos los rechaza el servidor (ver src/lib/stock-tx.ts). Mostrar un
    botón que siempre falla es peor que no mostrarlo — el operador aprende a
    ignorar los errores. Lo que se le ofrece en su lugar es la receta, que es
    donde el stock de un kit realmente se resuelve.
  */
  const acciones = (p: ProductoFila, ancho: string) => (
    <div className={cn("flex flex-wrap gap-1.5", ancho === "fila" ? "justify-end" : "")}>
      {!p.esKit && (
        <>
          <button
            type="button"
            onClick={() => abrir({ tipo: "ingreso", producto: p })}
            className={cn(btn, ancho === "card" && "flex-1", "bg-emerald-900/50 text-emerald-200 hover:bg-emerald-900/80")}
          >
            Ingreso<span className="sr-only"> de stock de {p.nombre}</span>
          </button>
          <button
            type="button"
            onClick={() => abrir({ tipo: "ajuste", producto: p })}
            className={cn(btn, ancho === "card" && "flex-1", "bg-amber-900/50 text-amber-200 hover:bg-amber-900/80")}
          >
            Ajustar<span className="sr-only"> el stock de {p.nombre}</span>
          </button>
        </>
      )}
      <button
        type="button"
        onClick={() => abrir({ tipo: "componentes", producto: p })}
        className={cn(btn, ancho === "card" && "flex-1", "bg-slate-700 text-slate-200 hover:bg-slate-600")}
      >
        Componentes<span className="sr-only"> de {p.nombre}</span>
      </button>
      <button
        type="button"
        onClick={() => abrir({ tipo: "kardex", producto: p })}
        className={cn(btn, ancho === "card" && "flex-1", "bg-slate-700 text-slate-200 hover:bg-slate-600")}
      >
        Kardex<span className="sr-only"> de {p.nombre}</span>
      </button>
      <button
        type="button"
        onClick={() => abrir({ tipo: "editar", producto: p })}
        className={cn(btn, ancho === "card" && "flex-1", "bg-slate-700 text-slate-200 hover:bg-slate-600")}
      >
        Editar<span className="sr-only"> {p.nombre}</span>
      </button>
    </div>
  );

  const columnas: Column<ProductoFila>[] = [
    {
      id: "sku",
      header: "SKU",
      cell: (p) => <span className="font-mono text-xs text-slate-300">{p.sku}</span>,
    },
    {
      id: "nombre",
      header: "Producto",
      cell: (p) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{p.nombre}</p>
          <p className="text-xs text-slate-400">
            {CATEGORIA_PRODUCTO_LABEL[p.categoria] ?? p.categoria}
            {p.requiereInstalacion && " · con instalación"}
          </p>
          <MarcasProducto producto={p} />
        </div>
      ),
    },
    {
      id: "precio",
      header: "Precio",
      align: "right",
      cell: (p) => <span className="font-mono tabular-nums text-white">{pesos(p.precioVenta)}</span>,
    },
    { id: "stock", header: "Depósito", align: "right", cell: (p) => <StockPropio producto={p} /> },
    {
      id: "reservado",
      header: "Reservado",
      align: "right",
      cell: (p) =>
        p.esKit ? (
          <SinStockPropio />
        ) : (
          <Numero valor={p.stockReservado} tono={p.stockReservado > 0 ? "text-sky-300" : "text-slate-500"} />
        ),
    },
    {
      id: "disponible",
      header: "Disponible",
      align: "right",
      cell: (p) => <Numero valor={p.disponible} tono="text-white" />,
    },
    { id: "nivel", header: "Stock", cell: (p) => <NivelStockCelda producto={p} /> },
    { id: "estado", header: "Estado", cell: (p) => <EstadoProducto activo={p.activo} /> },
    {
      id: "acciones",
      header: "Acciones",
      srOnlyHeader: true,
      align: "right",
      cell: (p) => acciones(p, "fila"),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <FormField label="Categoría" className="w-auto min-w-[12rem]">
            {(field) => (
              <Select {...field} value={categoria} onChange={(e) => setCategoria(e.target.value)}>
                <option value={TODAS}>Todas</option>
                {Object.entries(CATEGORIA_PRODUCTO_LABEL).map(([valor, etiqueta]) => (
                  <option key={valor} value={valor}>
                    {etiqueta}
                  </option>
                ))}
              </Select>
            )}
          </FormField>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-lg border border-slate-700 bg-slate-900/50 px-3">
            <input
              type="checkbox"
              checked={soloFaltante}
              onChange={(e) => setSoloFaltante(e.target.checked)}
              className="h-5 w-5 flex-shrink-0 accent-orange-500"
            />
            <span className="text-sm text-slate-200">
              Solo con faltante
              <span className="ml-1.5 text-xs text-slate-400">({conFaltante})</span>
            </span>
          </label>
        </div>

        <button
          type="button"
          onClick={() => abrir({ tipo: "nuevo" })}
          className={cn(btn, "bg-orange-500 text-slate-900 hover:bg-orange-400")}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Nuevo producto
        </button>
      </div>

      {/*
        El aviso de éxito vive ACÁ y no adentro del diálogo: al cerrarse el modal
        queda a la vista junto a la tabla ya revalidada, así el mensaje y los
        números que se leen abajo cuentan la misma historia.
      */}
      {aviso && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200"
        >
          <p className="min-w-0 flex-1">{aviso}</p>
          <button
            type="button"
            onClick={() => setAviso(null)}
            className="-m-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg text-emerald-300 hover:bg-emerald-900/40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Cerrar el aviso</span>
          </button>
        </div>
      )}

      <p className="text-sm text-slate-400" role="status">
        {filtrados.length} de {productos.length} producto{productos.length === 1 ? "" : "s"}.
      </p>

      <DataTable
        columns={columnas}
        rows={filtrados}
        keyExtractor={(p) => p.id}
        caption="Catálogo de la tienda: SKU, producto, precio, stock del depósito, reservado, disponible, nivel de stock y estado comercial"
        emptyState={
          productos.length === 0 ? (
            <EmptyState
              icon={PackageSearch}
              title="La tienda está vacía"
              description="Cargá el primer producto para poder ofrecerlo a los clientes."
              action={{ label: "Nuevo producto", onClick: () => abrir({ tipo: "nuevo" }) }}
            />
          ) : (
            <EmptyState
              icon={PackageSearch}
              title="Ningún producto entra en el filtro"
              description="Probá con otra categoría o destildá “Solo con faltante”."
            />
          )
        }
        renderCard={(p) => (
          <Card className="p-4">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-white">{p.nombre}</p>
                <p className="font-mono text-xs text-slate-400">{p.sku}</p>
                <MarcasProducto producto={p} />
              </div>
              <EstadoProducto activo={p.activo} />
            </div>
            <dl className="mb-3 grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-slate-500">Precio</dt>
                <dd className="font-mono tabular-nums text-white">{pesos(p.precioVenta)}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Categoría</dt>
                <dd className="text-slate-300">{CATEGORIA_PRODUCTO_LABEL[p.categoria] ?? p.categoria}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Depósito</dt>
                <dd>
                  <StockPropio producto={p} />
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Reservado</dt>
                <dd>
                  {p.esKit ? (
                    <SinStockPropio />
                  ) : (
                    <Numero valor={p.stockReservado} tono={p.stockReservado > 0 ? "text-sky-300" : "text-slate-500"} />
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Disponible</dt>
                <dd>
                  <Numero valor={p.disponible} tono="text-white" />
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Stock</dt>
                <dd>
                  <NivelStockCelda producto={p} />
                </dd>
              </div>
            </dl>
            {acciones(p, "card")}
          </Card>
        )}
      />

      {dialogo?.tipo === "nuevo" && (
        <DialogoNuevo onClose={() => setDialogo(null)} onExito={cerrarConExito} />
      )}
      {dialogo?.tipo === "editar" && (
        <DialogoEditar
          producto={dialogo.producto}
          onClose={() => setDialogo(null)}
          onExito={cerrarConExito}
        />
      )}
      {dialogo?.tipo === "ingreso" && (
        <DialogoIngreso
          producto={dialogo.producto}
          onClose={() => setDialogo(null)}
          onExito={cerrarConExito}
        />
      )}
      {dialogo?.tipo === "ajuste" && (
        <DialogoAjuste
          producto={dialogo.producto}
          onClose={() => setDialogo(null)}
          onExito={cerrarConExito}
        />
      )}
      {dialogo?.tipo === "kardex" && (
        <DialogoKardex producto={dialogo.producto} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "componentes" && (
        <DialogoComponentes
          producto={dialogo.producto}
          onClose={() => setDialogo(null)}
          onExito={cerrarConExito}
        />
      )}
    </div>
  );
}

// ── Alta ────────────────────────────────────────────────────────────────────

function DialogoNuevo({
  onClose,
  onExito,
}: {
  onClose: () => void;
  onExito: (mensaje: string) => void;
}) {
  // El tipo se fija acá porque `accionAdmin` ensancha el retorno con su propio
  // `{ error }` de "sin permisos", que no trae el resto del contrato.
  const [estado, accion, pendiente] = useActionState<EstadoAccion | null, FormData>(
    crearProducto,
    null,
  );
  useCerrarAlGuardar(estado, onExito);

  // Si la acción falló, los campos se repueblan con lo que había tipeado.
  const eco = estado?.valores;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Nuevo producto"
      description="El SKU es la etiqueta con la que se identifica la caja en el depósito y queda escrito en los pedidos: no se puede cambiar después."
    >
      <form action={accion} className="space-y-4">
        <MensajeAccion estado={estado} />

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="SKU" required hint="MAYÚSCULAS, números y guiones. No se edita después.">
            {(field) => (
              <Input
                {...field}
                name="sku"
                required
                maxLength={30}
                placeholder="SENS-PIR-01"
                className="font-mono"
                defaultValue={eco?.sku ?? ""}
              />
            )}
          </FormField>

          <FormField
            label="Stock inicial"
            hint="Lo que ya hay en el depósito. Queda registrado como ingreso en el kardex."
          >
            {(field) => (
              <Input
                {...field}
                name="stock_inicial"
                type="number"
                min={0}
                max={999999}
                step={1}
                defaultValue={eco?.stock_inicial ?? "0"}
              />
            )}
          </FormField>
        </div>

        <CamposProducto valores={eco ? valoresDelEco(eco) : { requiereInstalacion: true }} />

        <BotonEnviar pendiente={pendiente}>Crear producto</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Edición ─────────────────────────────────────────────────────────────────

function DialogoEditar({
  producto,
  onClose,
  onExito,
}: {
  producto: ProductoFila;
  onClose: () => void;
  onExito: (mensaje: string) => void;
}) {
  const [estado, accion, pendiente] = useActionState<EstadoAccion | null, FormData>(
    actualizarProducto,
    null,
  );
  useCerrarAlGuardar(estado, onExito);

  const eco = estado?.valores;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Editar ${producto.nombre}`}
      description={`SKU ${producto.sku} · ${producto.stock} en el depósito. El stock se mueve desde “Ingreso” y “Ajustar”, no desde acá.`}
    >
      <form action={accion} className="space-y-4">
        <input type="hidden" name="id" value={producto.id} />
        <MensajeAccion estado={estado} />

        <CamposProducto
          valores={eco ? valoresDelEco(eco) : valoresDeProducto(producto)}
          esKit={producto.esKit}
        />

        <FlagCheckbox
          name="activo"
          label="Se sigue vendiendo"
          ayuda="Desmarcado: sale de la tienda. El stock que quede en el depósito no se toca."
          defaultChecked={eco ? eco.activo === "on" : producto.activo}
        />

        <BotonEnviar pendiente={pendiente}>Guardar cambios</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Ingreso de stock ────────────────────────────────────────────────────────

/**
 * Los rótulos van en `text-slate-400` y no en el `text-slate-500` de las tarjetas
 * del listado: acá el fondo es el `bg-slate-800` del modal, donde slate-500 da
 * ~3.1:1 y no llega al 4.5:1 que WCAG 2.2 AA (1.4.3) pide para texto de 12px.
 */
function ResumenStock({ producto }: { producto: ProductoFila }) {
  return (
    <dl className="grid grid-cols-3 gap-2 rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5 text-xs">
      <div>
        <dt className="text-slate-400">En el depósito</dt>
        <dd className="font-mono tabular-nums text-white">{producto.stock}</dd>
      </div>
      <div>
        <dt className="text-slate-400">Reservado</dt>
        <dd className="font-mono tabular-nums text-sky-300">{producto.stockReservado}</dd>
      </div>
      <div>
        <dt className="text-slate-400">Disponible</dt>
        <dd className="font-mono tabular-nums text-white">{producto.disponible}</dd>
      </div>
    </dl>
  );
}

function DialogoIngreso({
  producto,
  onClose,
  onExito,
}: {
  producto: ProductoFila;
  onClose: () => void;
  onExito: (mensaje: string) => void;
}) {
  const [estado, accion, pendiente] = useActionState(
    async (_prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> =>
      registrarIngresoStock({
        productoId: producto.id,
        cantidad: Number(formData.get("cantidad")),
        motivo: String(formData.get("motivo") ?? ""),
      }),
    null,
  );
  useCerrarAlGuardar(estado, onExito);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Ingreso de ${producto.nombre}`}
      description="Mercadería que entra al depósito: una compra a proveedor o una devolución. Queda registrada en el kardex."
    >
      <form action={accion} className="space-y-4">
        <MensajeAccion estado={estado} />
        <ResumenStock producto={producto} />

        <FormField label="Unidades que entran" required>
          {(field) => (
            <Input {...field} name="cantidad" type="number" min={1} max={999999} step={1} required placeholder="12" />
          )}
        </FormField>

        <FormField label="Motivo" hint="Remito, proveedor, lo que ayude a reconstruirlo después.">
          {(field) => (
            <Textarea {...field} name="motivo" rows={2} maxLength={500} placeholder="Remito 0001-00045 — Alonso Seguridad" />
          )}
        </FormField>

        <BotonEnviar pendiente={pendiente}>Registrar ingreso</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Ajuste de stock ─────────────────────────────────────────────────────────

function DialogoAjuste({
  producto,
  onClose,
  onExito,
}: {
  producto: ProductoFila;
  onClose: () => void;
  onExito: (mensaje: string) => void;
}) {
  const [estado, accion, pendiente] = useActionState(
    async (_prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> =>
      ajustarStock({
        productoId: producto.id,
        nuevoStock: Number(formData.get("nuevo_stock")),
        // El número que este diálogo tiene A LA VISTA. Es la base del delta y la
        // condición que el UPDATE va a exigir: si el stock ya no vale esto, el
        // ajuste aborta en vez de restar la diferencia sobre otro número.
        stockVisto: producto.stock,
        motivo: String(formData.get("motivo") ?? ""),
      }),
    null,
  );
  useCerrarAlGuardar(estado, onExito);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Ajustar el stock de ${producto.nombre}`}
      description="Para cuando el depósito no coincide con el sistema: conteo, rotura o error de carga. Se escribe la diferencia en el kardex."
    >
      <form action={accion} className="space-y-4">
        <MensajeAccion estado={estado} />
        <ResumenStock producto={producto} />

        <FormField
          label="Unidades contadas"
          required
          hint="El número real que hay en el estante. El sistema calcula la diferencia."
        >
          {(field) => (
            <Input
              {...field}
              name="nuevo_stock"
              type="number"
              min={0}
              max={999999}
              step={1}
              required
              defaultValue={producto.stock}
            />
          )}
        </FormField>

        <FormField
          label="Motivo"
          required
          hint="Obligatorio: un ajuste sin explicación es un agujero que nadie puede auditar."
        >
          {(field) => (
            <Textarea
              {...field}
              name="motivo"
              rows={2}
              maxLength={500}
              required
              minLength={3}
              placeholder="Conteo del 07/08 — faltaba una unidad rota"
            />
          )}
        </FormField>

        {producto.stockReservado > 0 && (
          <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
            Hay {producto.stockReservado} unidad(es) reservadas por pedidos sin pagar. El stock no puede quedar por
            debajo de ese número: primero hay que cancelar esos pedidos.
          </p>
        )}

        <BotonEnviar pendiente={pendiente}>Registrar ajuste</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Kardex ──────────────────────────────────────────────────────────────────

function fechaHora(iso: string): string {
  return new Date(iso).toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function DialogoKardex({ producto, onClose }: { producto: ProductoFila; onClose: () => void }) {
  const [movimientos, setMovimientos] = useState<MovimientoFila[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vigente = true;
    getKardexProducto(producto.id, 20)
      .then((r) => {
        if (!vigente) return;
        if (r.error) setError(r.error);
        else setMovimientos(r.movimientos ?? []);
      })
      .catch(() => {
        if (vigente) setError("No se pudo leer el kardex. Reintentá en un momento.");
      });
    return () => {
      vigente = false;
    };
  }, [producto.id]);

  const columnas: Column<MovimientoFila>[] = [
    {
      id: "fecha",
      header: "Cuándo",
      cell: (m) => <span className="whitespace-nowrap text-xs text-slate-300">{fechaHora(m.creadoEl)}</span>,
    },
    {
      id: "tipo",
      header: "Tipo",
      cell: (m) => (
        <Badge variant={m.cantidad > 0 ? "success" : "warning"}>
          {TIPO_MOVIMIENTO_LABEL[m.tipo] ?? m.tipo}
        </Badge>
      ),
    },
    {
      id: "cantidad",
      header: "Cantidad",
      align: "right",
      cell: (m) => (
        <span className={cn("font-mono tabular-nums", m.cantidad > 0 ? "text-emerald-300" : "text-amber-300")}>
          {cantidadConSigno(m.cantidad)}
        </span>
      ),
    },
    {
      id: "resultante",
      header: "Quedó en",
      align: "right",
      cell: (m) => (
        <span className="font-mono tabular-nums text-white">
          {m.stockDespues}
          <span className="ml-1 font-sans text-xs text-slate-400">(venía de {m.stockAntes})</span>
        </span>
      ),
    },
    {
      id: "motivo",
      header: "Motivo",
      cell: (m) => <span className="text-xs text-slate-400">{m.motivo ?? "—"}</span>,
    },
    {
      id: "quien",
      header: "Quién",
      cell: (m) => <span className="text-xs text-slate-400">{m.registradoPor}</span>,
    },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Kardex de ${producto.nombre}`}
      description={`SKU ${producto.sku} · últimos 20 movimientos del stock físico. Las reservas de pedidos sin pagar no son movimientos: no entran acá.`}
    >
      {error ? (
        <p role="alert" className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200">
          {error}
        </p>
      ) : (
        <DataTable
          columns={columnas}
          rows={movimientos ?? []}
          keyExtractor={(m) => m.id}
          isLoading={movimientos === null}
          loadingRows={4}
          caption={`Movimientos de stock de ${producto.nombre}: cuándo, tipo, cantidad con signo, stock resultante, motivo y quién lo registró`}
          emptyState={
            <EmptyState
              title="Todavía no se movió"
              description="Cuando entre o salga mercadería, cada movimiento va a quedar acá con su stock antes y después."
            />
          }
          renderCard={(m) => (
            <Card className="p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <Badge variant={m.cantidad > 0 ? "success" : "warning"}>
                  {TIPO_MOVIMIENTO_LABEL[m.tipo] ?? m.tipo}
                </Badge>
                <span className={cn("font-mono tabular-nums text-sm", m.cantidad > 0 ? "text-emerald-300" : "text-amber-300")}>
                  {cantidadConSigno(m.cantidad)}
                </span>
              </div>
              <p className="text-xs text-slate-300">
                Quedó en <span className="font-mono tabular-nums text-white">{m.stockDespues}</span> (venía de{" "}
                {m.stockAntes})
              </p>
              {m.motivo && <p className="mt-1 text-xs text-slate-400">{m.motivo}</p>}
              {/* Quién y cuándo es el dato de auditoría del kardex, y ésta es la
                  única vista en celular: va al mismo slate-400 que el motivo. */}
              <p className="mt-1 text-xs text-slate-400">
                {fechaHora(m.creadoEl)} · {m.registradoPor}
              </p>
            </Card>
          )}
        />
      )}

      {/* Es el texto que desambigua el color del triple canal: no puede ser el
          menos legible del modal. */}
      <p className="mt-4 text-xs text-slate-400">
        Referencia de niveles: {NIVEL_STOCK.SIN_STOCK.label} = sin unidades libres · {NIVEL_STOCK.BAJO.label} = llegó al
        mínimo · {NIVEL_STOCK.NORMAL.label} = con margen.
      </p>
    </Modal>
  );
}

// ── Componentes de un kit ───────────────────────────────────────────────────

/**
 * Receta del kit: qué productos lo arman y en qué cantidad.
 *
 * Es el diálogo que convierte un producto en kit y al revés. Por eso explica lo
 * que está pasando en cada estado: sin componentes es un producto común con
 * stock propio, con componentes deja de tenerlo y su disponibilidad pasa a
 * salir de las partes. Ese cambio no se ve en la tabla de atrás hasta guardar,
 * así que el texto tiene que decirlo acá.
 *
 * La lista se relee del servidor después de cada cambio (`recargar`) en vez de
 * mantener un estado optimista: los números que importan —cuánto hay libre de
 * cada parte, para cuántos kits alcanza— dependen de reservas de otros clientes
 * que se mueven solas.
 */
function DialogoComponentes({
  producto,
  onClose,
  onExito,
}: {
  producto: ProductoFila;
  onClose: () => void;
  onExito: (mensaje: string) => void;
}) {
  const [componentes, setComponentes] = useState<ComponenteFila[] | null>(null);
  const [candidatos, setCandidatos] = useState<{ id: string; sku: string; nombre: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pendiente, setPendiente] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  const recargar = useCallback(async () => {
    const r = await getComponentesKit(producto.id);
    if (r.error) {
      setError(r.error);
      return;
    }
    setComponentes(r.componentes ?? []);
    setCandidatos(r.candidatos ?? []);
  }, [producto.id]);

  useEffect(() => {
    let vigente = true;
    getComponentesKit(producto.id)
      .then((r) => {
        if (!vigente) return;
        if (r.error) setError(r.error);
        else {
          setComponentes(r.componentes ?? []);
          setCandidatos(r.candidatos ?? []);
        }
      })
      .catch(() => {
        if (vigente) setError("No se pudo leer la receta del kit. Reintentá en un momento.");
      });
    return () => {
      vigente = false;
    };
  }, [producto.id]);

  /** Corre una acción, muestra su resultado y refresca la lista. */
  const ejecutar = async (accion: () => Promise<{ ok?: boolean; error?: string; mensaje?: string }>) => {
    setPendiente(true);
    setError(null);
    try {
      const r = await accion();
      if (r.error) {
        setError(r.error);
        return;
      }
      setAviso(r.mensaje ?? "Listo.");
      await recargar();
    } catch {
      setError("No se pudo guardar el cambio. Reintentá en un momento.");
    } finally {
      setPendiente(false);
    }
  };

  const guardar = (componenteId: string, cantidad: number) =>
    ejecutar(() => guardarComponenteKit({ kitId: producto.id, componenteId, cantidad }));

  const quitar = (filaId: string) => ejecutar(() => quitarComponenteKit(filaId));

  const enviarAlta = (formData: FormData) => {
    const componenteId = String(formData.get("componente_id") ?? "");
    const cantidad = Number(formData.get("cantidad"));
    if (!componenteId) {
      setError("Elegí qué producto sumar al kit.");
      return;
    }
    void guardar(componenteId, cantidad);
  };

  // Los que ya están en la receta no se ofrecen de nuevo: para cambiarles la
  // cantidad está el campo de su propia fila.
  const yaEnLaReceta = new Set((componentes ?? []).map((c) => c.componenteId));
  const disponiblesParaSumar = candidatos.filter((c) => !yaEnLaReceta.has(c.id));

  // El componente más escaso es el que fija cuántos kits se pueden armar: es la
  // misma cuenta que hace `disponibleDeKit` en el servidor, mostrada para que
  // se entienda de dónde sale el número.
  const armables =
    componentes && componentes.length > 0
      ? Math.min(...componentes.map((c) => c.alcanzaPara))
      : 0;
  const cuelloDeBotella =
    componentes && componentes.length > 0
      ? componentes.reduce((peor, c) => (c.alcanzaPara < peor.alcanzaPara ? c : peor))
      : null;

  const puedeSerKit = producto.stock === 0 && producto.stockReservado === 0;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Componentes de ${producto.nombre}`}
      description="Un producto con componentes es un KIT: no tiene stock propio, se arma con sus partes y venderlo las descuenta a ellas. Sin componentes, es un producto común que se cuenta en el estante."
    >
      <div className="space-y-4">
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200"
          >
            {error}
          </p>
        )}

        {aviso && (
          <p
            role="status"
            className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200"
          >
            {aviso}
          </p>
        )}

        {/*
          El aviso que evita el intento fallido: mientras el producto tenga
          unidades propias, cargarle receta está prohibido (las mismas unidades
          se contarían dos veces). Se dice ANTES de que apriete guardar.
        */}
        {!puedeSerKit && componentes?.length === 0 && (
          <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-sm text-amber-100">
            Este producto tiene {producto.stock} unidad(es) en el depósito
            {producto.stockReservado > 0 && ` y ${producto.stockReservado} reservada(s)`}. Para
            convertirlo en kit primero hay que descargarlas con un ajuste: un kit se arma con sus
            componentes y no puede tener stock propio, si no las mismas unidades quedarían contadas
            dos veces.
          </p>
        )}

        {componentes && componentes.length > 0 && (
          <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5">
            <p className="text-sm text-slate-200">
              Se pueden armar{" "}
              <span className="font-mono font-bold tabular-nums text-white">{armables}</span> kit
              {armables === 1 ? "" : "s"} con lo que hay hoy.
            </p>
            {cuelloDeBotella && (
              <p className="mt-1 text-xs text-slate-400">
                Lo limita {cuelloDeBotella.nombre}: quedan {cuelloDeBotella.disponibleComponente}{" "}
                libre(s) y cada kit lleva {cuelloDeBotella.cantidad}.
              </p>
            )}
          </div>
        )}

        <DataTable
          columns={[
            {
              id: "producto",
              header: "Componente",
              cell: (c: ComponenteFila) => (
                <div className="min-w-0">
                  <p className="font-medium text-white">{c.nombre}</p>
                  <p className="font-mono text-xs text-slate-400">{c.sku}</p>
                </div>
              ),
            },
            {
              id: "cantidad",
              header: "Por kit",
              align: "right",
              cell: (c: ComponenteFila) => (
                <CantidadComponente
                  componente={c}
                  pendiente={pendiente}
                  onGuardar={(cantidad) => void guardar(c.componenteId, cantidad)}
                />
              ),
            },
            {
              id: "libre",
              header: "Libres",
              align: "right",
              cell: (c: ComponenteFila) => (
                <span className="font-mono tabular-nums text-slate-300">
                  {c.disponibleComponente}
                </span>
              ),
            },
            {
              id: "alcanza",
              header: "Alcanza para",
              align: "right",
              cell: (c: ComponenteFila) => (
                <span
                  className={cn(
                    "font-mono tabular-nums",
                    c.alcanzaPara === 0 ? "text-red-300" : "text-white",
                  )}
                >
                  {c.alcanzaPara} kit{c.alcanzaPara === 1 ? "" : "s"}
                </span>
              ),
            },
            {
              id: "quitar",
              header: "Quitar",
              srOnlyHeader: true,
              align: "right",
              cell: (c: ComponenteFila) => (
                <button
                  type="button"
                  disabled={pendiente}
                  onClick={() => void quitar(c.id)}
                  className={cn(
                    btn,
                    "bg-slate-700 text-slate-200 hover:bg-red-900/60 disabled:opacity-60",
                  )}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">Quitar {c.nombre} del kit</span>
                </button>
              ),
            },
          ]}
          rows={componentes ?? []}
          keyExtractor={(c) => c.id}
          isLoading={componentes === null}
          loadingRows={3}
          caption={`Componentes de ${producto.nombre}: producto, unidades por kit, unidades libres, para cuántos kits alcanza y acción de quitar`}
          emptyState={
            <EmptyState
              icon={Boxes}
              title="Todavía no tiene componentes"
              description="Es un producto común: se cuenta en el estante y se vende de su propio stock. Sumale componentes solo si querés que se arme al momento de venderlo."
            />
          }
          renderCard={(c) => (
            <Card className="p-3">
              <div className="mb-2 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-white">{c.nombre}</p>
                  <p className="font-mono text-xs text-slate-400">{c.sku}</p>
                </div>
                <button
                  type="button"
                  disabled={pendiente}
                  onClick={() => void quitar(c.id)}
                  className={cn(
                    "-m-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-300 hover:bg-red-900/60 disabled:opacity-60",
                  )}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">Quitar {c.nombre} del kit</span>
                </button>
              </div>
              <p className="mb-2 text-xs text-slate-400">
                Quedan {c.disponibleComponente} libre(s) · alcanza para {c.alcanzaPara} kit
                {c.alcanzaPara === 1 ? "" : "s"}
              </p>
              <CantidadComponente
                componente={c}
                pendiente={pendiente}
                onGuardar={(cantidad) => void guardar(c.componenteId, cantidad)}
              />
            </Card>
          )}
        />

        {/*
          El alta va DESPUÉS de la lista: primero se ve qué hay, después se
          agrega. Con el producto todavía con stock propio no se ofrece — el
          aviso de arriba ya explicó qué hacer antes.
        */}
        {(puedeSerKit || (componentes?.length ?? 0) > 0) && disponiblesParaSumar.length > 0 && (
          <form action={enviarAlta} className="space-y-3 border-t border-slate-700 pt-4">
            <p className="text-sm font-medium text-slate-200">Sumar un componente</p>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
              <FormField label="Producto">
                {(field) => (
                  <Select {...field} name="componente_id" required defaultValue="">
                    <option value="" disabled>
                      Elegí un producto…
                    </option>
                    {disponiblesParaSumar.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nombre} ({c.sku})
                      </option>
                    ))}
                  </Select>
                )}
              </FormField>

              <FormField label="Unidades por kit" className="sm:w-36">
                {(field) => (
                  <Input
                    {...field}
                    name="cantidad"
                    type="number"
                    min={1}
                    max={999}
                    step={1}
                    required
                    defaultValue="1"
                  />
                )}
              </FormField>

              <button
                type="submit"
                disabled={pendiente}
                className={cn(
                  btn,
                  "bg-orange-500 text-slate-900 hover:bg-orange-400 disabled:opacity-60",
                )}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Agregar
              </button>
            </div>
          </form>
        )}

        {componentes !== null && disponiblesParaSumar.length === 0 && (
          <p className="border-t border-slate-700 pt-4 text-xs text-slate-400">
            No hay más productos para sumar. Los kits no pueden llevar otros kits: los componentes
            son siempre productos con stock propio.
          </p>
        )}

        <div className="flex justify-end border-t border-slate-700 pt-4">
          <button
            type="button"
            onClick={() => {
              // Si algo cambió, la tabla de atrás quedó vieja: se cierra con el
              // aviso, que es lo que dispara la revalidación de la pantalla.
              if (aviso) onExito(aviso);
              else onClose();
            }}
            className={cn(btn, "bg-slate-700 text-slate-200 hover:bg-slate-600")}
          >
            Listo
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Campo de cantidad de una parte, con su propio botón de guardar.
 *
 * Guarda al enviar y no al tipear: un `onChange` que dispara la acción
 * escribiría una fila de auditoría por cada tecla y, peor, dejaría el kit
 * pasando por cantidades intermedias (el 1 de "12") que cambian su
 * disponibilidad a la vista de la tienda.
 */
function CantidadComponente({
  componente,
  pendiente,
  onGuardar,
}: {
  componente: ComponenteFila;
  pendiente: boolean;
  onGuardar: (cantidad: number) => void;
}) {
  const [valor, setValor] = useState(String(componente.cantidad));
  const cambio = Number(valor) !== componente.cantidad && valor !== "";

  return (
    <div className="flex items-center justify-end gap-1.5">
      <label className="sr-only" htmlFor={`cantidad-${componente.id}`}>
        Unidades de {componente.nombre} por kit
      </label>
      <input
        id={`cantidad-${componente.id}`}
        type="number"
        min={1}
        max={999}
        step={1}
        value={valor}
        onChange={(e) => setValor(e.target.value)}
        className="h-11 w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 text-right font-mono tabular-nums text-white focus:border-orange-500 focus:outline-none"
      />
      {cambio && (
        <button
          type="button"
          disabled={pendiente}
          onClick={() => onGuardar(Number(valor))}
          className={cn(btn, "bg-orange-500 text-slate-900 hover:bg-orange-400 disabled:opacity-60")}
        >
          Guardar
          <span className="sr-only"> la cantidad de {componente.nombre}</span>
        </button>
      )}
    </div>
  );
}
