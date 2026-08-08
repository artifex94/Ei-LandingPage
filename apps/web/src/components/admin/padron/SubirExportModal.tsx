"use client";

import { useActionState, useEffect, useRef } from "react";
import Button from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { importarExportTreinta } from "@/app/admin/padron/actions";
import type { EstadoAccionPadron } from "@/lib/padron/tipos";

/**
 * Subir la planilla de deudas que se descarga de Treinta.
 *
 * El período NO se elige acá: sale del mes más reciente que trae el archivo, y
 * se avisa antes de subir. Que lo decida el archivo es lo que hace que subir el
 * mismo export dos veces actualice la misma importación en vez de duplicarla.
 *
 * El input de archivo no se puede "recordar" entre intentos —el navegador no
 * deja rellenarlo por seguridad—, así que ante un error el modal queda abierto
 * con el mensaje a la vista y el archivo hay que volver a elegirlo. Es la única
 * forma posible; por eso el mensaje dice qué corregir, no sólo que falló.
 */
export function SubirExportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [estado, accion, enviando] = useActionState<EstadoAccionPadron | null, FormData>(
    importarExportTreinta,
    null,
  );
  const toast = useToast();

  /**
   * Qué resultado ya se avisó.
   *
   * El componente NUNCA se desmonta (el `if (!open)` va después de los hooks),
   * así que `estado.ok` queda cargado para siempre después de la primera
   * importación buena. Sin esta marca, CUALQUIER re-render del padre —abrir el
   * modal, abrir el detalle de un contacto— vuelve a correr el efecto y cierra
   * el modal que se acaba de abrir, con un toast viejo encima: el botón
   * principal de la pantalla queda muerto hasta recargar. Comparar la identidad
   * del objeto de estado alcanza: `useActionState` devuelve uno nuevo por envío.
   */
  const avisado = useRef<EstadoAccionPadron | null>(null);

  useEffect(() => {
    if (!estado?.ok || avisado.current === estado) return;
    avisado.current = estado;
    toast({ title: "Planilla importada", description: estado.ok });
    onClose();
  }, [estado, toast, onClose]);

  if (!open) return null;

  return (
    <Modal
      open
      onClose={onClose}
      title="Subir la planilla de Treinta"
      description="Es el archivo de deudas que descargás de Treinta, sin abrirlo ni volver a guardarlo."
    >
      <form action={accion} className="space-y-5">
        <FormField
          label="Planilla de deudas (.xlsx)"
          required
          error={estado?.error}
          hint="Se audita el mes más reciente que traiga el archivo. Si ya subiste esta misma planilla, se actualiza la importación que ya existe."
        >
          {(campo) => (
            <input
              {...campo}
              name="archivo"
              type="file"
              accept=".xlsx,.xls"
              required
              className="block w-full cursor-pointer rounded-lg border border-slate-600 bg-slate-700 p-2 text-sm text-slate-200 file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-tactical-500 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-slate-900 hover:file:bg-tactical-400"
            />
          )}
        </FormField>

        <p className="text-xs text-slate-400">
          Nada de esto toca clientes ni cuentas: se guarda la planilla y las propuestas de vínculo. Lo que ya
          decidiste queda intacto.
        </p>

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button type="submit" isLoading={enviando} loadingText="Leyendo la planilla...">
            Subir y analizar
          </Button>
          <Button type="button" variant="secondary" onClick={onClose} disabled={enviando}>
            Cancelar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default SubirExportModal;
