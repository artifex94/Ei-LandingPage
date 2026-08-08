"use client";

import { useActionState, useEffect, useRef } from "react";
import Button from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { analizarCuentasSoftguard } from "@/app/admin/padron/acciones-diferencias";
import type { AnalisisSoftguard, EstadoAnalisisSoftguard } from "@/lib/padron/faltantes";

/**
 * Subir el Reporte de Cuentas que se descarga de SoftGuard.
 *
 * Es la mitad del dato que la planilla de Treinta no trae: Treinta dice CUÁNTAS
 * cuentas tiene cada cliente, SoftGuard dice CUÁLES son y con qué código.
 *
 * EL ARCHIVO NO SE GUARDA. El resultado del análisis vive mientras la pantalla
 * esté abierta y al recargar hay que volver a subirlo. Es a propósito: el
 * reporte es una foto de la central que envejece en horas, y guardarlo obligaría
 * a mantener sincronizadas dos copias del mismo padrón. Se avisa acá para que no
 * sorprenda.
 */
export function SubirCuentasSoftguardModal({
  open,
  onClose,
  onAnalisis,
}: {
  open: boolean;
  onClose: () => void;
  onAnalisis: (analisis: AnalisisSoftguard) => void;
}) {
  const [estado, accion, enviando] = useActionState<EstadoAnalisisSoftguard | null, FormData>(
    analizarCuentasSoftguard,
    null,
  );
  const toast = useToast();

  /**
   * Qué resultado ya se avisó.
   *
   * El componente NUNCA se desmonta (el `if (!open)` va después de los hooks),
   * así que el último resultado bueno queda cargado para siempre. Sin esta marca
   * cualquier re-render del padre volvería a correr el efecto y cerraría el modal
   * que se acaba de abrir. Mismo patrón que `SubirExportModal`.
   */
  const avisado = useRef<EstadoAnalisisSoftguard | null>(null);

  useEffect(() => {
    if (!estado?.analisis || avisado.current === estado) return;
    avisado.current = estado;
    onAnalisis(estado.analisis);
    toast({ title: "Reporte de SoftGuard leído", description: estado.ok });
    onClose();
  }, [estado, toast, onClose, onAnalisis]);

  if (!open) return null;

  return (
    <Modal
      open
      onClose={onClose}
      title="Subir el reporte de cuentas de SoftGuard"
      description="Es el «Reporte de Cuentas» que bajás de SoftGuard, sin abrirlo ni volver a guardarlo."
    >
      <form action={accion} className="space-y-5">
        <FormField
          label="Reporte de cuentas (.xls)"
          required
          error={estado?.error}
          hint="Trae el código de cada cuenta (ESI-####), el nombre y la dirección. Es lo que la planilla de Treinta no tiene."
        >
          {(campo) => (
            <input
              {...campo}
              name="archivo"
              type="file"
              accept=".xls,.xlsx"
              required
              className="block w-full cursor-pointer rounded-lg border border-slate-600 bg-slate-700 p-2 text-sm text-slate-200 file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-tactical-500 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-slate-900 hover:file:bg-tactical-400"
            />
          )}
        </FormField>

        <p className="text-xs text-slate-400">
          No se guarda nada: el reporte se lee, se cruza contra el portal y el resultado queda a la vista
          mientras no recargues la página. Las altas se confirman después, de a una.
        </p>

        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <Button type="submit" isLoading={enviando} loadingText="Leyendo el reporte...">
            Subir y cruzar
          </Button>
          <Button type="button" variant="secondary" onClick={onClose} disabled={enviando}>
            Cancelar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default SubirCuentasSoftguardModal;
