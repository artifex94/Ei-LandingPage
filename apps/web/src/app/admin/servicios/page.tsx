import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma/client";
import { TutorialContextual } from "@/components/admin/TutorialContextual";
import { precioVigente } from "@/lib/tarifario";
import { aValorInputFecha, proximoInicioDeMes } from "@/lib/constants/servicios";
import { CatalogoServicios } from "./CatalogoServicios";
import { ColaSolicitudes } from "./ColaSolicitudes";
import type { ServicioFila, SolicitudFila } from "./tipos";

export const metadata: Metadata = { title: "Servicios" };

const TUTORIAL_SERVICIOS = [
  {
    titulo: "Qué es el catálogo",
    descripcion:
      "Cada fila es un producto vendible: el abono base de una instalación, la app SmartPanics del titular o un módulo. Lo que una cuenta paga por mes es la suma de lo que tiene contratado.",
  },
  {
    titulo: "Los precios no se editan",
    descripcion:
      'Se agrega un escalón nuevo con la fecha desde la que rige. Así se puede reconstruir cuánto valía el servicio en un mes ya facturado. Usá "Precios" para ver el historial y cargar el próximo.',
  },
  {
    titulo: "Discontinuar no es dar de baja",
    descripcion:
      "Discontinuar saca el servicio del catálogo comercial: deja de venderse, pero quien ya lo tiene lo sigue pagando. Para que alguien deje de pagarlo hay que darle de baja SU contratación desde la ficha de la cuenta.",
  },
  {
    titulo: "Pedidos del portal",
    descripcion:
      "Cuando un cliente contrata desde el portal queda en revisión y no cobra nada hasta que lo confirmes. Los servicios a cotizar piden el precio pactado al confirmar.",
  },
];

export default async function ServiciosAdminPage() {
  const hoy = new Date();

  const [servicios, contratacionesPorServicio, solicitudes] = await Promise.all([
    prisma.servicio.findMany({
      include: { precios: { orderBy: { vigente_desde: "desc" } } },
      orderBy: [{ orden: "asc" }, { codigo: "asc" }],
    }),
    // Contrataciones abiertas por servicio, en UNA query: es el número que
    // responde "¿a cuánta gente le corto el cobro si toco esto?".
    prisma.cuentaServicio.groupBy({
      by: ["servicio_id"],
      where: { vigente_hasta: null, estado: { not: "CANCELADA" } },
      _count: { _all: true },
    }),
    // `vigente_hasta: null` además del estado: una solicitud arrastrada por la
    // baja de su prerequisito o por la BAJA_DEFINITIVA de la cuenta ya está
    // cerrada, y confirmarla la dejaría ACTIVA con un intervalo vacío.
    prisma.cuentaServicio.findMany({
      where: { estado: "SOLICITADA", vigente_hasta: null },
      orderBy: { created_at: "asc" },
      select: {
        id: true,
        cantidad: true,
        vigente_desde: true,
        created_at: true,
        servicio: { select: { codigo: true } },
        cuenta: {
          select: {
            id: true,
            descripcion: true,
            perfil: { select: { id: true, nombre: true } },
          },
        },
      },
    }),
  ]);

  const vigentesPorServicio = new Map(
    contratacionesPorServicio.map((fila) => [fila.servicio_id, fila._count._all]),
  );

  // Escalones puros para resolver precios a cualquier fecha, no sólo a hoy.
  const preciosPorCodigo = new Map(
    servicios.map((s) => [
      s.codigo,
      s.precios.map((p) => ({ monto: Number(p.monto), vigente_desde: p.vigente_desde })),
    ]),
  );

  const filas: ServicioFila[] = servicios.map((servicio) => {
    const precios = servicio.precios.map((p) => ({
      monto: Number(p.monto),
      vigenteDesde: p.vigente_desde.toISOString().slice(0, 10),
      creadoPor: p.creado_por,
    }));

    // `servicio.precios` viene del más nuevo al más viejo: el ÚLTIMO con fecha
    // futura es el próximo que va a regir.
    const futuros = servicio.precios.filter((p) => p.vigente_desde.getTime() > hoy.getTime());
    const proximo = futuros[futuros.length - 1];

    return {
      id: servicio.id,
      codigo: servicio.codigo,
      nombre: servicio.nombre,
      descripcion: servicio.descripcion,
      tipo: servicio.tipo,
      ambito: servicio.ambito,
      grupoExclusivo: servicio.grupo_exclusivo,
      requiereCodigo: servicio.requiere_codigo,
      facturable: servicio.facturable,
      contratableOnline: servicio.contratable_online,
      permiteCantidad: servicio.permite_cantidad,
      metadata: servicio.metadata,
      orden: servicio.orden,
      activo: servicio.activo,
      precioVigente: precioVigente(preciosPorCodigo.get(servicio.codigo) ?? [], hoy),
      precioProgramado: proximo
        ? {
            monto: Number(proximo.monto),
            vigenteDesde: proximo.vigente_desde.toISOString().slice(0, 10),
            creadoPor: proximo.creado_por,
          }
        : null,
      precios,
      contratacionesVigentes: vigentesPorServicio.get(servicio.id) ?? 0,
    };
  });

  const porCodigo = new Map(filas.map((f) => [f.codigo, f]));

  const cola: SolicitudFila[] = solicitudes.map((s) => {
    const servicio = porCodigo.get(s.servicio.codigo);
    // A la fecha en que ARRANCARÍA la contratación, que es la misma que mira el
    // guard de `confirmarContratacion`. Resolverlo a hoy pedía precio pactado
    // para un servicio que sí tiene precio de lista el 1°, y ese precio pactado
    // congela la contratación: nunca más sigue los escalones del catálogo.
    const precioAlInicio = precioVigente(
      preciosPorCodigo.get(s.servicio.codigo) ?? [],
      s.vigente_desde,
    );
    return {
      id: s.id,
      cantidad: s.cantidad,
      vigenteDesde: s.vigente_desde.toISOString().slice(0, 10),
      solicitadaEl: s.created_at.toISOString(),
      servicioCodigo: s.servicio.codigo,
      servicioNombre: servicio?.nombre ?? s.servicio.codigo,
      aCotizar: precioAlInicio === null,
      precioLista: precioAlInicio,
      cuentaId: s.cuenta.id,
      cuentaDescripcion: s.cuenta.descripcion,
      titularId: s.cuenta.perfil.id,
      titularNombre: s.cuenta.perfil.nombre,
    };
  });

  return (
    <div className="max-w-5xl space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-white">Servicios</h1>
        <p className="mt-1 text-sm text-slate-400">
          Catálogo comercial y pedidos del portal. El abono mensual de cada cuenta se arma con lo que
          tiene contratado de acá.{" "}
          <Link
            href="/admin/configuracion"
            className="text-orange-400 underline underline-offset-2 transition-colors hover:text-orange-300"
          >
            La tarifa estándar
          </Link>{" "}
          es el precio del abono base.
        </p>
      </div>

      <section aria-labelledby="solicitudes-heading">
        <h2 id="solicitudes-heading" className="mb-4 text-lg font-semibold text-white">
          Pedidos del portal
          {cola.length > 0 && <span className="ml-2 text-sm font-normal text-amber-300">({cola.length})</span>}
        </h2>
        <ColaSolicitudes solicitudes={cola} />
      </section>

      <section aria-labelledby="catalogo-heading">
        <h2 id="catalogo-heading" className="mb-4 text-lg font-semibold text-white">
          Catálogo
        </h2>
        <CatalogoServicios
          servicios={filas}
          fechaSugerida={aValorInputFecha(proximoInicioDeMes(hoy))}
        />
      </section>

      <TutorialContextual
        section="servicios"
        titulo="Guía rápida — Servicios"
        steps={TUTORIAL_SERVICIOS}
      />
    </div>
  );
}
