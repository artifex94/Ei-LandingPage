"use client";

import { useState } from "react";
import { FileSpreadsheet } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import type { CasoPadron, HuerfanoVista, ImportacionVista, VistaPadron } from "@/lib/padron/vista";
import { ColaDecisiones } from "./ColaDecisiones";
import { DecisionesTomadas } from "./DecisionesTomadas";
import { DetalleFilas } from "./DetalleFilas";
import { EncabezadoPadron } from "./EncabezadoPadron";
import { ContactosSinCandidato, TitularesSinContacto } from "./SeccionesSoloLectura";
import { SubirExportModal } from "./SubirExportModal";
import { TableroPadron } from "./TableroPadron";

const TUTORIAL_PADRON = [
  {
    titulo: "La planilla es de DEUDAS",
    descripcion:
      "Treinta exporta lo que está sin cobrar, no lo que se facturó. El cliente que ya pagó el mes no aparece: nunca leas una ausencia como 'no le facturamos'.",
  },
  {
    titulo: "Paso 1 — Subir la planilla",
    descripcion:
      "Se lee el archivo, se cruzan los contactos contra los clientes del portal y se guardan las propuestas. Nada de esto toca clientes, cuentas ni pagos.",
  },
  {
    titulo: "Paso 2 — Decidir la cola",
    descripcion:
      "Lo que el sistema da por seguro viene tildado. Lo ambiguo viene sin tildar y con la lista de candidatos: elegís el cliente correcto, o cerrás el contacto sin cliente.",
  },
  {
    titulo: "Paso 3 — Las decisiones quedan",
    descripcion:
      "Lo que resolvés se guarda con tu nombre y la fecha, y el mes que viene no vuelve a preguntar. Si te equivocaste, 'Deshacer' lo devuelve a la cola.",
  },
];

/**
 * La pantalla de conciliación del padrón.
 *
 * Es un componente de cliente porque toda la interacción vive acá —selección
 * del lote, filtros, modales—, pero NO calcula nada: el cruce entre Treinta y
 * el portal ya viene resuelto del servidor con las mismas funciones que corre
 * el script de auditoría.
 */
export function VistaPadronPantalla({
  importacion,
  vista,
  huerfanos,
}: {
  importacion: ImportacionVista | null;
  vista: VistaPadron | null;
  huerfanos: HuerfanoVista[];
}) {
  const [subiendo, setSubiendo] = useState(false);
  const [detalle, setDetalle] = useState<CasoPadron | null>(null);

  const periodoLargo = importacion?.periodoLargo ?? "";

  return (
    <div className="space-y-8">
      <TutorialContextual section="padron" titulo="Conciliación del padrón" steps={TUTORIAL_PADRON} />

      <EncabezadoPadron importacion={importacion} onSubir={() => setSubiendo(true)} />

      {!importacion || !vista ? (
        <EmptyState
          icon={FileSpreadsheet}
          title={importacion ? "No se pudo leer el mes de esta importación" : "Todavía no subiste ninguna planilla"}
          description={
            importacion
              ? "La importación quedó guardada con un mes que la pantalla no puede interpretar. Volvé a subir la planilla."
              : "Descargá de Treinta la planilla de deudas y subila acá. El sistema la cruza contra los clientes del portal y te deja resolver quién es quién."
          }
          action={{ label: "Subir la primera planilla", onClick: () => setSubiendo(true) }}
        />
      ) : (
        <>
          <TableroPadron resumen={vista.resumen} />

          {/*
            La `key` lista qué contactos hay en la cola. Cuando se guarda un
            lote o se importa otra planilla, la lista cambia y el componente se
            remonta con la selección por defecto: arrastrar los tildes de una
            cola que ya no existe sólo puede confundir.
          */}
          <ColaDecisiones
            key={vista.cola.map((c) => c.contacto).join("|")}
            casos={vista.cola}
            periodoLargo={periodoLargo}
            onVerLineas={setDetalle}
          />

          <DecisionesTomadas
            casos={vista.resueltos}
            huerfanos={huerfanos}
            fueraDelExport={vista.fueraDelExport}
            periodoLargo={periodoLargo}
            onVerLineas={setDetalle}
          />

          <ContactosSinCandidato
            casos={vista.sinCandidato}
            periodoLargo={periodoLargo}
            onVerLineas={setDetalle}
          />

          <TitularesSinContacto titulares={vista.titularesSinContacto} periodoLargo={periodoLargo} />
        </>
      )}

      <SubirExportModal open={subiendo} onClose={() => setSubiendo(false)} />

      {detalle && (
        <DetalleFilas caso={detalle} periodoLargo={periodoLargo} onClose={() => setDetalle(null)} />
      )}
    </div>
  );
}

export default VistaPadronPantalla;
