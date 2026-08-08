"use client";

import { CircleSlash, Users } from "lucide-react";
import Card from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { cuentas, pesos } from "@/lib/padron/presentacion";
import type { CasoPadron, TitularSinContactoVista } from "@/lib/padron/vista";

/**
 * Las dos puntas sueltas de la conciliación, las dos de SÓLO LECTURA.
 *
 * Ninguna de las dos se resuelve desde acá: dar de alta a un contacto que
 * Treinta factura y el portal no tiene, o dar de baja a un cliente que Treinta
 * no factura, son operaciones sobre clientes reales y viven en sus propias
 * pantallas. Acá se listan para saber que existen y cuánto pesan.
 */

export function ContactosSinCandidato({
  casos,
  periodoLargo,
  onVerLineas,
}: {
  casos: CasoPadron[];
  periodoLargo: string;
  onVerLineas: (caso: CasoPadron) => void;
}) {
  const columnas: Column<CasoPadron>[] = [
    {
      id: "contacto",
      header: "Contacto en Treinta",
      cell: (caso) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{caso.contacto}</p>
          <button
            type="button"
            onClick={() => onVerLineas(caso)}
            className="mt-1 min-h-[44px] text-xs font-semibold text-orange-400 underline-offset-2 transition-colors hover:text-orange-300 hover:underline"
          >
            Ver las {caso.filas.length} líneas del export
          </button>
        </div>
      ),
    },
    {
      id: "cuentas",
      header: "Cuentas",
      align: "right",
      cell: (caso) => <span className="tabular-nums text-slate-200">{caso.cuentasEnTreinta}</span>,
    },
    {
      id: "importe",
      header: "Deuda del mes",
      align: "right",
      cell: (caso) => <span className="tabular-nums text-slate-200">{pesos(caso.importeEnTreinta)}</span>,
    },
  ];

  const totalCuentas = casos.reduce((a, c) => a + c.cuentasEnTreinta, 0);

  return (
    <section aria-labelledby="sin-candidato" className="space-y-3">
      <div>
        <h2 id="sin-candidato" className="text-lg font-bold text-white">
          Contactos que no se parecen a nadie del portal
          <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
            {casos.length}
          </span>
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          Treinta les factura {periodoLargo} y en el portal no hay ningún cliente con un nombre parecido. Son{" "}
          {cuentas(totalCuentas)} en juego. Confirmá con el listado de Treinta antes de dar de alta a nadie: por
          ahora esto es sólo para mirar.
        </p>
      </div>

      <DataTable
        columns={columnas}
        rows={casos}
        keyExtractor={(caso) => caso.contacto}
        caption={`Contactos de Treinta sin ningún cliente parecido en el portal para ${periodoLargo}`}
        emptyState={
          <EmptyState
            icon={CircleSlash}
            tone="success"
            title="Ninguno quedó suelto"
            description="Todos los contactos de la planilla tienen al menos un cliente parecido en el portal."
          />
        }
        renderCard={(caso) => (
          <Card className="space-y-2 p-4">
            <p className="font-medium text-white">{caso.contacto}</p>
            <p className="text-xs text-slate-400 tabular-nums">
              {cuentas(caso.cuentasEnTreinta)} · {pesos(caso.importeEnTreinta)}
            </p>
            <button
              type="button"
              onClick={() => onVerLineas(caso)}
              className="min-h-[44px] text-xs font-semibold text-orange-400 transition-colors hover:text-orange-300"
            >
              Ver las {caso.filas.length} líneas
            </button>
          </Card>
        )}
      />
    </section>
  );
}

export function TitularesSinContacto({
  titulares,
  periodoLargo,
}: {
  titulares: TitularSinContactoVista[];
  periodoLargo: string;
}) {
  const columnas: Column<TitularSinContactoVista>[] = [
    {
      id: "titular",
      header: "Cliente del portal",
      cell: (t) => (
        <div className="min-w-0">
          <p className="font-medium text-white">{t.nombre}</p>
          <p className="mt-0.5 font-mono text-xs text-slate-400">{t.refs.join(" · ")}</p>
        </div>
      ),
    },
    {
      id: "cuentas",
      header: "Cuentas",
      align: "right",
      cell: (t) => <span className="tabular-nums text-slate-200">{t.cuentas}</span>,
    },
    {
      id: "reclamantes",
      header: "Explicación más probable",
      cell: (t) =>
        t.reclamantes.length > 0 ? (
          <p className="text-xs text-slate-300">
            Treinta le factura bajo otro nombre: lo reclama {t.reclamantes.join(", ")}. Falta confirmar el
            vínculo en la cola.
          </p>
        ) : (
          <p className="text-xs text-slate-400">Lo más probable es que ya haya pagado el mes.</p>
        ),
    },
  ];

  return (
    <section aria-labelledby="titulares-sin-contacto" className="space-y-3">
      <div>
        <h2 id="titulares-sin-contacto" className="text-lg font-bold text-white">
          Clientes del portal que no aparecen en la planilla
          <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
            {titulares.length}
          </span>
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-slate-400">
          <strong className="text-slate-300">Esto no es una lista de bajas.</strong> La planilla es de deudas de{" "}
          {periodoLargo}: la explicación más probable de que un cliente no figure es que YA PAGÓ. También puede
          ser que Treinta le facture bajo otro nombre. Para distinguirlo hace falta el listado de contactos de
          Treinta, que no es esta planilla.
        </p>
      </div>

      <DataTable
        columns={columnas}
        rows={titulares}
        keyExtractor={(t) => t.perfil_id}
        caption={`Clientes del portal sin ningún contacto de Treinta que los reclame en firme para ${periodoLargo}`}
        emptyState={
          <EmptyState
            icon={Users}
            tone="success"
            title="Todos los clientes están conciliados"
            description="Cada cliente del portal tiene su contacto de Treinta identificado."
          />
        }
        renderCard={(t) => (
          <Card className="space-y-2 p-4">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 font-medium text-white">{t.nombre}</p>
              <span className="shrink-0 text-xs tabular-nums text-slate-400">{cuentas(t.cuentas)}</span>
            </div>
            <p className="font-mono text-xs text-slate-400">{t.refs.join(" · ")}</p>
            <p className="text-xs text-slate-400">
              {t.reclamantes.length > 0
                ? `Treinta le factura bajo otro nombre: lo reclama ${t.reclamantes.join(", ")}.`
                : "Lo más probable es que ya haya pagado el mes."}
            </p>
          </Card>
        )}
      />
    </section>
  );
}
