"use client";

import { useState } from "react";
import { FileSpreadsheet } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import type { InformeBrecha } from "@/lib/padron/brecha";
import type { DesalineacionCosto, ResumenDesalineaciones } from "@/lib/padron/costos";
import type { CasoPadron, HuerfanoVista, ImportacionVista, VistaPadron } from "@/lib/padron/vista";
import { ColaDecisiones } from "./ColaDecisiones";
import { DecisionesTomadas } from "./DecisionesTomadas";
import { DetalleFilas } from "./DetalleFilas";
import { EncabezadoPadron } from "./EncabezadoPadron";
import { SaneamientoCostos } from "./SaneamientoCostos";
import { SeccionBrecha, SeccionSubfacturacion } from "./SeccionBrecha";
import { SeccionDiferencias } from "./SeccionDiferencias";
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
  {
    titulo: "La diferencia es un TECHO",
    descripcion:
      "«De dónde sale la diferencia» parte lo que se cobra en tres grupos y arma una lista para llamar. Es el máximo posible de la brecha: cada fila puede ser, simplemente, un cliente que ya pagó. Por eso no hay ningún botón.",
  },
  {
    titulo: "Paso 4 — Las diferencias de cantidad",
    descripcion:
      "Treinta dice CUÁNTAS cuentas tiene cada cliente; el reporte de SoftGuard dice CUÁLES son y con qué código. Con los dos, dar de alta lo que falta es confirmar en vez de tipear.",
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
  brecha,
  huerfanos,
  saneamiento,
  tarifaEstandar,
}: {
  importacion: ImportacionVista | null;
  vista: VistaPadron | null;
  /** De dónde sale la diferencia de cuentas. Null si todavía no hay planilla. */
  brecha: InformeBrecha | null;
  huerfanos: HuerfanoVista[];
  /** Cuentas cuyo precio de respaldo quedó viejo. No depende de la planilla. */
  saneamiento: { desalineaciones: DesalineacionCosto[]; resumen: ResumenDesalineaciones };
  /** Abono vigente: con eso viene pre-cargada el alta de una cuenta faltante. */
  tarifaEstandar: number;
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
            La brecha va PEGADA al tablero: es la explicación del número más
            grande y más fácil de leer al revés que hay en esta pantalla. Con la
            cola de cien contactos en el medio, "+37" se queda solo arriba y cada
            uno le pone la lectura que quiere.
          */}
          {brecha && <SeccionBrecha informe={brecha} periodoLargo={periodoLargo} />}

          {/*
            Las diferencias van ARRIBA de la cola a propósito. Son pocas (diez
            contra cien) y son las únicas filas de esta pantalla donde hay algo
            concreto que arreglar en el portal: abajo de una cola de cien
            contactos, nadie las ve.
          */}
          <SeccionDiferencias
            diferencias={vista.diferencias}
            periodoLargo={periodoLargo}
            tarifaEstandar={tarifaEstandar}
          />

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

          {/*
            El reverso de la brecha va después de todo lo que compara contra
            Treinta: no es una diferencia entre los dos sistemas, es plata que el
            portal no emite por su cuenta.
          */}
          {brecha && <SeccionSubfacturacion informe={brecha} />}

          {/*
            Va última porque NO es conciliación: no compara nada contra Treinta.
            Es mantenimiento de la base que se descubrió auditando el padrón, y
            se resuelve desde acá para no mandar a otra pantalla a corregir 184
            cuentas de a una.
          */}
          <SaneamientoCostos
            desalineaciones={saneamiento.desalineaciones}
            resumen={saneamiento.resumen}
          />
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
