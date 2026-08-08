"use client";

import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import Textarea from "@/components/ui/Textarea";

/**
 * Campos comunes al alta y a la edición de un servicio. Se comparten para que
 * las dos pantallas no se separen: un flag agregado en una y olvidado en la
 * otra deja servicios a medio configurar.
 */

export interface ValoresServicio {
  nombre?: string;
  descripcion?: string | null;
  grupoExclusivo?: string | null;
  requiereCodigo?: string | null;
  metadata?: string | null;
  orden?: number;
  facturable?: boolean;
  contratableOnline?: boolean;
  permiteCantidad?: boolean;
}

/** Checkbox con target táctil de 44px y ayuda debajo. */
export function FlagCheckbox({
  name,
  label,
  ayuda,
  defaultChecked,
}: {
  name: string;
  label: string;
  ayuda: string;
  defaultChecked: boolean;
}) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5">
      <input
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        className="mt-0.5 h-5 w-5 flex-shrink-0 accent-orange-500"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-200">{label}</span>
        <span className="block text-xs text-slate-400">{ayuda}</span>
      </span>
    </label>
  );
}

export function CamposServicio({ valores }: { valores: ValoresServicio }) {
  return (
    <>
      <FormField label="Nombre" required>
        {(field) => (
          <Input
            {...field}
            name="nombre"
            required
            maxLength={120}
            defaultValue={valores.nombre ?? ""}
            placeholder="SmartPanics full"
          />
        )}
      </FormField>

      <FormField label="Descripción" hint="Lo que ve el cliente en la ficha del portal.">
        {(field) => (
          <Textarea
            {...field}
            name="descripcion"
            rows={3}
            maxLength={1000}
            defaultValue={valores.descripcion ?? ""}
          />
        )}
      </FormField>

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Grupo exclusivo"
          hint="Dos servicios del mismo grupo no pueden estar vigentes a la vez."
        >
          {(field) => (
            <Input
              {...field}
              name="grupo_exclusivo"
              maxLength={60}
              defaultValue={valores.grupoExclusivo ?? ""}
              placeholder="SMARTPANICS"
            />
          )}
        </FormField>

        <FormField
          label="Requiere el servicio"
          hint="Código de otro servicio que tiene que estar vigente para contratar éste."
        >
          {(field) => (
            <Input
              {...field}
              name="requiere_codigo"
              maxLength={30}
              defaultValue={valores.requiereCodigo ?? ""}
              placeholder="SP_FULL"
            />
          )}
        </FormField>
      </div>

      <FormField
        label="Ficha comercial (JSON)"
        hint='Lo usa el portal para mostrar qué incluye. Ej: {"dispositivos":8,"funciones":["Geocercas"]}'
      >
        {(field) => (
          <Textarea
            {...field}
            name="metadata"
            rows={3}
            maxLength={4000}
            defaultValue={valores.metadata ?? ""}
            className="font-mono text-xs"
          />
        )}
      </FormField>

      <FormField label="Orden de presentación" hint="Menor primero. Se usa en el portal y en el listado.">
        {(field) => (
          <Input
            {...field}
            name="orden"
            type="number"
            min={0}
            max={9999}
            defaultValue={valores.orden ?? 0}
          />
        )}
      </FormField>

      <div className="grid gap-2 sm:grid-cols-3">
        <FlagCheckbox
          name="facturable"
          label="Se factura"
          ayuda="Desmarcado: se lista como incluido y suma $0."
          defaultChecked={valores.facturable ?? true}
        />
        <FlagCheckbox
          name="contratable_online"
          label="Se vende online"
          ayuda="El cliente lo puede pedir desde el portal."
          defaultChecked={valores.contratableOnline ?? false}
        />
        <FlagCheckbox
          name="permite_cantidad"
          label="Se vende por unidad"
          ayuda="Permite contratar más de uno (porterías, vehículos)."
          defaultChecked={valores.permiteCantidad ?? false}
        />
      </div>
    </>
  );
}
