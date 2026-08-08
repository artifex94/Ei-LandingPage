"use client";

import { useActionState, useMemo, useState } from "react";
import { PackageOpen } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormField } from "@/components/ui/FormField";
import { Modal } from "@/components/ui/Modal";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import { cn } from "@/lib/ui/cn";
import {
  AMBITO_SERVICIO_LABEL,
  ORIGEN_CONTRATACION_LABEL,
  TEXTO_A_COTIZAR,
  estadoContratacion,
  fechaCorta,
  pesos,
} from "@/lib/constants/servicios";
import { contratarServicio, darDeBajaContratacion } from "@/lib/actions/contrataciones";
import { DesgloseImporte, type LineaDesglose } from "@/components/servicios/DesgloseImporte";
import type { ContratacionDetalle, OpcionPanel } from "@/lib/servicios/panel";

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold min-h-[44px] transition-colors disabled:opacity-60";

export interface BloqueDesglose {
  titulo: string;
  ayuda?: string;
  lineas: LineaDesglose[];
  total: number;
}

export interface PanelServiciosProps {
  /** Cuenta a la que se le contrata desde este panel (la portadora). */
  cuentaId: string;
  cuentaDescripcion: string;
  /** Cuentas del titular, para elegir portadora desde la ficha del cliente. */
  cuentas: { id: string; descripcion: string }[];
  contrataciones: ContratacionDetalle[];
  /**
   * Ofrecibles por cuenta portadora. Es un mapa y no una lista porque los
   * servicios de ámbito CUENTA dependen de cuál sea: mover el selector tiene
   * que cambiar lo que se ofrece, no esperar a que el servidor rechace el alta.
   */
  opcionesPorCuenta: Record<string, OpcionPanel[]>;
  bloques: BloqueDesglose[];
  total: number;
  /** `YYYY-MM-DD` sugerido para altas y bajas (1° del mes que viene). */
  fechaSugerida: string;
  /** Permite mover la cuenta portadora (ficha de cliente); en la de cuenta, no. */
  permiteElegirCuenta?: boolean;
}

/**
 * Panel "Servicios contratados" del back office.
 *
 * El importe NUNCA se suma acá: los bloques llegan ya calculados con
 * `conceptosDeCuenta` desde el servidor. Si esta pantalla sumara por su cuenta,
 * mostraría un número y el cierre mensual cobraría otro.
 */
export function PanelServicios({
  cuentaId,
  cuentaDescripcion,
  cuentas,
  contrataciones,
  opcionesPorCuenta,
  bloques,
  total,
  fechaSugerida,
  permiteElegirCuenta = false,
}: PanelServiciosProps) {
  const [alta, setAlta] = useState(false);
  const [baja, setBaja] = useState<ContratacionDetalle | null>(null);

  // Al historial se va lo que YA no se cobra, no lo que tiene fecha de baja: el
  // intervalo es [desde, hasta), así que una baja programada para el 1° del mes
  // que viene sigue sumando al desglose de arriba. Mandarla al `<details>` con
  // el badge "Cerrado" mostraba dos cosas contradictorias en la misma pantalla.
  const vigentes = contrataciones.filter((c) => c.estado !== "CANCELADA" && !c.terminada);
  const enRevision = contrataciones.filter((c) => c.estado === "SOLICITADA");
  const historial = contrataciones.filter((c) => c.estado === "CANCELADA" || c.terminada);

  return (
    <div className="space-y-5">
      {bloques.map((bloque) => (
        <div key={bloque.titulo} className="space-y-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-200">{bloque.titulo}</h3>
            {bloque.ayuda && <p className="text-xs text-slate-500">{bloque.ayuda}</p>}
          </div>
          <DesgloseImporte
            lineas={bloque.lineas}
            total={bloque.total}
            caption={`Desglose del abono mensual — ${bloque.titulo}`}
            etiquetaTotal="Subtotal"
          />
        </div>
      ))}

      {bloques.length > 1 && (
        <div className="flex items-baseline justify-between gap-4 rounded-xl border border-orange-800/50 bg-orange-950/20 px-4 py-3">
          <span className="text-sm font-semibold text-orange-200">Total mensual del cliente</span>
          <span className="font-mono text-xl font-bold tabular-nums text-white">{pesos(total)}</span>
        </div>
      )}

      <section aria-labelledby="contrataciones-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="contrataciones-heading" className="text-sm font-semibold text-slate-200">
            Contrataciones
          </h3>
          <button
            type="button"
            onClick={() => setAlta(true)}
            className={cn(btn, "bg-orange-500 text-slate-900 hover:bg-orange-400")}
          >
            Contratar servicio
          </button>
        </div>

        {vigentes.length === 0 && enRevision.length === 0 ? (
          <EmptyState
            icon={PackageOpen}
            title="Sin servicios del catálogo"
            description="Esta cuenta paga el abono de siempre. Contratá un servicio para empezar a componer el importe."
            action={{ label: "Contratar servicio", onClick: () => setAlta(true) }}
          />
        ) : (
          <ul className="space-y-2" role="list">
            {[...enRevision, ...vigentes.filter((c) => c.estado !== "SOLICITADA")].map((c) => (
              <li key={c.id}>
                <FilaContratacion contratacion={c} onBaja={() => setBaja(c)} />
              </li>
            ))}
          </ul>
        )}

        {historial.length > 0 && (
          <details className="rounded-xl border border-slate-700 bg-slate-900/40">
            <summary className="min-h-[44px] cursor-pointer list-none px-4 py-3 text-xs font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-200">
              Historial ({historial.length})
            </summary>
            <ul className="space-y-2 px-3 pb-3" role="list">
              {historial.map((c) => (
                <li key={c.id}>
                  <FilaContratacion contratacion={c} />
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      {alta && (
        <DialogoAlta
          cuentaId={cuentaId}
          cuentaDescripcion={cuentaDescripcion}
          cuentas={cuentas}
          opcionesPorCuenta={opcionesPorCuenta}
          fechaSugerida={fechaSugerida}
          permiteElegirCuenta={permiteElegirCuenta}
          onClose={() => setAlta(false)}
        />
      )}
      {baja && (
        <DialogoBaja
          contratacion={baja}
          fechaSugerida={fechaSugerida}
          onClose={() => setBaja(null)}
        />
      )}
    </div>
  );
}

// ── Fila de una contratación ────────────────────────────────────────────────

function FilaContratacion({
  contratacion,
  onBaja,
}: {
  contratacion: ContratacionDetalle;
  onBaja?: () => void;
}) {
  const estado = estadoContratacion(contratacion.estado);
  const cerrada = contratacion.terminada;
  // Con fecha de baja pero todavía cobrando: ni "Activo" ni "Cerrado".
  const seCobraHasta = cerrada ? null : contratacion.vigenteHasta;
  const programada =
    !cerrada && !seCobraHasta && contratacion.comienzaEnElFuturo && contratacion.estado === "ACTIVA";
  const precio = contratacion.precioPactado ?? contratacion.precioLista;

  return (
    <Card muted className="flex flex-wrap items-start justify-between gap-3 p-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-white">{contratacion.servicioNombre}</span>
          {contratacion.cantidad > 1 && (
            <span className="text-sm text-slate-400">× {contratacion.cantidad}</span>
          )}
          <Badge
            variant={
              cerrada ? "neutral" : seCobraHasta ? "warning" : programada ? "info" : estado.variant
            }
            className="gap-1"
          >
            <span aria-hidden="true">
              {cerrada ? "×" : seCobraHasta ? "◷" : programada ? "→" : estado.icono}
            </span>
            {cerrada
              ? "Cerrado"
              : seCobraHasta
                ? `Se cobra hasta el ${fechaCorta(seCobraHasta)}`
                : programada
                  ? `Empieza el ${fechaCorta(contratacion.vigenteDesde)}`
                  : estado.etiqueta}
          </Badge>
        </div>
        <p className="mt-1 text-xs text-slate-400">
          {AMBITO_SERVICIO_LABEL[contratacion.ambito] ?? contratacion.ambito} ·{" "}
          {ORIGEN_CONTRATACION_LABEL[contratacion.origen] ?? contratacion.origen} · desde el{" "}
          {fechaCorta(contratacion.vigenteDesde)}
          {contratacion.vigenteHasta && ` hasta el ${fechaCorta(contratacion.vigenteHasta)}`}
        </p>
        <p className="mt-0.5 text-xs text-slate-400">
          En {contratacion.cuentaDescripcion}
          {contratacion.precioPactado !== null && " · precio pactado"}
        </p>
        {contratacion.dependientes.length > 0 && (
          <p className="mt-1 text-xs text-amber-300/90">
            Sostiene a {contratacion.dependientes.join(", ")}: darlo de baja los cierra también.
          </p>
        )}
      </div>

      <div className="flex flex-col items-end gap-2">
        <span className="font-mono text-sm tabular-nums text-slate-200">
          {precio === null ? <span className="text-amber-300">{TEXTO_A_COTIZAR}</span> : pesos(precio)}
        </span>
        {/* Con fecha de baja ya cargada no se ofrece el botón: la acción la
            rechazaría ("ya tiene fecha de baja") y el admin no entendería. */}
        {onBaja && contratacion.estado === "ACTIVA" && contratacion.vigenteHasta === null && (
          <button
            type="button"
            onClick={onBaja}
            className={cn(btn, "bg-red-900/60 text-red-200 hover:bg-red-900")}
          >
            Dar de baja<span className="sr-only"> {contratacion.servicioNombre}</span>
          </button>
        )}
      </div>
    </Card>
  );
}

// ── Mensajes ────────────────────────────────────────────────────────────────

function MensajeAccion({
  estado,
}: {
  estado: { ok?: boolean; error?: string; mensaje?: string } | null;
}) {
  if (!estado?.error && !(estado?.ok && estado?.mensaje)) return null;
  const esError = Boolean(estado.error);
  return (
    <p
      role={esError ? "alert" : "status"}
      className={cn(
        "rounded-lg border px-3 py-2 text-sm",
        esError
          ? "border-red-800/60 bg-red-950/40 text-red-200"
          : "border-emerald-800/60 bg-emerald-950/30 text-emerald-200",
      )}
    >
      {esError ? estado.error : estado.mensaje}
    </p>
  );
}

// ── Alta ────────────────────────────────────────────────────────────────────

function DialogoAlta({
  cuentaId,
  cuentaDescripcion,
  cuentas,
  opcionesPorCuenta,
  fechaSugerida,
  permiteElegirCuenta,
  onClose,
}: {
  cuentaId: string;
  cuentaDescripcion: string;
  cuentas: { id: string; descripcion: string }[];
  opcionesPorCuenta: Record<string, OpcionPanel[]>;
  fechaSugerida: string;
  permiteElegirCuenta: boolean;
  onClose: () => void;
}) {
  const [estado, accion, pendiente] = useActionState(contratarServicio, null);
  const [cuentaElegida, setCuentaElegida] = useState(cuentaId);
  const [codigo, setCodigo] = useState("");

  const opciones = useMemo(
    () => opcionesPorCuenta[cuentaElegida] ?? [],
    [opcionesPorCuenta, cuentaElegida],
  );
  const disponibles = useMemo(() => opciones.filter((o) => o.disponible), [opciones]);
  const bloqueadas = useMemo(() => opciones.filter((o) => !o.disponible), [opciones]);

  // Al cambiar de cuenta el servicio elegido puede dejar de estar disponible:
  // se cae al primero ofrecible en vez de dejar seleccionado algo inválido.
  const codigoElegido = disponibles.some((o) => o.codigo === codigo)
    ? codigo
    : disponibles[0]?.codigo ?? "";
  const elegido = opciones.find((o) => o.codigo === codigoElegido);

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Contratar servicio"
      description={`Se cobra en ${cuentaDescripcion}. Los servicios por titular valen para todas las instalaciones del cliente aunque se registren en una.`}
    >
      <form action={accion} className="space-y-4">
        {/* Con selector de cuenta el valor lo manda el <select> homónimo. */}
        {!permiteElegirCuenta && <input type="hidden" name="cuenta_id" value={cuentaId} />}
        <MensajeAccion estado={estado} />

        {disponibles.length === 0 ? (
          <p className="rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-3 text-sm text-slate-300">
            No queda nada para contratar: el cliente ya tiene todo lo que el catálogo permite.
          </p>
        ) : (
          <>
            {permiteElegirCuenta && (
              <FormField label="Se cobra en" required hint="La instalación donde aparece el concepto.">
                {(field) => (
                  <Select
                    {...field}
                    name="cuenta_id"
                    required
                    value={cuentaElegida}
                    onChange={(e) => setCuentaElegida(e.target.value)}
                  >
                    {cuentas.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.descripcion}
                      </option>
                    ))}
                  </Select>
                )}
              </FormField>
            )}

            <FormField label="Servicio" required>
              {(field) => (
                <Select
                  {...field}
                  name="servicio_codigo"
                  required
                  value={codigoElegido}
                  onChange={(e) => setCodigo(e.target.value)}
                >
                  {disponibles.map((o) => (
                    <option key={o.codigo} value={o.codigo}>
                      {o.nombre} — {o.precio === null ? TEXTO_A_COTIZAR : pesos(o.precio)}
                    </option>
                  ))}
                </Select>
              )}
            </FormField>

            {elegido?.descripcion && (
              <p className="text-xs text-slate-400">{elegido.descripcion}</p>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                label="Cantidad"
                hint={
                  elegido?.permiteCantidad
                    ? "Se vende por unidad."
                    : "Este servicio se contrata de a uno."
                }
              >
                {(field) => (
                  <Input
                    {...field}
                    name="cantidad"
                    type="number"
                    min={1}
                    max={elegido?.permiteCantidad ? 999 : 1}
                    defaultValue={1}
                    readOnly={!elegido?.permiteCantidad}
                  />
                )}
              </FormField>

              <FormField
                label="Rige desde"
                hint="El 1° del mes entra limpio en el cierre siguiente."
              >
                {(field) => (
                  <Input {...field} name="vigente_desde" type="date" defaultValue={fechaSugerida} />
                )}
              </FormField>
            </div>

            <FormField
              label="Precio pactado"
              required={elegido?.precio === null}
              hint={
                elegido?.precio === null
                  ? "Este servicio se cotiza caso por caso: sin precio suma $0."
                  : "Dejalo vacío para usar el precio de lista."
              }
            >
              {(field) => (
                <Input
                  {...field}
                  name="precio_pactado"
                  type="number"
                  min={0}
                  step={100}
                  required={elegido?.precio === null}
                  placeholder={elegido?.precio === null ? "0" : String(elegido?.precio ?? "")}
                />
              )}
            </FormField>

            <button
              type="submit"
              disabled={pendiente}
              className={cn(btn, "w-full bg-orange-500 text-slate-900 hover:bg-orange-400")}
            >
              {pendiente ? "Contratando…" : "Contratar"}
            </button>
          </>
        )}

        {bloqueadas.length > 0 && (
          <details className="rounded-lg border border-slate-700 bg-slate-900/40 px-3 py-2">
            <summary className="min-h-[44px] cursor-pointer list-none py-2 text-xs font-semibold text-slate-400 hover:text-slate-200">
              Por qué no aparecen otros {bloqueadas.length} servicios
            </summary>
            <ul className="space-y-1 pb-2 text-xs text-slate-400" role="list">
              {bloqueadas.map((o) => (
                <li key={o.codigo}>
                  <span className="text-slate-300">{o.nombre}</span>: {o.motivo}
                </li>
              ))}
            </ul>
          </details>
        )}
      </form>
    </Modal>
  );
}

// ── Baja ────────────────────────────────────────────────────────────────────

function DialogoBaja({
  contratacion,
  fechaSugerida,
  onClose,
}: {
  contratacion: ContratacionDetalle;
  fechaSugerida: string;
  onClose: () => void;
}) {
  const [estado, accion, pendiente] = useActionState(darDeBajaContratacion, null);

  // Los dependientes se conocen de entrada (los trae el panel), pero el
  // servidor también los devuelve al rechazar el primer intento: es la fuente
  // autoritativa si algo cambió entre el render y el submit.
  const dependientesDelServidor =
    estado && "dependientes" in estado ? estado.dependientes ?? [] : [];
  const nombresDependientes =
    contratacion.dependientes.length > 0
      ? contratacion.dependientes
      : dependientesDelServidor.map((d) => d.nombre);
  const arrastra = nombresDependientes.length > 0;

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title={`Dar de baja ${contratacion.servicioNombre}`}
      description="La contratación se cierra con fecha: deja de sumar DESDE ese día, sin cobrarlo. Queda en el historial, no se borra."
    >
      <form action={accion} className="space-y-4">
        <input type="hidden" name="id" value={contratacion.id} />
        <MensajeAccion estado={estado} />

        <FormField
          label="Deja de cobrarse el"
          hint="Con el 1° del mes que viene, el período en curso se cobra entero y el siguiente ya no."
        >
          {(field) => (
            <Input {...field} name="vigente_hasta" type="date" defaultValue={fechaSugerida} />
          )}
        </FormField>

        {contratacion.tipo === "ABONO_BASE" && (
          <p className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2.5 text-sm text-amber-100">
            Dar de baja el abono base NO deja la instalación en $0: vuelve a facturar el abono
            anterior de la cuenta
            {contratacion.abonoLegacy !== null && ` (${pesos(contratacion.abonoLegacy)})`}. Para
            cambiarle el precio, contratá el abono de nuevo con precio pactado; para dejar de
            cobrarle, hay que dar de baja la instalación.
          </p>
        )}

        {arrastra && (
          <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2.5">
            <input
              type="checkbox"
              name="cerrar_dependientes"
              className="mt-0.5 h-5 w-5 flex-shrink-0 accent-orange-500"
            />
            <span className="min-w-0 text-sm text-amber-100">
              Cerrar también {nombresDependientes.join(", ")}, que dependen de éste. Sin esto
              quedarían abiertos sin cobrarse.
            </span>
          </label>
        )}

        <button
          type="submit"
          disabled={pendiente}
          className={cn(btn, "w-full bg-red-800 text-white hover:bg-red-700")}
        >
          {pendiente ? "Dando de baja…" : "Confirmar baja"}
        </button>
      </form>
    </Modal>
  );
}
