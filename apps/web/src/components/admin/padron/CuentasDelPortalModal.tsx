"use client";

import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { cuentas, distintivoEstadoCuenta, lecturasCuentasDeMas } from "@/lib/padron/presentacion";
import type { DiferenciaVista } from "@/lib/padron/vista";
import { Distintivo } from "./Distintivo";

/**
 * Por qué el portal tiene MÁS cuentas de las que Treinta factura este mes.
 *
 * NO OFRECE NINGUNA ACCIÓN, y eso es lo importante. El número solo ("−2") empuja
 * a la conclusión más cara —"estamos cobrando de más, hay que dar de baja"—
 * cuando la explicación más probable es que el cliente YA PAGÓ esas cuentas y
 * por eso no figuran en una planilla de deudas. Este modal pone las tres
 * lecturas juntas, con las cuentas reales al lado, para que la decisión se tome
 * mirando cuáles son y no el signo del número.
 */
export function CuentasDelPortalModal({
  diferencia,
  periodoLargo,
  onClose,
}: {
  diferencia: DiferenciaVista;
  periodoLargo: string;
  onClose: () => void;
}) {
  const deMas = -diferencia.diferencia;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`${diferencia.titular}: el portal tiene ${cuentas(deMas)} más`}
      description={`Treinta le factura ${cuentas(diferencia.cuentasEnTreinta)} de ${periodoLargo} y en el portal tiene ${cuentas(diferencia.cuentasEnPortal)}. Esto NO se resuelve solo: mirá cuáles son y cuál de las tres explicaciones aplica.`}
    >
      <div className="space-y-6">
        <section aria-labelledby="cuentas-del-portal" className="space-y-2">
          <h3 id="cuentas-del-portal" className="text-sm font-semibold uppercase tracking-wide text-slate-400">
            Las {diferencia.cuentasEnPortal} cuentas que tiene en el portal
          </h3>

          {diferencia.cuentasPortal.length === 0 ? (
            <p className="text-sm text-slate-400">
              No se pudieron cargar las cuentas de este cliente. Miralas desde su ficha.
            </p>
          ) : (
            <ul className="space-y-2">
              {diferencia.cuentasPortal.map((cuenta) => (
                <li key={cuenta.ref}>
                  <Card muted className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-semibold text-white">{cuenta.ref}</p>
                      <p className="mt-0.5 text-xs text-slate-400">{cuenta.descripcion}</p>
                    </div>
                    <Distintivo datos={distintivoEstadoCuenta(cuenta.estado)} />
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="tres-lecturas" className="space-y-2">
          <h3 id="tres-lecturas" className="text-sm font-semibold uppercase tracking-wide text-slate-400">
            Las tres explicaciones posibles
          </h3>
          <ol className="space-y-2">
            {lecturasCuentasDeMas(periodoLargo).map((lectura, i) => (
              <li key={lectura.titulo}>
                <Card muted className="px-4 py-3">
                  <p className="text-sm font-semibold text-white">
                    <span className="mr-1.5 tabular-nums text-slate-400">{i + 1}.</span>
                    {lectura.titulo}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">{lectura.detalle}</p>
                </Card>
              </li>
            ))}
          </ol>
        </section>

        <p className="text-xs text-slate-400">
          Ninguna de las tres se decide desde acá: las dos primeras se confirman con el cliente o con la
          central, y la tercera se resuelve vinculando el otro contacto en la cola de decisiones.
        </p>

        <Button type="button" variant="secondary" onClick={onClose}>
          Cerrar
        </Button>
      </div>
    </Modal>
  );
}

export default CuentasDelPortalModal;
