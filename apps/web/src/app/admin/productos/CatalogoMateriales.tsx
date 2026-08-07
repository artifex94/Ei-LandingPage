"use client";

import { useActionState, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, CircleSlash, Link2, Plus, Wrench, X } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import { cn } from "@/lib/ui/cn";
import { pesos } from "@/lib/constants/servicios";
import { actualizarMaterial, crearMaterial, UNIDADES_SUGERIDAS } from "@/lib/actions/materiales";
import type { MaterialFila, ProductoVinculable } from "./tipos";

/**
 * ABM del catálogo de INSUMOS de OT.
 *
 * Lo que el técnico elige al cerrar una visita. Dos cosas lo separan del
 * catálogo vendible: no tiene stock ni precio de venta (sólo un costo de
 * referencia, interno), y su unidad puede admitir decimales ("12,5 metros de
 * cable").
 *
 * El VÍNCULO con un producto es la razón de ser de esta pantalla: al marcarlo,
 * cerrar una OT que use ese insumo descuenta las unidades del depósito solo.
 * Por eso el selector está en el formulario y no escondido en otro lado.
 */

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors";

type EstadoAccion = {
  ok?: boolean;
  error?: string;
  mensaje?: string;
  /** Eco de lo tipeado cuando la acción falla (React 19 resetea el form). */
  valores?: Record<string, string>;
};

type Dialogo = { tipo: "nuevo" } | { tipo: "editar"; material: MaterialFila } | null;

/**
 * Unidades que se miden a medida. Duplica a `unidadAdmiteDecimales`
 * (src/lib/ot-materiales.ts) porque este componente es de cliente y ese módulo
 * es la fuente de verdad del servidor: acá sólo sirve para ADELANTAR el aviso
 * de que no se va a poder vincular. La decisión sigue siendo del servidor.
 */
const UNIDADES_CON_DECIMALES = new Set(["metros", "metro", "m"]);

function admiteDecimales(unidad: string): boolean {
  return UNIDADES_CON_DECIMALES.has(unidad.trim().toLowerCase());
}

// ── Celdas ──────────────────────────────────────────────────────────────────

/** Estado del insumo con los tres canales (color + icono + texto). */
function EstadoMaterial({ activo }: { activo: boolean }) {
  const Icono = activo ? CheckCircle2 : CircleSlash;
  return (
    <Badge variant={activo ? "success" : "neutral"} className="gap-1">
      <Icono className="h-3 w-3" aria-hidden="true" strokeWidth={2.4} />
      {activo ? "En uso" : "Dado de baja"}
    </Badge>
  );
}

/**
 * El vínculo con la tienda, que es lo que hace que la OT descuente stock.
 * "Sin vincular" NO es un error: la mayoría de los consumibles no se venden.
 */
function VinculoCelda({ material }: { material: MaterialFila }) {
  if (!material.productoNombre) {
    return (
      <span className="text-xs text-slate-400">
        Sin vincular
        <span className="sr-only">: usarlo en una OT no descuenta stock</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-sky-300" title="Al cerrar una OT con este insumo se descuenta del depósito.">
      <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" strokeWidth={2.4} />
      <span className="min-w-0">
        {material.productoNombre}
        {material.productoSku && (
          <span className="ml-1 font-mono text-slate-400">{material.productoSku}</span>
        )}
      </span>
    </span>
  );
}

// ── Listado ─────────────────────────────────────────────────────────────────

export function CatalogoMateriales({
  materiales,
  productos,
}: {
  materiales: MaterialFila[];
  productos: ProductoVinculable[];
}) {
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [soloActivos, setSoloActivos] = useState(true);
  const [aviso, setAviso] = useState<string | null>(null);

  const cerrarConExito = useCallback((mensaje: string) => {
    setAviso(mensaje);
    setDialogo(null);
  }, []);

  const abrir = (d: Dialogo) => {
    setAviso(null);
    setDialogo(d);
  };

  const filtrados = useMemo(
    () => (soloActivos ? materiales.filter((m) => m.activo) : materiales),
    [materiales, soloActivos],
  );

  const columnas: Column<MaterialFila>[] = [
    {
      id: "nombre",
      header: "Insumo",
      cell: (m) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{m.nombre}</p>
          <p className="text-xs text-slate-400">
            Se mide en {m.unidad}
            {m.usos > 0 && ` · usado en ${m.usos} OT`}
          </p>
        </div>
      ),
    },
    {
      id: "costo",
      header: "Costo de referencia",
      align: "right",
      cell: (m) =>
        m.costoReferencia === null ? (
          <span className="text-xs text-slate-400">Sin cargar</span>
        ) : (
          <span className="font-mono tabular-nums text-white">{pesos(m.costoReferencia)}</span>
        ),
    },
    { id: "vinculo", header: "Producto vinculado", cell: (m) => <VinculoCelda material={m} /> },
    { id: "estado", header: "Estado", cell: (m) => <EstadoMaterial activo={m.activo} /> },
    {
      id: "acciones",
      header: "Acciones",
      srOnlyHeader: true,
      align: "right",
      cell: (m) => (
        <button
          type="button"
          onClick={() => abrir({ tipo: "editar", material: m })}
          className={cn(btn, "bg-slate-700 text-slate-200 hover:bg-slate-600")}
        >
          Editar<span className="sr-only"> {m.nombre}</span>
        </button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-lg border border-slate-700 bg-slate-900/50 px-3">
          <input
            type="checkbox"
            checked={soloActivos}
            onChange={(e) => setSoloActivos(e.target.checked)}
            className="h-5 w-5 flex-shrink-0 accent-orange-500"
          />
          <span className="text-sm text-slate-200">Solo los que están en uso</span>
        </label>

        <button
          type="button"
          onClick={() => abrir({ tipo: "nuevo" })}
          className={cn(btn, "bg-orange-500 text-slate-900 hover:bg-orange-400")}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Nuevo insumo
        </button>
      </div>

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

      <DataTable
        columns={columnas}
        rows={filtrados}
        keyExtractor={(m) => m.id}
        caption="Insumos de órdenes de trabajo: nombre, unidad, costo de referencia, producto de la tienda vinculado y estado"
        emptyState={
          materiales.length === 0 ? (
            <EmptyState
              icon={Wrench}
              title="No hay insumos cargados"
              description="Son los materiales que el técnico elige al cerrar una visita: cable, precintos, tarugos. Cargá el primero para que aparezcan en su pantalla."
              action={{ label: "Nuevo insumo", onClick: () => abrir({ tipo: "nuevo" }) }}
            />
          ) : (
            <EmptyState
              icon={Wrench}
              title="Están todos dados de baja"
              description="Destildá “Solo los que están en uso” para verlos."
            />
          )
        }
        renderCard={(m) => (
          <Card className="p-4">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-white">{m.nombre}</p>
                <p className="text-xs text-slate-400">Se mide en {m.unidad}</p>
              </div>
              <EstadoMaterial activo={m.activo} />
            </div>
            <dl className="mb-3 space-y-1.5 text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-slate-400">Costo de referencia</dt>
                <dd className="font-mono tabular-nums text-white">
                  {m.costoReferencia === null ? "Sin cargar" : pesos(m.costoReferencia)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Producto vinculado</dt>
                <dd className="mt-0.5">
                  <VinculoCelda material={m} />
                </dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => abrir({ tipo: "editar", material: m })}
              className={cn(btn, "w-full bg-slate-700 text-slate-200 hover:bg-slate-600")}
            >
              Editar<span className="sr-only"> {m.nombre}</span>
            </button>
          </Card>
        )}
      />

      {dialogo?.tipo === "nuevo" && (
        <DialogoMaterial
          productos={productos}
          onClose={() => setDialogo(null)}
          onExito={cerrarConExito}
        />
      )}
      {dialogo?.tipo === "editar" && (
        <DialogoMaterial
          material={dialogo.material}
          productos={productos}
          onClose={() => setDialogo(null)}
          onExito={cerrarConExito}
        />
      )}
    </div>
  );
}

// ── Formulario (alta y edición comparten campos) ────────────────────────────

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
 * Un solo diálogo para el alta y la edición: los campos son los mismos y lo
 * único que cambia es la acción y de dónde salen los valores iniciales. Dos
 * componentes gemelos se separan con el tiempo — un campo agregado en uno y
 * olvidado en el otro deja insumos a medio configurar.
 */
function DialogoMaterial({
  material,
  productos,
  onClose,
  onExito,
}: {
  material?: MaterialFila;
  productos: ProductoVinculable[];
  onClose: () => void;
  onExito: (mensaje: string) => void;
}) {
  const esAlta = material === undefined;
  const [estado, accion, pendiente] = useActionState<EstadoAccion | null, FormData>(
    esAlta ? crearMaterial : actualizarMaterial,
    null,
  );

  useEffect(() => {
    if (estado?.ok) onExito(estado.mensaje ?? "Listo.");
  }, [estado, onExito]);

  const eco = estado?.valores;

  // El aviso de "no se va a poder vincular" se adelanta mientras se tipea la
  // unidad: enterarse recién al guardar, con el vínculo ya elegido, obliga a
  // rehacer el formulario entero.
  const [unidad, setUnidad] = useState(eco?.unidad ?? material?.unidad ?? "unidad");
  const bloqueaVinculo = admiteDecimales(unidad);

  const productoElegido = eco?.producto_id ?? material?.productoId ?? "";

  /*
    Qué productos se ofrecen. Dos reglas:

     1. El que este insumo YA tiene vinculado va SIEMPRE, aunque hoy no sea
        elegible (se convirtió en kit). Sin él entre las opciones, el `<Select>`
        cae en "Sin vincular" y guardar borra el vínculo sin avisar.
     2. Del resto, sólo los que están LIBRES y no son kits. Ofrecer uno que ya
        está tomado por otro insumo es ofrecer una opción que el servidor
        siempre rechaza (`validarVinculoMaterial`, regla 1), y el error tampoco
        dice a cuál desvincular: hay que salir del modal a buscarlo.
  */
  const opciones = useMemo(
    () =>
      productos.filter(
        (p) => p.id === productoElegido || (p.materialId === null && !p.esKit),
      ),
    [productos, productoElegido],
  );

  const vinculadoEsKit = opciones.some((p) => p.id === productoElegido && p.esKit);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={esAlta ? "Nuevo insumo de OT" : `Editar ${material.nombre}`}
      description="Materiales que el técnico carga al cerrar una visita. No se venden ni tienen stock propio: el costo es interno, para saber cuánto salió el trabajo."
    >
      <form action={accion} className="space-y-4">
        {!esAlta && <input type="hidden" name="id" value={material.id} />}
        <MensajeAccion estado={estado} />

        <FormField label="Nombre" required hint="Es lo que el técnico lee en la lista del celular.">
          {(field) => (
            <Input
              {...field}
              name="nombre"
              required
              maxLength={120}
              placeholder="Cable 2x1 mm"
              defaultValue={eco?.nombre ?? material?.nombre ?? ""}
            />
          )}
        </FormField>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="Unidad"
            required
            hint="Cómo se cuenta. “metros” admite decimales; el resto son piezas enteras."
          >
            {(field) => (
              <>
                <Input
                  {...field}
                  name="unidad"
                  required
                  maxLength={20}
                  list="unidades-sugeridas"
                  value={unidad}
                  onChange={(e) => setUnidad(e.target.value)}
                />
                <datalist id="unidades-sugeridas">
                  {UNIDADES_SUGERIDAS.map((u) => (
                    <option key={u} value={u} />
                  ))}
                </datalist>
              </>
            )}
          </FormField>

          <FormField
            label="Costo de referencia"
            hint="Lo que sale reponerlo. Se copia a cada uso como snapshot."
          >
            {(field) => (
              <Input
                {...field}
                name="costo_referencia"
                type="number"
                min={0}
                step={100}
                placeholder="4500"
                defaultValue={
                  eco?.costo_referencia ??
                  (material?.costoReferencia === null || material?.costoReferencia === undefined
                    ? ""
                    : String(material.costoReferencia))
                }
              />
            )}
          </FormField>
        </div>

        <FormField
          label="Producto de la tienda vinculado"
          hint="Opcional. Vinculado, cerrar una OT que use este insumo descuenta esas unidades del depósito."
        >
          {/*
            El selector NUNCA se deshabilita. Un `<select disabled>` no es un
            control exitoso en HTML: el navegador no lo manda en el FormData, el
            servidor lee "" y lo interpreta como "desvincular" — así, cambiar la
            unidad a “metros” borraba el vínculo en silencio, sin que el mensaje
            de éxito lo mencionara. Habilitado, además, es el único modo de que
            el operador pueda elegir "Sin vincular", que es justo lo que hay que
            hacer para poder medir el insumo a metros.
          */}
          {(field) => (
            <Select {...field} name="producto_id" defaultValue={productoElegido}>
              <option value="">Sin vincular</option>
              {opciones.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nombre} ({p.sku})
                </option>
              ))}
            </Select>
          )}
        </FormField>

        {bloqueaVinculo && productoElegido !== "" && (
          <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-100">
            Un insumo medido en “{unidad}” admite cantidades con decimales y el stock de un producto
            se cuenta por unidades enteras: 12,5 no se puede descontar. Para medirlo así, elegí
            primero “Sin vincular”. El insumo se sigue cargando en la OT por su costo, simplemente
            deja de mover inventario.
          </p>
        )}

        {vinculadoEsKit && (
          <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-100">
            El producto vinculado es un kit armado con componentes: no tiene stock propio, así que
            cerrar una OT con este insumo NO descuenta nada y deja un faltante que ningún ajuste
            cierra. Elegí “Sin vincular”, o vinculalo con una de sus partes.
          </p>
        )}

        {!esAlta && (
          <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5">
            <input
              type="checkbox"
              name="activo"
              defaultChecked={eco ? eco.activo === "on" : material.activo}
              className="mt-0.5 h-5 w-5 flex-shrink-0 accent-orange-500"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-slate-200">Se sigue usando</span>
              <span className="block text-xs text-slate-400">
                Desmarcado: sale de la lista del técnico. Las OT que ya lo usaron no se tocan.
              </span>
            </span>
          </label>
        )}

        <button
          type="submit"
          disabled={pendiente}
          className={cn(btn, "w-full bg-orange-500 text-slate-900 hover:bg-orange-400 disabled:opacity-60")}
        >
          {pendiente ? "Guardando…" : esAlta ? "Crear insumo" : "Guardar cambios"}
        </button>
      </form>
    </Modal>
  );
}
