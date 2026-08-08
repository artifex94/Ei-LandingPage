"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Button from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { renombrarTitular } from "@/app/admin/padron/acciones-diferencias";
import type { EstadoAccionPadron } from "@/lib/padron/tipos";

/** Qué titular se está por renombrar y con qué nombre. */
export interface RenombrePendiente {
  perfil_id: string;
  /** Cómo se llama HOY en el portal. */
  actual: string;
  /** Cómo lo llama Treinta: es lo que se propone. */
  propuesto: string;
}

/**
 * Ponerle al cliente del portal el nombre con el que Treinta le factura.
 *
 * PARA QUÉ SIRVE, dicho en criollo: mientras el portal diga "División Ruedas
 * Nogoya" y Treinta "Diaz Cesar", que los dos sistemas sepan que son el mismo
 * cliente depende de una decisión guardada a mano. Con los dos nombres iguales,
 * el cruce del mes que viene lo resuelve el sistema solo.
 *
 * DE A UNO Y OPT-IN. Renombrar un cliente cambia cómo aparece en su portal, en
 * sus facturas y en cada pantalla del sistema: no es un lote y no se hace sin
 * que alguien lo confirme mirando los dos nombres.
 */
export function RenombrarTitularModal({
  renombre,
  onClose,
}: {
  renombre: RenombrePendiente;
  onClose: () => void;
}) {
  const [estado, accion, guardando] = useActionState<EstadoAccionPadron | null, FormData>(
    renombrarTitular,
    null,
  );
  const toast = useToast();

  // Controlado porque React 19 resetea el formulario en cada envío: con un campo
  // no controlado, un error del servidor borraría el nombre recién corregido.
  const [nombre, setNombre] = useState(renombre.propuesto);

  const avisado = useRef<EstadoAccionPadron | null>(null);

  useEffect(() => {
    if (!estado?.ok || avisado.current === estado) return;
    avisado.current = estado;
    toast({ title: "Titular renombrado", description: estado.ok });
    onClose();
  }, [estado, toast, onClose]);

  return (
    <Modal
      open
      onClose={onClose}
      title="Usar en el portal el nombre de Treinta"
      description="Con el mismo nombre en los dos sistemas, el cruce del mes que viene se resuelve solo."
    >
      <form action={accion} className="space-y-5">
        <input type="hidden" name="perfil_id" value={renombre.perfil_id} />

        <dl className="space-y-2 rounded-lg border border-slate-700 bg-slate-800/40 px-4 py-3 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <dt className="text-slate-400">Hoy en el portal</dt>
            <dd className="font-medium text-white">{renombre.actual}</dd>
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <dt className="text-slate-400">En Treinta</dt>
            <dd className="font-medium text-white">{renombre.propuesto}</dd>
          </div>
        </dl>

        <FormField
          label="Cómo va a llamarse en el portal"
          required
          error={estado?.error}
          hint="Podés corregirlo antes de guardar: lo que quede acá es lo que el cliente va a ver en su portal y en sus facturas."
        >
          {(campo) => (
            <Input
              {...campo}
              name="nombre"
              type="text"
              required
              maxLength={120}
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
            />
          )}
        </FormField>

        <p className="text-xs text-slate-400">
          No se toca ninguna cuenta ni ningún pago: cambia sólo el nombre del cliente, y queda registrado con
          tu nombre y la fecha.
        </p>

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button type="submit" isLoading={guardando} loadingText="Guardando...">
            Renombrar
          </Button>
          <Button type="button" variant="secondary" onClick={onClose} disabled={guardando}>
            Cancelar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default RenombrarTitularModal;
