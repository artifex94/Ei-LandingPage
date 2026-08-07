import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { prisma } from "@/lib/prisma/client";
import { EmptyState } from "@/components/ui/EmptyState";
import { getSesionReal } from "@/lib/auth/session";
import { BotonEnviarWhatsApp } from "@/components/admin/BotonEnviarWhatsApp";
import { ColaSuspensionHoy } from "@/components/admin/ColaSuspensionHoy";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import { motivosDeCobranza, agruparPagosPorCuenta, UMBRAL_MORA } from "@/lib/mensajeria-motivos";
import { etiquetaCuenta } from "@/lib/whatsapp";
import { getParam } from "@/lib/parametros";
import { configDe, type AudienciaTesoreria } from "./audiencia";

/**
 * Vista de MOROSIDAD compartida por `/admin/morosidad` y `/cobros`.
 *
 * Unifica lo que cada lado tenía de más: la cola "A suspender hoy" y el total
 * general por cobrar vivían solo en /cobros; el export a Excel, los links a las
 * fichas y la guía contextual solo en /admin. Ahora las dos audiencias ven todo.
 *
 * Los links a las fichas de administración NO dependen de la ruta sino de la
 * SESIÓN REAL: un ADMIN que entra por /cobros los ve, un empleado con
 * `puede_facturar` no (ese perfil no tiene acceso a /admin/*, el link sería una
 * redirección a su portal).
 */

const TUTORIAL_MOROSIDAD = [
  {
    titulo: "Cómo se define un moroso",
    descripcion: "Cuentas con pagos vencidos de meses anteriores sin regularizar. Se calcula automáticamente al cargar la página.",
  },
  {
    titulo: "Contactar por WhatsApp",
    descripcion: "Cada titular tiene un botón de WhatsApp que abre un mensaje pre-redactado con el detalle de su deuda. Es la forma más rápida de gestionar.",
  },
  {
    titulo: "Regularizar un pago vencido",
    descripcion: "Cuando el cliente paga, entrá a Pagos → buscá el mes vencido → registralo manualmente. Desaparece del listado de morosidad.",
  },
  {
    titulo: "Suspender una cuenta",
    descripcion: 'La cola "A suspender hoy" lista las cuentas que superaron los días de gracia. Suspender o condonar siempre pide justificación: la decisión nunca es automática.',
  },
];

const MESES = ["", "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

export async function MorosidadVista({ audiencia }: { audiencia: AudienciaTesoreria }) {
  const cfg = configDe(audiencia);
  const ahora = new Date();
  const mesActual = ahora.getMonth() + 1;
  const anioActual = ahora.getFullYear();

  // Un pago se considera vencido si:
  //   a) su estado es "VENCIDO" (cron ya lo transitó), O
  //   b) su estado es "PENDIENTE" y corresponde a un mes anterior al actual
  //      (cron aún no corrió pero el período ya pasó).
  const filtroPagoVencido = {
    OR: [
      { estado: "VENCIDO" as const },
      {
        estado: "PENDIENTE" as const,
        OR: [
          { anio: { lt: anioActual } },
          { anio: anioActual, mes: { lt: mesActual } },
        ],
      },
    ],
  };

  // Las cuatro lecturas son independientes: un solo hop a la BD.
  const [sesion, umbralMora, candidatosAbiertos, cuentasVencidas] = await Promise.all([
    getSesionReal(),
    getParam("UMBRAL_MORA", UMBRAL_MORA),
    // Cola "A suspender hoy" (Fase 3 plan maestro): candidatos abiertos generados
    // por el cron mensual. Suspender/condonar es siempre decisión del tesorero.
    prisma.candidatoSuspension.findMany({
      where: { resuelto_en: null },
      include: {
        cuenta: {
          select: {
            descripcion: true,
            calle: true,
            softguard_ref: true,
            perfil: { select: { nombre: true } },
          },
        },
      },
      orderBy: { dpd: "desc" },
    }),
    // Select fino: solo lo que la página y el botón de WhatsApp consumen
    // (el include arrastraba la cuenta completa con proyección sg_* y notas).
    prisma.cuenta.findMany({
      where: {
        estado: { not: "BAJA_DEFINITIVA" },
        pagos: { some: filtroPagoVencido },
      },
      select: {
        id: true,
        descripcion: true,
        calle: true,
        softguard_ref: true,
        perfil: { select: { id: true, nombre: true, telefono: true, email: true } },
        pagos: {
          where: filtroPagoVencido,
          orderBy: [{ anio: "asc" as const }, { mes: "asc" as const }],
          select: { id: true, mes: true, anio: true, importe: true, estado: true },
        },
      },
      orderBy: { descripcion: "asc" },
    }),
  ]);

  const esAdmin = sesion?.perfil.rol === "ADMIN";

  const filasColaSuspension = candidatosAbiertos.map((c) => ({
    id: c.id,
    clienteNombre: c.cuenta.perfil.nombre,
    cuentaEtiqueta: etiquetaCuenta(
      { descripcion: c.cuenta.descripcion, calle: c.cuenta.calle, softguardRef: c.cuenta.softguard_ref },
      "plano",
    ),
    dpd: c.dpd,
    deudaTotal: Number(c.deuda_total),
  }));

  // Criterio por MONTO, igual que `rankingDeudores` del hub: una cuenta
  // bonificada genera cuotas de $0 que vencen igual, y deber $0 no es adeudar.
  // Compartir el criterio es lo que impide que el contador "al día" del hub y
  // este listado se contradigan.
  const morosas = cuentasVencidas.filter(
    (c) => c.pagos.reduce((s, p) => s + Number(p.importe), 0) > 0,
  );

  // Agrupar por cliente
  const porCliente = new Map<string, {
    perfil: typeof morosas[0]["perfil"];
    cuentas: typeof morosas;
  }>();

  for (const cuenta of morosas) {
    const cid = cuenta.perfil.id;
    if (!porCliente.has(cid)) {
      porCliente.set(cid, { perfil: cuenta.perfil, cuentas: [] });
    }
    porCliente.get(cid)!.cuentas.push(cuenta);
  }

  const grupos = Array.from(porCliente.values()).sort((a, b) =>
    a.perfil.nombre.localeCompare(b.perfil.nombre)
  );

  const totalGeneral = morosas.reduce(
    (s, c) => s + c.pagos.reduce((ps, p) => ps + Number(p.importe), 0),
    0
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-white">Morosidad</h1>
          <p className="text-sm text-slate-400 mt-1">
            {morosas.length} cuenta{morosas.length !== 1 ? "s" : ""} con pagos vencidos ·{" "}
            <span className="text-orange-300 font-semibold">
              ${totalGeneral.toLocaleString("es-AR")}
            </span>{" "}
            por cobrar
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link
            href={cfg.tesoreriaHref}
            className="text-sm font-semibold text-orange-400 hover:text-orange-300 transition-colors px-2 py-2 min-h-[44px] flex items-center"
          >
            Ver tesorería →
          </Link>
          <a
            href="/api/admin/export?tipo=morosidad"
            aria-label="Exportar morosidad a Excel"
            className="bg-industrial-700 hover:bg-industrial-600 text-slate-300 font-medium px-3 py-2 rounded-lg min-h-[44px] flex items-center text-sm transition-colors"
          >
            ↓ Excel
          </a>
        </div>
      </div>

      <ColaSuspensionHoy candidatos={filasColaSuspension} />

      {grupos.length === 0 ? (
        <EmptyState
          tone="success"
          icon={CheckCircle2}
          title="Sin cuentas en morosidad"
          description="Todas las cuentas tienen sus pagos al día."
        />
      ) : (
        <div className="space-y-6">
          {grupos.map(({ perfil, cuentas }) => {
            const totalVencido = cuentas.reduce(
              (s, c) => s + c.pagos.reduce((ps, p) => ps + Number(p.importe), 0),
              0
            );
            // El desglose por cuenta se arma siempre (sin gate): motivosDeCobranza descarta
            // las cuentas sin deuda y el template colapsa al formato clásico si queda 1 sola.
            const motivos = motivosDeCobranza(
              perfil.nombre,
              cuentas.flatMap((c) => c.pagos).map((p) => ({
                mes: p.mes,
                anio: p.anio,
                importe: Number(p.importe),
                estado: p.estado,
              })),
              agruparPagosPorCuenta(
                cuentas.map((c) => ({
                  descripcion: c.descripcion,
                  calle: c.calle,
                  softguard_ref: c.softguard_ref,
                  pagos: c.pagos.map((p) => ({
                    mes: p.mes,
                    anio: p.anio,
                    importe: Number(p.importe),
                    estado: p.estado,
                  })),
                })),
              ),
              umbralMora,
            );

            return (
              <div
                key={perfil.id}
                className="bg-industrial-800 border border-orange-700/40 rounded-xl overflow-hidden"
              >
                {/* Header del cliente */}
                <div className="bg-orange-950/30 px-5 py-4 flex items-start justify-between gap-4">
                  <div>
                    {esAdmin ? (
                      <Link
                        href={`/admin/clientes/${perfil.id}`}
                        className="font-bold text-white hover:text-orange-400 transition-colors text-lg"
                      >
                        {perfil.nombre}
                      </Link>
                    ) : (
                      <p className="font-bold text-white text-lg">{perfil.nombre}</p>
                    )}
                    <div className="flex flex-wrap gap-3 mt-1 text-sm text-slate-400">
                      {perfil.email && <span>{perfil.email}</span>}
                      {perfil.telefono && (
                        <a
                          href={`tel:${perfil.telefono.replace(/\D/g, "")}`}
                          className="hover:text-white transition-colors"
                        >
                          {perfil.telefono}
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <p className="text-orange-300 font-bold text-lg">
                        ${totalVencido.toLocaleString("es-AR")}
                      </p>
                      <p className="text-orange-400 text-xs">Total vencido</p>
                    </div>
                    <BotonEnviarWhatsApp
                      destinatario={{ nombre: perfil.nombre, telefono: perfil.telefono }}
                      motivos={motivos}
                      historial={{ perfilId: perfil.id }}
                      entidad="perfil"
                      entidadId={perfil.id}
                      subtitulo={`Debe $${totalVencido.toLocaleString("es-AR")}`}
                    />
                  </div>
                </div>

                {/* Cuentas del cliente */}
                <div className="divide-y divide-industrial-700">
                  {cuentas.map((cuenta) => {
                    const subtotal = cuenta.pagos.reduce((s, p) => s + Number(p.importe), 0);
                    return (
                      <div key={cuenta.id} className="px-5 py-4">
                        <div className="flex items-start justify-between gap-4 mb-3">
                          <div>
                            {esAdmin ? (
                              <Link
                                href={`/admin/cuentas/${cuenta.id}`}
                                className="font-semibold text-white hover:text-orange-400 transition-colors text-sm"
                              >
                                {cuenta.descripcion}
                              </Link>
                            ) : (
                              <p className="font-semibold text-white text-sm">{cuenta.descripcion}</p>
                            )}
                            <p className="text-xs text-slate-500 mt-0.5">
                              Ref: {cuenta.softguard_ref ?? "—"}
                            </p>
                          </div>
                          <p className="text-orange-300 font-bold text-sm shrink-0">
                            ${subtotal.toLocaleString("es-AR")}
                          </p>
                        </div>

                        {/* Pills de meses vencidos */}
                        <div className="flex flex-wrap gap-2">
                          {cuenta.pagos.map((p) => (
                            <span
                              key={p.id}
                              className="bg-orange-900/40 border border-orange-700/50 text-orange-300 text-xs font-medium px-2.5 py-1 rounded-full"
                            >
                              {MESES[p.mes]} {p.anio} — ${Number(p.importe).toLocaleString("es-AR")}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {cfg.mostrarTutorial && (
        <TutorialContextual
          section="morosidad"
          titulo="Guía rápida — Morosidad"
          steps={TUTORIAL_MOROSIDAD}
          sobreNavInferior={cfg.navInferiorMobile}
        />
      )}
    </div>
  );
}

export default MorosidadVista;
