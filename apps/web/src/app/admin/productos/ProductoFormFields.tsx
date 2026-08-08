"use client";

import { FormField } from "@/components/ui/FormField";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Textarea from "@/components/ui/Textarea";
import { CATEGORIA_PRODUCTO_LABEL } from "@/lib/constants/stock";

/**
 * Campos comunes al alta y a la edición de un producto. Se comparten para que
 * las dos pantallas no se separen: un campo agregado en una y olvidado en la
 * otra deja productos a medio configurar.
 *
 * Lo que NO está acá a propósito: el SKU (sólo en el alta, después no se edita)
 * y el stock (se mueve por el depósito, con su movimiento de kardex).
 */

/**
 * Todo string, incluso los números: estos valores llenan `defaultValue` y
 * pueden venir del producto guardado O del eco de un intento fallido (lo que el
 * usuario tenía tipeado). Pasarlos por `Number` en el camino de vuelta perdería
 * lo que escribió cuando justamente el problema fue que no era un número.
 */
export interface ValoresProducto {
  nombre?: string;
  descripcion?: string;
  categoria?: string;
  precioVenta?: string;
  costoReferencia?: string;
  stockMinimo?: string;
  imagenUrl?: string;
  requiereInstalacion?: boolean;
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

export function CamposProducto({
  valores,
  esKit = false,
}: {
  valores: ValoresProducto;
  /**
   * El producto es un KIT VIRTUAL. Cambia el campo "Stock mínimo" por una
   * explicación: en un kit el valor se guarda pero no dispara nada
   * (`nivelStock` sale por NORMAL antes de mirar el mínimo, y el badge del menú
   * tampoco lo evalúa), así que ofrecer la casilla es prometer una alerta que
   * nunca va a sonar.
   */
  esKit?: boolean;
}) {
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
            placeholder="Sensor PIR inalámbrico"
          />
        )}
      </FormField>

      <FormField label="Descripción" hint="Lo que ve el cliente en la ficha de la tienda.">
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
        <FormField label="Categoría" required>
          {(field) => (
            <Select {...field} name="categoria" required defaultValue={valores.categoria ?? "SENSOR"}>
              {Object.entries(CATEGORIA_PRODUCTO_LABEL).map(([valor, etiqueta]) => (
                <option key={valor} value={valor}>
                  {etiqueta}
                </option>
              ))}
            </Select>
          )}
        </FormField>

        <FormField label="Precio de venta" required hint="Lo que paga el cliente por unidad.">
          {(field) => (
            <Input
              {...field}
              name="precio_venta"
              type="number"
              min={0}
              step={100}
              required
              defaultValue={valores.precioVenta ?? ""}
              placeholder="45000"
            />
          )}
        </FormField>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Costo de referencia"
          hint="Lo que cuesta reponerlo. Sólo interno: el cliente nunca lo ve."
        >
          {(field) => (
            <Input
              {...field}
              name="costo_referencia"
              type="number"
              min={0}
              step={100}
              defaultValue={valores.costoReferencia ?? ""}
              placeholder="28000"
            />
          )}
        </FormField>

        {esKit ? (
          // El valor guardado viaja igual en un hidden: no ofrecerlo no puede
          // significar pisarlo con 0, porque el producto puede volver a ser
          // físico el día que se le saque el último componente.
          <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-3 py-2.5">
            <input type="hidden" name="stock_minimo" value={valores.stockMinimo ?? "0"} />
            <p className="text-sm font-medium text-slate-200">Stock mínimo</p>
            <p className="mt-0.5 text-xs text-slate-400">
              No aplica a un kit: no tiene stock propio para reponer. El aviso de faltante se
              configura en cada uno de sus componentes, que son los que se compran.
            </p>
          </div>
        ) : (
          <FormField
            label="Stock mínimo"
            hint="Debajo de este número el producto aparece con faltante en el depósito."
          >
            {(field) => (
              <Input
                {...field}
                name="stock_minimo"
                type="number"
                min={0}
                max={99999}
                step={1}
                defaultValue={valores.stockMinimo ?? "0"}
              />
            )}
          </FormField>
        )}
      </div>

      <FormField label="Foto" hint="URL de la imagen que se muestra en la tienda.">
        {(field) => (
          <Input
            {...field}
            name="imagen_url"
            type="url"
            maxLength={500}
            defaultValue={valores.imagenUrl ?? ""}
            placeholder="https://…/sensor-pir.webp"
          />
        )}
      </FormField>

      <FlagCheckbox
        name="requiere_instalacion"
        label="Requiere instalación"
        ayuda="Marcado: al pagarse el pedido se genera una orden de trabajo para el técnico."
        defaultChecked={valores.requiereInstalacion ?? true}
      />
    </>
  );
}
