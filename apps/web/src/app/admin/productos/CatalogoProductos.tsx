"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { CheckCircle2, CircleSlash, PackageSearch, Plus } from "lucide-react";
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
  getKardexProducto,
  registrarIngresoStock,
} from "@/lib/actions/productos";
import { CamposProducto, FlagCheckbox } from "./ProductoFormFields";
import type { MovimientoFila, ProductoFila } from "./tipos";

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors";

type EstadoAccion = { ok?: boolean; error?: string; mensaje?: string };

type Dialogo =
  | { tipo: "nuevo" }
  | { tipo: "editar"; producto: ProductoFila }
  | { tipo: "ingreso"; producto: ProductoFila }
  | { tipo: "ajuste"; producto: ProductoFila }
  | { tipo: "kardex"; producto: ProductoFila }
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

// ── Mensajes de formulario ──────────────────────────────────────────────────

function MensajeAccion({ estado }: { estado: EstadoAccion | null }) {
  if (!estado) return null;
  if (estado.error) {
    return (
      <p role="alert" className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-sm text-red-200">
        {estado.error}
      </p>
    );
  }
  if (estado.ok && estado.mensaje) {
    return (
      <p role="status" className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200">
        {estado.mensaje}
      </p>
    );
  }
  return null;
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

  const acciones = (p: ProductoFila, ancho: string) => (
    <div className={cn("flex flex-wrap gap-1.5", ancho === "fila" ? "justify-end" : "")}>
      <button
        type="button"
        onClick={() => setDialogo({ tipo: "ingreso", producto: p })}
        className={cn(btn, ancho === "card" && "flex-1", "bg-emerald-900/50 text-emerald-200 hover:bg-emerald-900/80")}
      >
        Ingreso<span className="sr-only"> de stock de {p.nombre}</span>
      </button>
      <button
        type="button"
        onClick={() => setDialogo({ tipo: "ajuste", producto: p })}
        className={cn(btn, ancho === "card" && "flex-1", "bg-amber-900/50 text-amber-200 hover:bg-amber-900/80")}
      >
        Ajustar<span className="sr-only"> el stock de {p.nombre}</span>
      </button>
      <button
        type="button"
        onClick={() => setDialogo({ tipo: "kardex", producto: p })}
        className={cn(btn, ancho === "card" && "flex-1", "bg-slate-700 text-slate-200 hover:bg-slate-600")}
      >
        Kardex<span className="sr-only"> de {p.nombre}</span>
      </button>
      <button
        type="button"
        onClick={() => setDialogo({ tipo: "editar", producto: p })}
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
        </div>
      ),
    },
    {
      id: "precio",
      header: "Precio",
      align: "right",
      cell: (p) => <span className="font-mono tabular-nums text-white">{pesos(p.precioVenta)}</span>,
    },
    { id: "stock", header: "Depósito", align: "right", cell: (p) => <Numero valor={p.stock} /> },
    {
      id: "reservado",
      header: "Reservado",
      align: "right",
      cell: (p) => <Numero valor={p.stockReservado} tono={p.stockReservado > 0 ? "text-sky-300" : "text-slate-500"} />,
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
          onClick={() => setDialogo({ tipo: "nuevo" })}
          className={cn(btn, "bg-orange-500 text-slate-900 hover:bg-orange-400")}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Nuevo producto
        </button>
      </div>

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
              action={{ label: "Nuevo producto", onClick: () => setDialogo({ tipo: "nuevo" }) }}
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
                  <Numero valor={p.stock} />
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Reservado</dt>
                <dd>
                  <Numero valor={p.stockReservado} tono={p.stockReservado > 0 ? "text-sky-300" : "text-slate-500"} />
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

      {dialogo?.tipo === "nuevo" && <DialogoNuevo onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "editar" && (
        <DialogoEditar producto={dialogo.producto} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "ingreso" && (
        <DialogoIngreso producto={dialogo.producto} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "ajuste" && (
        <DialogoAjuste producto={dialogo.producto} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "kardex" && (
        <DialogoKardex producto={dialogo.producto} onClose={() => setDialogo(null)} />
      )}
    </div>
  );
}

// ── Alta ────────────────────────────────────────────────────────────────────

function DialogoNuevo({ onClose }: { onClose: () => void }) {
  const [estado, accion, pendiente] = useActionState(crearProducto, null);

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
              <Input {...field} name="sku" required maxLength={30} placeholder="SENS-PIR-01" className="font-mono" />
            )}
          </FormField>

          <FormField
            label="Stock inicial"
            hint="Lo que ya hay en el depósito. Queda registrado como ingreso en el kardex."
          >
            {(field) => (
              <Input {...field} name="stock_inicial" type="number" min={0} max={999999} step={1} defaultValue={0} />
            )}
          </FormField>
        </div>

        <CamposProducto valores={{ requiereInstalacion: true }} />

        <BotonEnviar pendiente={pendiente}>Crear producto</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Edición ─────────────────────────────────────────────────────────────────

function DialogoEditar({ producto, onClose }: { producto: ProductoFila; onClose: () => void }) {
  const [estado, accion, pendiente] = useActionState(actualizarProducto, null);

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
          valores={{
            nombre: producto.nombre,
            descripcion: producto.descripcion,
            categoria: producto.categoria,
            precioVenta: producto.precioVenta,
            costoReferencia: producto.costoReferencia,
            stockMinimo: producto.stockMinimo,
            imagenUrl: producto.imagenUrl,
            requiereInstalacion: producto.requiereInstalacion,
          }}
        />

        <FlagCheckbox
          name="activo"
          label="Se sigue vendiendo"
          ayuda="Desmarcado: sale de la tienda. El stock que quede en el depósito no se toca."
          defaultChecked={producto.activo}
        />

        <BotonEnviar pendiente={pendiente}>Guardar cambios</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Ingreso de stock ────────────────────────────────────────────────────────

function ResumenStock({ producto }: { producto: ProductoFila }) {
  return (
    <dl className="grid grid-cols-3 gap-2 rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5 text-xs">
      <div>
        <dt className="text-slate-500">En el depósito</dt>
        <dd className="font-mono tabular-nums text-white">{producto.stock}</dd>
      </div>
      <div>
        <dt className="text-slate-500">Reservado</dt>
        <dd className="font-mono tabular-nums text-sky-300">{producto.stockReservado}</dd>
      </div>
      <div>
        <dt className="text-slate-500">Disponible</dt>
        <dd className="font-mono tabular-nums text-white">{producto.disponible}</dd>
      </div>
    </dl>
  );
}

function DialogoIngreso({ producto, onClose }: { producto: ProductoFila; onClose: () => void }) {
  const [estado, accion, pendiente] = useActionState(
    async (_prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> =>
      registrarIngresoStock({
        productoId: producto.id,
        cantidad: Number(formData.get("cantidad")),
        motivo: String(formData.get("motivo") ?? ""),
      }),
    null,
  );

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

function DialogoAjuste({ producto, onClose }: { producto: ProductoFila; onClose: () => void }) {
  const [estado, accion, pendiente] = useActionState(
    async (_prev: EstadoAccion | null, formData: FormData): Promise<EstadoAccion> =>
      ajustarStock({
        productoId: producto.id,
        nuevoStock: Number(formData.get("nuevo_stock")),
        motivo: String(formData.get("motivo") ?? ""),
      }),
    null,
  );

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
          <span className="ml-1 font-sans text-xs text-slate-500">(venía de {m.stockAntes})</span>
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
              <p className="mt-1 text-xs text-slate-500">
                {fechaHora(m.creadoEl)} · {m.registradoPor}
              </p>
            </Card>
          )}
        />
      )}

      <p className="mt-4 text-xs text-slate-500">
        Referencia de niveles: {NIVEL_STOCK.SIN_STOCK.label} = sin unidades libres · {NIVEL_STOCK.BAJO.label} = llegó al
        mínimo · {NIVEL_STOCK.NORMAL.label} = con margen.
      </p>
    </Modal>
  );
}
