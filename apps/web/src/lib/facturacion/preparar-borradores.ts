"use server";

import { prisma } from "@/lib/prisma/client";
import { registrarAudit } from "@/lib/audit";
import { siteConfig } from "@/config/site";
import { conceptosDeCuenta } from "@/lib/tarifario";
import { cargarCatalogo, contratacionesVigentes, tarifaEstandarVigente } from "@/lib/servicios/catalogo";

export interface ResultadoBorradores {
  creadas: number;
  omitidas: number;
  errores: { perfil_id: string; nombre: string; error: string }[];
}

/**
 * Genera borradores de Factura C para todos los titulares con cuentas activas.
 * Idempotente: si ya existe un borrador para el período, lo omite.
 * Se llama desde cron-mensual.ts el día 1 de cada mes.
 *
 * Los ítems salen de `conceptosDeCuenta` (src/lib/tarifario.ts) — la MISMA
 * función que calcula el importe del `Pago` del mes, así lo facturado y lo
 * cobrado cuadran por construcción. Una cuenta sin contrataciones vigentes
 * genera exactamente el ítem de siempre ("mantenimiento y servicio de alarma"
 * al costo mensual o a la tarifa estándar).
 */
export async function prepararBorradoresFactura(
  periodo_desde: Date,
  periodo_hasta: Date,
  admin_id = "system"
): Promise<ResultadoBorradores> {
  // Solo perfiles marcados como requiere_factura con al menos una cuenta ACTIVA
  const [catalogo, perfiles] = await Promise.all([
    cargarCatalogo(),
    prisma.perfil.findMany({
      where: {
        activo: true,
        requiere_factura: true,
        cuentas: {
          some: { estado: "ACTIVA" },
        },
      },
      include: {
        cuentas: {
          where: { estado: "ACTIVA" },
          select: { id: true, descripcion: true, costo_mensual: true, softguard_ref: true },
        },
      },
      orderBy: { nombre: "asc" },
    }),
  ]);

  // Catálogo, tarifa y contrataciones de TODAS las cuentas por adelantado: el
  // loop de abajo no puede pegarle a la base una vez por cuenta.
  const cuentaIds = perfiles.flatMap((p) => p.cuentas.map((c) => c.id));
  const [tarifaBase, contratacionesPorCuenta] = await Promise.all([
    tarifaEstandarVigente(periodo_desde, catalogo),
    contratacionesVigentes(cuentaIds, periodo_desde),
  ]);
  const idsServicioPorCodigo = new Map<string, string>();
  for (const servicio of catalogo.values()) {
    if (servicio.id) idsServicioPorCodigo.set(servicio.codigo, servicio.id);
  }

  // PRE-MIGRACIÓN — `factura_items.servicio_id` recién existe cuando se aplica
  // prisma/sql-manual/2026-08-07_servicios-catalogo.sql, el mismo archivo que
  // crea `servicios`. Si el catálogo vino vacío estamos (o antes del SQL, o sin
  // seed) y mandar la columna haría fallar el INSERT de CADA factura: un mes
  // entero sin borradores. Sin catálogo todos los ítems son del abono legacy y
  // su `servicio_id` sería null igual, así que omitir la columna no pierde nada.
  const catalogoDisponible = catalogo.size > 0;

  const resultado: ResultadoBorradores = { creadas: 0, omitidas: 0, errores: [] };

  for (const perfil of perfiles) {
    try {
      // Idempotencia: omitir si ya existe borrador para este titular y período.
      //
      // `periodo_hasta` entra en la condición (antes alcanzaba con
      // `periodo_desde`) porque desde la tienda hay OTRAS facturas del mismo
      // titular: la de una venta usa el día del pago en las dos puntas
      // (`desde = hasta`, ver preparar-borrador-pedido.ts). Sin esta segunda
      // columna, una compra hecha un día 1° tenía el mismo `periodo_desde` que
      // el abono de ese mes y hacía omitir el borrador mensual del cliente —
      // un mes entero sin facturar por haber comprado un sensor.
      const existente = await prisma.factura.findFirst({
        where: {
          perfil_id: perfil.id,
          periodo_desde,
          periodo_hasta,
          estado: { in: ["BORRADOR", "EMITIDA_MANUAL", "EMITIDA_WSFE"] },
        },
      });

      if (existente) {
        resultado.omitidas++;
        continue;
      }

      // Armar ítems — uno por concepto contratado de cada cuenta activa
      const items = perfil.cuentas.flatMap((cuenta) =>
        conceptosDeCuenta({
          costoMensual: cuenta.costo_mensual === null ? null : Number(cuenta.costo_mensual),
          contrataciones: contratacionesPorCuenta.get(cuenta.id) ?? [],
          catalogo,
          tarifaEstandar: tarifaBase,
          al: periodo_desde,
        }).map((concepto) => ({
          cuenta_id: cuenta.id,
          ...(catalogoDisponible
            ? {
                servicio_id: concepto.servicio_codigo
                  ? (idsServicioPorCodigo.get(concepto.servicio_codigo) ?? null)
                  : null,
              }
            : {}),
          descripcion: concepto.descripcion,
          cantidad:    concepto.cantidad,
          precio_unit: concepto.precio_unit,
          subtotal:    concepto.subtotal,
        })),
      );

      // Redondeo a 2 decimales: con varios conceptos por cuenta la suma cruda
      // puede arrastrar residuo binario y el total de la factura tiene que ser
      // exactamente la suma de sus ítems.
      const subtotal = Math.round(items.reduce((acc, it) => acc + it.subtotal, 0) * 100) / 100;

      const fecha_vto = new Date(periodo_desde);
      fecha_vto.setDate(siteConfig.fiscal.diaVtoPago);

      await prisma.factura.create({
        data: {
          perfil_id:             perfil.id,
          tipo:                  "FACTURA_C",
          cuit_emisor:           siteConfig.fiscal.cuitRaw,
          razon_social_emisor:   siteConfig.fiscal.razonSocial,
          cuit_receptor:         perfil.cuit ?? null,
          razon_social_receptor: perfil.razon_social ?? perfil.nombre,
          condicion_iva_receptor: perfil.condicion_iva ?? "RESPONSABLE_INSCRIPTO",
          periodo_desde,
          periodo_hasta,
          fecha_vto_pago:        fecha_vto,
          subtotal,
          iva:                   0,
          total:                 subtotal,
          estado:                "BORRADOR",
          generada_por:          admin_id,
          items: { create: items },
        },
      });

      resultado.creadas++;
    } catch (err) {
      resultado.errores.push({
        perfil_id: perfil.id,
        nombre:    perfil.nombre,
        error:     err instanceof Error ? err.message : String(err),
      });
    }
  }

  await registrarAudit({
    admin_id,
    admin_nombre: admin_id === "system" ? "Cron prepararBorradores" : admin_id,
    accion: "FACTURAS_BORRADORES_GENERAR",
    entidad: "factura",
    entidad_id: "batch",
    detalle: {
      periodo: `${periodo_desde.toISOString().slice(0, 7)}`,
      creadas:  resultado.creadas,
      omitidas: resultado.omitidas,
      errores:  resultado.errores.length,
    },
  });

  return resultado;
}
