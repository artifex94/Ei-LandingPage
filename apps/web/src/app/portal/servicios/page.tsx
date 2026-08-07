import type { Metadata } from "next";
import Link from "next/link";
import { requireSesion } from "@/lib/auth/session";
import { PortalPageHeader } from "@/components/portal/PortalPageHeader";
import { PortalSection } from "@/components/portal/PortalSection";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { DesgloseImporte } from "@/components/servicios/DesgloseImporte";
import { FichaComercial } from "@/components/servicios/FichaComercial";
import { SolicitarServicioBoton } from "@/components/portal/servicios/SolicitarServicioBoton";
import { cargarPanelServicios, type ContratacionDetalle, type OpcionPanel } from "@/lib/servicios/panel";
import {
  TEXTO_A_COTIZAR,
  estadoContratacion,
  fechaCorta,
  pesos,
  proximoInicioDeMes,
} from "@/lib/constants/servicios";

export const metadata: Metadata = { title: "Mis servicios" };

/**
 * "Mis servicios" — la relación comercial contada como la piensa el cliente.
 *
 * Se agrupa por ÁMBITO, no por cuenta: la app SmartPanics es una sola para
 * todas sus instalaciones (aunque en la base cuelgue de una cuenta portadora)
 * y el abono es de cada domicilio. Mostrarla dentro de una instalación haría
 * creer que se paga una vez por casa.
 *
 * El total sale de `conceptosDeCuenta`, la misma función que calcula el pago
 * del mes: lo que se lee acá es lo que va a decir /portal/pagos.
 */
export default async function ServiciosPortalPage() {
  const { userId } = await requireSesion();
  const panel = await cargarPanelServicios(userId);

  const desde = fechaCorta(proximoInicioDeMes());

  // El cliente no elige instalación: `panel.opcionesTitular` ya viene evaluado
  // contra la cuenta portadora que el servidor usaría para cada servicio (la
  // misma que elige `solicitarContratacion`).
  const opcionesTitular = panel.opcionesTitular.filter((o) => o.contratableOnline);

  // Una baja PROGRAMADA (el default de la baja es el 1° del mes que viene)
  // sigue cobrándose hasta esa fecha: sacarla de la pantalla mientras suma al
  // total dejaba la página contradiciéndose sola. Se va cuando ya no se cobra.
  const contratacionesVivas = panel.contrataciones.filter(
    (c) => c.estado !== "CANCELADA" && !c.terminada,
  );
  const appContratada = contratacionesVivas.filter((c) => c.ambito === "TITULAR");

  // El total se calcula a HOY; el cron lo calcula al 1° del período. Como el
  // default de toda alta y toda baja es justamente el 1° del mes que viene, la
  // ventana de desacuerdo es la norma: la leyenda del total no puede prometer
  // que el pago va a decir lo mismo cuando ya hay algo con fecha.
  const hayCambiosProgramados = contratacionesVivas.some(
    (c) => c.estado === "ACTIVA" && (c.comienzaEnElFuturo || c.vigenteHasta !== null),
  );

  if (panel.cuentas.length === 0) {
    return (
      <section aria-labelledby="servicios-heading">
        <PortalPageHeader
          eyebrow="Mi Central"
          title="Mis servicios"
          titleId="servicios-heading"
          description="Todo lo que tenés contratado con nosotros."
        />
        <EmptyState
          title="Todavía no tenés instalaciones activas"
          description="Cuando tengas una instalación en servicio, vas a ver acá lo que incluye y qué más podés sumar."
        />
      </section>
    );
  }

  return (
    <section aria-labelledby="servicios-heading" className="space-y-8">
      <PortalPageHeader
        eyebrow="Mi Central"
        title="Mis servicios"
        titleId="servicios-heading"
        description="Qué tenés contratado, cuánto pagás por mes y qué más podés sumar."
      />

      {/* ── La app: ámbito TITULAR ─────────────────────────────────────────── */}
      {/* Hoy todo lo de ámbito TITULAR del catálogo es SmartPanics (la app y sus
          módulos). Si algún día entra otro producto por titular que no sea de
          la app, este título tiene que dejar de nombrarla. */}
      <PortalSection title="Tu app SmartPanics" titleId="app-heading" ledClass="bg-tactical-400">
        {appContratada.length > 0 ? (
          <div className="space-y-3">
            {appContratada.map((contratacion) => (
              <TarjetaContratada key={contratacion.id} contratacion={contratacion} />
            ))}
            {opcionesTitular.filter((o) => o.disponible).length > 0 && (
              <details className="portal-panel px-4 py-3">
                <summary className="min-h-[44px] cursor-pointer list-none py-2 text-sm font-semibold text-slate-300 hover:text-white">
                  Podés sumar {opcionesTitular.filter((o) => o.disponible).length} servicio
                  {opcionesTitular.filter((o) => o.disponible).length === 1 ? "" : "s"} más
                </summary>
                <ul className="mt-3 grid gap-3 sm:grid-cols-2" role="list">
                  {opcionesTitular
                    .filter((o) => o.disponible)
                    .map((opcion) => (
                      <li key={opcion.codigo} className="min-w-0">
                        <TarjetaOpcion opcion={opcion} desde={desde} />
                      </li>
                    ))}
                </ul>
              </details>
            )}
          </div>
        ) : (
          <>
            <p className="mb-4 text-sm text-slate-400">
              Con SmartPanics tenés el botón de pánico y el control de tu alarma en el celular.
              Todavía no tenés ninguna versión contratada.
            </p>
            {opcionesTitular.filter((o) => o.disponible).length === 0 ? (
              <EmptyState
                title="Sin opciones disponibles"
                description="Escribinos y vemos juntos qué versión te sirve."
              />
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2" role="list">
                {opcionesTitular
                  .filter((o) => o.disponible)
                  .map((opcion) => (
                    <li key={opcion.codigo} className="min-w-0">
                      <TarjetaOpcion opcion={opcion} desde={desde} />
                    </li>
                  ))}
              </ul>
            )}
          </>
        )}
      </PortalSection>

      {/* ── Las instalaciones: ámbito CUENTA ───────────────────────────────── */}
      <PortalSection
        title="Tus instalaciones"
        titleId="instalaciones-heading"
        meta={panel.cuentas.length}
      >
        <ul className="space-y-3" role="list">
          {panel.resumen.cuentas.map((cuenta) => {
            const addons = contratacionesVivas.filter(
              (c) => c.ambito === "CUENTA" && c.cuentaId === cuenta.id,
            );
            // El importe de esta tarjeta es SÓLO lo de la instalación. Si acá
            // además se cobra la app, la ficha de la cuenta va a mostrar un
            // número más grande: se avisa para que los dos no se contradigan.
            const portados = panel.resumen.lineasTitular.filter((l) => l.cuentaId === cuenta.id);
            return (
              <li key={cuenta.id} className="portal-panel p-4">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
                  <Link
                    href={`/portal/cuentas/${cuenta.id}`}
                    className="font-semibold text-white transition-colors hover:text-tactical-400"
                  >
                    {cuenta.descripcion}
                  </Link>
                  <span className="font-mono text-sm tabular-nums text-slate-300">
                    {pesos(cuenta.subtotal)} / mes
                  </span>
                </div>

                <ul className="space-y-1.5" role="list">
                  {cuenta.lineas.map((linea) => (
                    <li
                      key={`${linea.servicio_codigo ?? "abono"}-${linea.descripcion}`}
                      className="flex flex-wrap items-baseline justify-between gap-2 text-sm"
                    >
                      <span className="text-slate-300">{linea.descripcion}</span>
                      <span className="font-mono tabular-nums text-slate-400">
                        {linea.aCotizar ? TEXTO_A_COTIZAR : pesos(linea.subtotal)}
                      </span>
                    </li>
                  ))}
                </ul>

                {portados.length > 0 && (
                  <p className="mt-3 text-xs text-slate-500">
                    Además, {portados.map((l) => l.descripcion).join(", ")} se cobra en esta
                    instalación. No es un cargo de esta casa: vale para todas y suma una sola vez
                    en tu abono.
                  </p>
                )}

                {addons.some((c) => c.estado === "SOLICITADA") && (
                  <p className="mt-3 text-xs text-amber-300">
                    Tenés un pedido en revisión para esta instalación.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </PortalSection>

      {/* ── Total ──────────────────────────────────────────────────────────── */}
      <PortalSection title="Tu abono mensual" titleId="total-heading">
        <DesgloseImporte
          lineas={[...panel.resumen.lineasTitular, ...panel.resumen.cuentas.flatMap((c) => c.lineas)]}
          total={panel.resumen.total}
          caption="Desglose del abono mensual: concepto, cantidad, precio unitario y subtotal"
        />
        <p className="mt-3 text-xs text-slate-500">
          {hayCambiosProgramados ? (
            <>
              Es lo que se te cobra hoy. Tenés cambios con fecha, así que el próximo pago de{" "}
              <Link href="/portal/pagos" className="text-orange-400 underline underline-offset-2 hover:text-orange-300">
                Mis pagos
              </Link>{" "}
              va a ser distinto: cada tarjeta dice desde cuándo.
            </>
          ) : (
            <>
              Es el mismo importe que vas a ver en{" "}
              <Link href="/portal/pagos" className="text-orange-400 underline underline-offset-2 hover:text-orange-300">
                Mis pagos
              </Link>{" "}
              cuando se genere el pago del mes.
            </>
          )}
        </p>
      </PortalSection>
    </section>
  );
}

// ── Tarjetas ────────────────────────────────────────────────────────────────

function TarjetaContratada({ contratacion }: { contratacion: ContratacionDetalle }) {
  const estado = estadoContratacion(contratacion.estado);
  // Confirmado pero todavía no vigente: no se cobra ni entra en el total hasta
  // esa fecha, así que decir "Activo" sería mentirle al cliente.
  const programada = contratacion.comienzaEnElFuturo && contratacion.estado === "ACTIVA";
  // Baja ya cargada pero todavía cobrando: el intervalo es [desde, hasta).
  const seCobraHasta = contratacion.terminada ? null : contratacion.vigenteHasta;
  const precio = contratacion.precioPactado ?? contratacion.precioLista;

  return (
    <div className="portal-panel p-4">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-white">
            {contratacion.servicioNombre}
            {contratacion.cantidad > 1 && (
              <span className="ml-1 text-slate-400">× {contratacion.cantidad}</span>
            )}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Vale para todas tus instalaciones · desde el {fechaCorta(contratacion.vigenteDesde)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <Badge
            variant={seCobraHasta ? "warning" : programada ? "info" : estado.variant}
            className="gap-1"
          >
            <span aria-hidden="true">{seCobraHasta ? "◷" : programada ? "→" : estado.icono}</span>
            {seCobraHasta
              ? `Se cobra hasta el ${fechaCorta(seCobraHasta)}`
              : programada
                ? `Empieza el ${fechaCorta(contratacion.vigenteDesde)}`
                : estado.etiqueta}
          </Badge>
          <span className="font-mono text-sm tabular-nums text-slate-300">
            {precio === null ? <span className="text-amber-300">{TEXTO_A_COTIZAR}</span> : `${pesos(precio)} / mes`}
          </span>
        </div>
      </div>
      <FichaComercial metadata={contratacion.metadata} />

      {contratacion.estado === "SOLICITADA" && (
        <p className="mt-2 text-xs text-amber-300">{estado.ayuda}</p>
      )}
      {programada && (
        <p className="mt-2 text-xs text-sky-300">
          Ya está confirmado. Se suma a tu abono a partir del{" "}
          {fechaCorta(contratacion.vigenteDesde)}.
        </p>
      )}
      {seCobraHasta && (
        <p className="mt-2 text-xs text-amber-300">
          Tiene fecha de baja: sigue en tu abono hasta el {fechaCorta(seCobraHasta)} y después deja
          de sumar.
        </p>
      )}
    </div>
  );
}

function TarjetaOpcion({ opcion, desde }: { opcion: OpcionPanel; desde: string }) {
  return (
    <div className="portal-panel flex h-full flex-col gap-3 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold text-white">{opcion.nombre}</p>
        <span className="font-mono text-sm tabular-nums text-slate-200">
          {opcion.precio === null ? (
            <span className="text-amber-300">{TEXTO_A_COTIZAR}</span>
          ) : (
            `${pesos(opcion.precio)} / mes`
          )}
        </span>
      </div>

      <div className="flex-1">
        <FichaComercial metadata={opcion.metadata} descripcion={opcion.descripcion} />
      </div>

      <SolicitarServicioBoton
        codigo={opcion.codigo}
        nombre={opcion.nombre}
        precio={opcion.precio}
        permiteCantidad={opcion.permiteCantidad}
        desde={desde}
      />
    </div>
  );
}
