"use client";

import { useActionState, useState, useTransition } from "react";
import { CheckCircle2, CircleSlash, Plus } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import { cn } from "@/lib/ui/cn";
import {
  AMBITO_SERVICIO_LABEL,
  TEXTO_A_COTIZAR,
  TIPO_SERVICIO_LABEL,
  fechaCorta,
  pesos,
} from "@/lib/constants/servicios";
import {
  actualizarServicio,
  agregarPrecioServicio,
  alternarActivoServicio,
  crearServicio,
} from "@/lib/actions/servicios";
import { CamposServicio } from "./ServicioFormFields";
import type { ServicioFila } from "./tipos";

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors";

type Dialogo =
  | { tipo: "nuevo" }
  | { tipo: "editar"; servicio: ServicioFila }
  | { tipo: "precio"; servicio: ServicioFila }
  | null;

/** Estado del servicio con los tres canales: color, icono y texto. */
function EstadoServicio({ activo }: { activo: boolean }) {
  const Icono = activo ? CheckCircle2 : CircleSlash;
  return (
    <Badge variant={activo ? "success" : "neutral"} className="gap-1">
      <Icono className="h-3 w-3" aria-hidden="true" strokeWidth={2.4} />
      {activo ? "Se vende" : "Discontinuado"}
    </Badge>
  );
}

/**
 * Precio de lista. Un servicio cuyo primer escalón arranca el mes que viene no
 * es "a cotizar": todavía no rige, que es otra cosa. Distinguirlo importa
 * porque "a cotizar" obliga a pactar el precio al confirmar un pedido, y un
 * precio pactado ya no sigue los escalones del catálogo.
 */
function PrecioCelda({ servicio }: { servicio: ServicioFila }) {
  const programado = servicio.precioProgramado;

  if (servicio.precioVigente === null) {
    if (!programado) return <span className="text-amber-300">{TEXTO_A_COTIZAR}</span>;
    return (
      <span className="font-mono tabular-nums text-sky-300">
        {pesos(programado.monto)}
        <span className="ml-1 font-sans text-xs text-slate-400">
          desde el {fechaCorta(programado.vigenteDesde)}
        </span>
      </span>
    );
  }

  return (
    <span className="font-mono tabular-nums text-white">
      {pesos(servicio.precioVigente)}
      {programado && (
        <span className="ml-1 font-sans text-xs text-sky-300">
          → {pesos(programado.monto)} el {fechaCorta(programado.vigenteDesde)}
        </span>
      )}
    </span>
  );
}

export function CatalogoServicios({
  servicios,
  fechaSugerida,
}: {
  servicios: ServicioFila[];
  /** `YYYY-MM-DD` que precarga el formulario de precio (1° del mes que viene). */
  fechaSugerida: string;
}) {
  const [dialogo, setDialogo] = useState<Dialogo>(null);
  const [aviso, setAviso] = useState<{ tono: "ok" | "error"; texto: string } | null>(null);
  const [pendiente, iniciar] = useTransition();

  function alternar(servicio: ServicioFila) {
    setAviso(null);
    iniciar(async () => {
      const resultado = await alternarActivoServicio(servicio.id, !servicio.activo);
      // `accionAdmin` devuelve `{ error }` a secas cuando falta el permiso, así
      // que el mensaje de éxito hay que buscarlo con un chequeo de presencia.
      if (resultado.error) setAviso({ tono: "error", texto: resultado.error });
      else if ("mensaje" in resultado && resultado.mensaje) {
        setAviso({ tono: "ok", texto: resultado.mensaje });
      }
    });
  }

  const columnas: Column<ServicioFila>[] = [
    {
      id: "codigo",
      header: "Código",
      cell: (s) => <span className="font-mono text-xs text-slate-300">{s.codigo}</span>,
    },
    {
      id: "nombre",
      header: "Servicio",
      cell: (s) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{s.nombre}</p>
          <p className="text-xs text-slate-400">
            {TIPO_SERVICIO_LABEL[s.tipo] ?? s.tipo} · {AMBITO_SERVICIO_LABEL[s.ambito] ?? s.ambito}
            {!s.facturable && " · incluido"}
            {s.contratableOnline && " · online"}
          </p>
        </div>
      ),
    },
    { id: "precio", header: "Precio vigente", align: "right", cell: (s) => <PrecioCelda servicio={s} /> },
    {
      id: "contratados",
      header: "Contratados",
      align: "right",
      cell: (s) => (
        <span className="font-mono tabular-nums text-slate-300">{s.contratacionesVigentes}</span>
      ),
    },
    { id: "estado", header: "Estado", cell: (s) => <EstadoServicio activo={s.activo} /> },
    {
      id: "acciones",
      header: "Acciones",
      srOnlyHeader: true,
      align: "right",
      cell: (s) => (
        <div className="flex flex-wrap justify-end gap-1.5">
          <button
            type="button"
            onClick={() => setDialogo({ tipo: "editar", servicio: s })}
            className={cn(btn, "bg-slate-700 text-slate-200 hover:bg-slate-600")}
          >
            Editar<span className="sr-only"> {s.nombre}</span>
          </button>
          <button
            type="button"
            onClick={() => setDialogo({ tipo: "precio", servicio: s })}
            className={cn(btn, "bg-slate-700 text-slate-200 hover:bg-slate-600")}
          >
            Precios<span className="sr-only"> de {s.nombre}</span>
          </button>
          <button
            type="button"
            disabled={pendiente}
            onClick={() => alternar(s)}
            className={cn(
              btn,
              "disabled:opacity-60",
              s.activo
                ? "bg-amber-900/50 text-amber-200 hover:bg-amber-900/80"
                : "bg-emerald-900/50 text-emerald-200 hover:bg-emerald-900/80",
            )}
          >
            {s.activo ? "Discontinuar" : "Reactivar"}
            <span className="sr-only"> {s.nombre}</span>
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-400">
          {servicios.length} servicio{servicios.length === 1 ? "" : "s"} en el catálogo.
        </p>
        <button
          type="button"
          onClick={() => setDialogo({ tipo: "nuevo" })}
          className={cn(btn, "bg-orange-500 text-slate-900 hover:bg-orange-400")}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Nuevo servicio
        </button>
      </div>

      {aviso && (
        <p
          role={aviso.tono === "error" ? "alert" : "status"}
          className={cn(
            "rounded-lg border px-4 py-3 text-sm",
            aviso.tono === "error"
              ? "border-red-800/60 bg-red-950/40 text-red-200"
              : "border-emerald-800/60 bg-emerald-950/30 text-emerald-200",
          )}
        >
          {aviso.texto}
        </p>
      )}

      <DataTable
        columns={columnas}
        rows={servicios}
        keyExtractor={(s) => s.id}
        caption="Catálogo comercial: código, servicio, precio vigente, contrataciones y estado"
        emptyState={
          <EmptyState
            title="El catálogo está vacío"
            description="Cargá el primer servicio para poder contratarlo desde una cuenta."
            action={{ label: "Nuevo servicio", onClick: () => setDialogo({ tipo: "nuevo" }) }}
          />
        }
        renderCard={(s) => (
          <Card className="p-4">
            <div className="mb-2 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-white">{s.nombre}</p>
                <p className="font-mono text-xs text-slate-400">{s.codigo}</p>
              </div>
              <EstadoServicio activo={s.activo} />
            </div>
            <dl className="mb-3 grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-slate-500">Precio vigente</dt>
                <dd>
                  <PrecioCelda servicio={s} />
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Contratados</dt>
                <dd className="font-mono tabular-nums text-slate-300">{s.contratacionesVigentes}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500">Tipo</dt>
                <dd className="text-slate-300">
                  {TIPO_SERVICIO_LABEL[s.tipo] ?? s.tipo} · {AMBITO_SERVICIO_LABEL[s.ambito] ?? s.ambito}
                </dd>
              </div>
            </dl>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setDialogo({ tipo: "editar", servicio: s })}
                className={cn(btn, "flex-1 bg-slate-700 text-slate-200 hover:bg-slate-600")}
              >
                Editar<span className="sr-only"> {s.nombre}</span>
              </button>
              <button
                type="button"
                onClick={() => setDialogo({ tipo: "precio", servicio: s })}
                className={cn(btn, "flex-1 bg-slate-700 text-slate-200 hover:bg-slate-600")}
              >
                Precios<span className="sr-only"> de {s.nombre}</span>
              </button>
              <button
                type="button"
                disabled={pendiente}
                onClick={() => alternar(s)}
                className={cn(
                  btn,
                  "flex-1 disabled:opacity-60",
                  s.activo
                    ? "bg-amber-900/50 text-amber-200 hover:bg-amber-900/80"
                    : "bg-emerald-900/50 text-emerald-200 hover:bg-emerald-900/80",
                )}
              >
                {s.activo ? "Discontinuar" : "Reactivar"}
                <span className="sr-only"> {s.nombre}</span>
              </button>
            </div>
          </Card>
        )}
      />

      {dialogo?.tipo === "nuevo" && <DialogoNuevo onClose={() => setDialogo(null)} />}
      {dialogo?.tipo === "editar" && (
        <DialogoEditar servicio={dialogo.servicio} onClose={() => setDialogo(null)} />
      )}
      {dialogo?.tipo === "precio" && (
        <DialogoPrecios
          servicio={dialogo.servicio}
          fechaSugerida={fechaSugerida}
          onClose={() => setDialogo(null)}
        />
      )}
    </div>
  );
}

// ── Mensajes de formulario ──────────────────────────────────────────────────

function MensajeAccion({ estado }: { estado: { ok?: boolean; error?: string; mensaje?: string } | null }) {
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

// ── Alta ────────────────────────────────────────────────────────────────────

function DialogoNuevo({ onClose }: { onClose: () => void }) {
  const [estado, accion, pendiente] = useActionState(crearServicio, null);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Nuevo servicio"
      description="El código es la clave que usan los prerequisitos, la migración y los ítems de factura: no se puede cambiar después."
    >
      <form action={accion} className="space-y-4">
        <MensajeAccion estado={estado} />

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Código" required hint="MAYÚSCULAS, sin espacios. No se edita después.">
            {(field) => (
              <Input {...field} name="codigo" required maxLength={30} placeholder="SP_FULL" className="font-mono" />
            )}
          </FormField>
          <FormField label="Tipo" required>
            {(field) => (
              <Select {...field} name="tipo" required defaultValue="ADDON">
                {Object.entries(TIPO_SERVICIO_LABEL).map(([valor, etiqueta]) => (
                  <option key={valor} value={valor}>
                    {etiqueta}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
        </div>

        <FormField
          label="Ámbito"
          required
          hint="Por instalación se cobra en cada cuenta; por titular vale para todas las del cliente."
        >
          {(field) => (
            <Select {...field} name="ambito" required defaultValue="CUENTA">
              {Object.entries(AMBITO_SERVICIO_LABEL).map(([valor, etiqueta]) => (
                <option key={valor} value={valor}>
                  {etiqueta}
                </option>
              ))}
            </Select>
          )}
        </FormField>

        <CamposServicio valores={{ facturable: true }} />

        <BotonEnviar pendiente={pendiente}>Crear servicio</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Edición ─────────────────────────────────────────────────────────────────

function DialogoEditar({ servicio, onClose }: { servicio: ServicioFila; onClose: () => void }) {
  const [estado, accion, pendiente] = useActionState(actualizarServicio, null);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Editar ${servicio.nombre}`}
      description={`Código ${servicio.codigo} · ${TIPO_SERVICIO_LABEL[servicio.tipo] ?? servicio.tipo} · ${AMBITO_SERVICIO_LABEL[servicio.ambito] ?? servicio.ambito}`}
    >
      <form action={accion} className="space-y-4">
        <input type="hidden" name="id" value={servicio.id} />
        <MensajeAccion estado={estado} />

        <CamposServicio
          valores={{
            nombre: servicio.nombre,
            descripcion: servicio.descripcion,
            grupoExclusivo: servicio.grupoExclusivo,
            requiereCodigo: servicio.requiereCodigo,
            metadata: servicio.metadata,
            orden: servicio.orden,
            facturable: servicio.facturable,
            contratableOnline: servicio.contratableOnline,
            permiteCantidad: servicio.permiteCantidad,
          }}
        />

        <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5">
          <input
            type="checkbox"
            name="activo"
            defaultChecked={servicio.activo}
            className="mt-0.5 h-5 w-5 flex-shrink-0 accent-orange-500"
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-slate-200">Se sigue vendiendo</span>
            <span className="block text-xs text-slate-400">
              Desmarcarlo lo saca del catálogo comercial. Las {servicio.contratacionesVigentes}{" "}
              contrataciones vigentes se siguen cobrando hasta que se den de baja.
            </span>
          </span>
        </label>

        <BotonEnviar pendiente={pendiente}>Guardar cambios</BotonEnviar>
      </form>
    </Modal>
  );
}

// ── Precios ─────────────────────────────────────────────────────────────────

function DialogoPrecios({
  servicio,
  fechaSugerida,
  onClose,
}: {
  servicio: ServicioFila;
  fechaSugerida: string;
  onClose: () => void;
}) {
  const [estado, accion, pendiente] = useActionState(agregarPrecioServicio, null);

  const columnas: Column<ServicioFila["precios"][number]>[] = [
    {
      id: "desde",
      header: "Rige desde",
      cell: (p) => <span className="text-slate-300">{fechaCorta(p.vigenteDesde)}</span>,
    },
    {
      id: "monto",
      header: "Monto",
      align: "right",
      cell: (p) => <span className="font-mono tabular-nums text-white">{pesos(p.monto)}</span>,
    },
    {
      id: "creado",
      header: "Cargado por",
      cell: (p) => <span className="text-xs text-slate-400">{p.creadoPor}</span>,
    },
  ];

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Precios de ${servicio.nombre}`}
      description="Un precio no se edita ni se borra: se agrega un escalón nuevo con la fecha desde la que rige. Así se puede reconstruir cuánto valía el servicio en cualquier mes ya facturado."
    >
      <div className="space-y-5">
        <DataTable
          columns={columnas}
          rows={servicio.precios}
          keyExtractor={(p) => p.vigenteDesde}
          caption={`Historial de precios de ${servicio.nombre}`}
          emptyState={
            <EmptyState
              title="Sin precio de lista"
              description="Es un servicio a cotizar: el monto se acuerda con cada cliente al confirmar la contratación."
            />
          }
        />

        <form action={accion} className="space-y-4 border-t border-slate-700 pt-5">
          <input type="hidden" name="servicio_id" value={servicio.id} />
          <MensajeAccion estado={estado} />

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Nuevo monto" required>
              {(field) => (
                <Input {...field} name="monto" type="number" min={0} step={100} required placeholder="25000" />
              )}
            </FormField>
            <FormField
              label="Rige desde"
              required
              hint="El 1° del mes entra limpio en el cierre siguiente."
            >
              {(field) => (
                <Input {...field} name="vigente_desde" type="date" required defaultValue={fechaSugerida} />
              )}
            </FormField>
          </div>

          {servicio.codigo === "ABONO_BASE" && (
            <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
              Este es el abono base: el precio que cargues acá es la tarifa estándar de todas las
              cuentas que no tengan un precio propio.
            </p>
          )}

          <BotonEnviar pendiente={pendiente}>Agregar escalón</BotonEnviar>
        </form>
      </div>
    </Modal>
  );
}
