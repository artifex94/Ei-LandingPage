"use client";

import { useActionState, useEffect, useState } from "react";
import { Coins, ShieldCheck } from "lucide-react";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";
import { pesos } from "@/lib/padron/presentacion";
import { alinearCostoMensual } from "@/app/admin/padron/acciones-diferencias";
import type { DesalineacionCosto, ResumenDesalineaciones } from "@/lib/padron/costos";
import type { EstadoAccionPadron } from "@/lib/padron/tipos";

/**
 * Saneamiento del precio de respaldo de las cuentas.
 *
 * QUÉ ES ESTO Y QUÉ NO ES. No cambia un peso de lo que se factura este mes: hoy
 * el importe sale de la contratación del abono y el precio viejo ni se mira. Lo
 * que arregla es el día en que esa contratación se cierre —una baja mal hecha,
 * una migración revertida—, cuando el cálculo vuelve al precio de respaldo y la
 * cuenta empieza a facturarse SOLA al valor viejo, sin que nadie apriete nada.
 *
 * TODO OPT-IN. Nada viene tildado: es una corrección de datos, no una propuesta
 * del sistema, y el que la aprieta tiene que poder decir por qué.
 *
 * El formulario es estado de React porque React 19 lo resetea en cada envío: con
 * checkboxes no controlados, un error del servidor borraría una selección de 184
 * filas.
 */
export function SaneamientoCostos({
  desalineaciones,
  resumen,
}: {
  desalineaciones: DesalineacionCosto[];
  resumen: ResumenDesalineaciones;
}) {
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [estado, enviar, guardando] = useActionState<EstadoAccionPadron | null, FormData>(
    alinearCostoMensual,
    null,
  );
  const toast = useToast();

  useEffect(() => {
    if (estado?.ok) toast({ title: "Precios alineados", description: estado.ok });
  }, [estado, toast]);

  function alternar(cuentaId: string) {
    setSeleccion((previa) => {
      const proxima = new Set(previa);
      if (proxima.has(cuentaId)) proxima.delete(cuentaId);
      else proxima.add(cuentaId);
      return proxima;
    });
  }

  function alternarTodas() {
    setSeleccion((previa) =>
      previa.size === desalineaciones.length ? new Set() : new Set(desalineaciones.map((d) => d.cuenta_id)),
    );
  }

  const columnas: Column<DesalineacionCosto>[] = [
    {
      id: "seleccion",
      header: "Incluir en la corrección",
      srOnlyHeader: true,
      className: "w-12",
      cell: (d) => (
        <label className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center">
          <input
            type="checkbox"
            checked={seleccion.has(d.cuenta_id)}
            onChange={() => alternar(d.cuenta_id)}
            className="h-5 w-5 cursor-pointer accent-tactical-500"
          />
          <span className="sr-only">
            Alinear el precio de respaldo de {d.ref}, de {d.titular}
          </span>
        </label>
      ),
    },
    {
      id: "cuenta",
      header: "Cuenta",
      cell: (d) => (
        <div className="min-w-0">
          <p className="font-mono text-sm font-semibold text-white">{d.ref}</p>
          <p className="mt-0.5 text-xs text-slate-400">
            {d.titular} · {d.descripcion}
          </p>
        </div>
      ),
    },
    {
      id: "respaldo",
      header: "Precio de respaldo de hoy",
      align: "right",
      cell: (d) => <span className="tabular-nums text-amber-300">{pesos(d.costoActual)}</span>,
    },
    {
      id: "cobra",
      header: "Lo que ya se le cobra",
      align: "right",
      cell: (d) => <span className="tabular-nums text-slate-200">{pesos(d.costoAlineado)}</span>,
    },
  ];

  const tildadas = desalineaciones.filter((d) => seleccion.has(d.cuenta_id));

  return (
    <section aria-labelledby="saneamiento-costos" className="space-y-3">
      <div className="max-w-3xl">
        <h2 id="saneamiento-costos" className="text-lg font-bold text-white">
          Precios de respaldo desactualizados
          <span className="ml-2 rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold tabular-nums text-slate-300">
            {resumen.cuentas}
          </span>
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          <strong className="text-slate-300">Esto NO cambia lo que se cobra este mes.</strong> Cada cuenta
          tiene un precio de respaldo viejo guardado aparte del abono que se le factura. Mientras el abono esté
          contratado, el respaldo ni se mira.
        </p>
        <p className="mt-1 text-sm text-slate-400">
          El problema es el día que ese abono se cierre —una baja mal hecha, un cambio de servicio—: sin abono,
          la cuenta vuelve sola al precio de respaldo y se factura más barata sin que nadie se entere.
          Alinearlos ahora es taparlo antes de que pase.
        </p>
      </div>

      {resumen.cuentas > 0 && (
        <Card muted className="px-4 py-3">
          <p className="text-sm text-slate-300">
            Hay{" "}
            <span className="font-bold tabular-nums text-white">{resumen.cuentas} cuenta(s)</span> de{" "}
            <span className="font-bold tabular-nums text-white">{resumen.titulares} cliente(s)</span> en esa
            situación. Si todos esos abonos se cayeran hoy, se dejarían de facturar{" "}
            <span className="font-bold tabular-nums text-amber-200">{pesos(resumen.riesgoMensual)}</span> por
            mes.
          </p>
        </Card>
      )}

      <form action={enviar} className="space-y-3">
        <DataTable
          columns={columnas}
          rows={desalineaciones}
          keyExtractor={(d) => d.cuenta_id}
          caption="Cuentas cuyo precio de respaldo no coincide con el abono que se les factura"
          emptyState={
            <EmptyState
              icon={ShieldCheck}
              tone="success"
              title="Ninguna cuenta tiene el precio de respaldo desactualizado"
              description="Si algún abono contratado se cerrara, todas las cuentas seguirían facturándose por el mismo importe que hoy."
            />
          }
          renderCard={(d) => (
            <Card className="space-y-2 p-4">
              <div className="min-w-0">
                <p className="font-mono text-sm font-semibold text-white">{d.ref}</p>
                <p className="mt-0.5 text-xs text-slate-400">
                  {d.titular} · {d.descripcion}
                </p>
              </div>
              <p className="text-xs tabular-nums text-slate-400">
                Respaldo de hoy: <span className="text-amber-300">{pesos(d.costoActual)}</span> · Se le cobra:{" "}
                <span className="text-slate-200">{pesos(d.costoAlineado)}</span>
              </p>
              <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={seleccion.has(d.cuenta_id)}
                  onChange={() => alternar(d.cuenta_id)}
                  className="h-5 w-5 cursor-pointer accent-tactical-500"
                />
                {/*
                  El `ref` va DENTRO del label: en el celular el lector de
                  pantalla recorre los controles y sólo anuncia su nombre
                  accesible. Sin esto las 184 casillas se llaman todas igual y no
                  hay forma de saber cuál se está tildando.
                */}
                <span>
                  Incluir en la corrección
                  <span className="sr-only">
                    {" "}
                    de {d.ref}, de {d.titular}
                  </span>
                </span>
              </label>
            </Card>
          )}
        />

        {/*
          Lo que realmente se envía. Sale del estado y no de los controles
          visibles: así una fila tildada viaja aunque la tabla se re-renderice.
        */}
        {tildadas.map((d) => (
          <input key={d.cuenta_id} type="hidden" name="cuenta_id" value={d.cuenta_id} />
        ))}

        {estado?.error && (
          <p
            role="alert"
            className="rounded-lg border border-red-800/60 bg-red-950/30 px-4 py-3 text-sm text-red-200"
          >
            {estado.error}
          </p>
        )}

        {desalineaciones.length > 0 && (
          <Card muted className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
              <span className="font-semibold tabular-nums">{tildadas.length} tildada(s)</span>
              <button
                type="button"
                onClick={alternarTodas}
                className="min-h-[44px] text-xs font-semibold text-orange-400 transition-colors hover:text-orange-300"
              >
                {seleccion.size === desalineaciones.length
                  ? `Destildar las ${desalineaciones.length}`
                  : `Tildar las ${desalineaciones.length}`}
              </button>
            </div>

            <div className="w-full sm:w-auto">
              <Button type="submit" isLoading={guardando} loadingText="Alineando..." disabled={tildadas.length === 0}>
                <Coins className="h-4 w-4" aria-hidden="true" />
                Alinear {tildadas.length} cuenta(s)
              </Button>
            </div>
          </Card>
        )}
      </form>
    </section>
  );
}

export default SaneamientoCostos;
