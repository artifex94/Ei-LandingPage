import "server-only";
import { prisma } from "@/lib/prisma/client";

export interface PendientesAdmin {
  pendingSolicitudes: number;
  pendingMantenimiento: number;
  cuentasEnMora: number;
  otsPendientes: number;
  altasUsuarioPendientes: number;
  eventosSinProcesar: number;
  morososSinContactar: number;
  feedbackPendiente: number;
  cambiosTurnoPendientes: number;
  serviciosSolicitados: number;
  stockBajo: number;
  pedidosPendientes: number;
}

interface FilaCounts {
  pending_solicitudes: number;
  pending_mantenimiento: number;
  cuentas_en_mora: number;
  ots_pendientes: number;
  altas_pendientes: number;
  eventos_sin_procesar: number;
  morosos_sin_contactar: number;
  cambios_turno_pendientes: number;
  servicios_solicitados: number;
  stock_bajo: number;
  pedidos_pendientes: number;
}

/**
 * Counts de pendientes para los badges del layout admin, consolidados en un
 * solo roundtrip a la BD (subqueries escalares) en lugar de 8 queries
 * paralelas que compiten por conexiones del pool. Medido en prod: el bloque
 * paralelo daba mediana ~142ms con picos de 350ms; esta versión ~79ms estable.
 *
 * Cada pendiente nuevo entra como una subquery MÁS en este SELECT, no como una
 * query aparte: el badge de servicios solicitados no le agrega ni un roundtrip
 * al layout.
 *
 * Los WHERE replican 1:1 los filtros previos de Prisma del layout. En
 * particular, "morosos sin contactar" usa el mismo criterio de mora que
 * /admin/morosidad y /admin/mensajeria (VENCIDO o PENDIENTE de un mes
 * anterior), para que el badge no subestime respecto del hub.
 */
export async function contarPendientesAdmin(): Promise<PendientesAdmin> {
  const hace3dias = new Date();
  hace3dias.setDate(hace3dias.getDate() - 3);

  const ahora = new Date();
  const inicioMes = new Date(ahora.getFullYear(), ahora.getMonth(), 1);
  const mesActual = ahora.getMonth() + 1;
  const anioActual = ahora.getFullYear();

  const [filas, feedbackPendiente] = await Promise.all([
    prisma.$queryRaw<FilaCounts[]>`
      SELECT
        (SELECT count(*) FROM solicitudes_cambio_info
          WHERE estado = 'PENDIENTE')::int AS pending_solicitudes,
        (SELECT count(*) FROM solicitudes_mantenimiento
          WHERE estado <> 'RESUELTA')::int AS pending_mantenimiento,
        (SELECT count(*) FROM cuentas c WHERE EXISTS (
          SELECT 1 FROM pagos p WHERE p.cuenta_id = c.id AND p.estado = 'VENCIDO'
        ))::int AS cuentas_en_mora,
        (SELECT count(*) FROM ordenes_trabajo
          WHERE estado NOT IN ('COMPLETADA', 'CANCELADA') AND (
            (fecha_visita < now()
              AND estado NOT IN ('COMPLETADA', 'CANCELADA', 'EN_SITIO', 'EN_RUTA'))
            OR (estado = 'SOLICITADA' AND created_at < ${hace3dias})
          ))::int AS ots_pendientes,
        (SELECT count(*) FROM altas_usuario
          WHERE estado = 'PENDIENTE')::int AS altas_pendientes,
        (SELECT count(*) FROM solicitudes_cambio_turno
          WHERE estado = 'PENDIENTE')::int AS cambios_turno_pendientes,
        (SELECT count(*) FROM eventos_alarma
          WHERE estado = 'NUEVO')::int AS eventos_sin_procesar,
        -- Mismo filtro que la cola de /admin/servicios: una solicitud ya cerrada
        -- (arrastrada por la baja de su prerequisito o de la cuenta) no es
        -- accionable, así que no puede inflar el badge.
        (SELECT count(*) FROM cuenta_servicios
          WHERE estado = 'SOLICITADA' AND vigente_hasta IS NULL)::int AS servicios_solicitados,
        -- Productos que necesitan atención del depósito. Replica en SQL lo que
        -- nivelStock (src/lib/stock.ts) llama distinto de NORMAL:
        --   sin unidades libres (stock - reservado <= 0)  → SIN_STOCK
        --   stock físico en el mínimo o por debajo        → BAJO
        -- Sólo cuenta los ACTIVOS: un producto discontinuado sin stock no es un
        -- pendiente, es una decisión comercial ya tomada. Es el mismo criterio
        -- del filtro "Solo con faltante" de /admin/productos, para que el badge
        -- y la pantalla no digan números distintos.
        --
        -- Los KITS van por la otra rama del CASE, no afuera. Un kit no tiene
        -- stock propio (es 0 por invariante), así que las condiciones de arriba
        -- le darían true SIEMPRE — pero excluirlos del todo rompía el mismo
        -- invariante por el otro lado: nivelStock evalúa el DISPONIBLE antes de
        -- la salida temprana de los virtuales, así que un kit que no se puede
        -- armar SI es SIN_STOCK y la pantalla lo listaba en rojo mientras el
        -- badge no contaba nada. Un kit no se arma cuando alguna de sus partes
        -- no alcanza para una unidad: es exactamente disponibleDeKit() = 0.
        -- BAJO no aplica: un kit no se repone, se reponen sus partes, que ya
        -- cuentan por su cuenta.
        -- OJO: nada de backticks en estos comentarios — cierran el template.
        (SELECT count(*) FROM productos p
          WHERE p.activo = true
            AND CASE
              WHEN EXISTS (SELECT 1 FROM producto_componentes pc WHERE pc.kit_id = p.id)
                THEN EXISTS (
                  SELECT 1 FROM producto_componentes pc
                    JOIN productos c ON c.id = pc.componente_id
                   WHERE pc.kit_id = p.id
                     AND c.stock - c.stock_reservado < pc.cantidad
                )
              ELSE (p.stock - p.stock_reservado <= 0 OR p.stock <= p.stock_minimo)
            END)::int AS stock_bajo,
        -- Pedidos de la tienda que esperan una acción del negocio: los ya
        -- cobrados que todavía no se prepararon ni se entregaron. Los
        -- PENDIENTE_PAGO quedan afuera a propósito — ahí la pelota la tiene el
        -- cliente, y los que nadie pague los cancela solo el barrido diario; un
        -- badge que sube por cada checkout abandonado deja de significar nada.
        -- La excepción son los COBROS SIN APLICAR (entró plata que no se pudo
        -- acreditar): ahí la pelota es nuestra y la plata está en la pasarela,
        -- así que suman al badge en cualquier estado. Un incidente sigue abierto
        -- hasta que un operador escribe la fila de resolución (ver
        -- src/lib/pedidos/incidentes-pago.ts).
        -- OJO: nada de backticks en estos comentarios — cierran el template.
        (SELECT count(*) FROM pedidos p
          WHERE p.estado IN ('PAGADO', 'EN_PREPARACION')
             OR EXISTS (
               SELECT 1 FROM audit_log a
                WHERE a.entidad = 'pedido' AND a.entidad_id = p.id
                  AND a.accion IN (
                    'PEDIDO_MONTO_DISCREPANTE',
                    'PEDIDO_PAGO_HUERFANO',
                    'PEDIDO_ACREDITACION_FALLIDA'
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM audit_log r
                     WHERE r.entidad = 'pedido' AND r.entidad_id = p.id
                       AND r.accion = 'PEDIDO_INCIDENTE_RESUELTO'
                       AND r.created_at > a.created_at
                  )
             ))::int AS pedidos_pendientes,
        (SELECT count(DISTINCT c.perfil_id) FROM cuentas c
          WHERE c.estado <> 'BAJA_DEFINITIVA'
            AND EXISTS (
              SELECT 1 FROM pagos p WHERE p.cuenta_id = c.id AND (
                p.estado = 'VENCIDO'
                OR (p.estado = 'PENDIENTE' AND (
                  p.anio < ${anioActual}
                  OR (p.anio = ${anioActual} AND p.mes < ${mesActual})
                ))
              )
            )
            AND c.perfil_id NOT IN (
              SELECT n.perfil_id FROM notificaciones_cliente n
              WHERE n.origen = 'COBRANZA'
                AND n.canal = 'WHATSAPP_WALINK'
                AND n.fecha_envio >= ${inicioMes}
            ))::int AS morosos_sin_contactar
    `,
    prisma.ticketFeedback.count({ where: { estado: { in: ["NUEVO", "EN_REVISION"] } } }),
  ]);

  const fila = filas[0];
  return {
    pendingSolicitudes: fila.pending_solicitudes,
    pendingMantenimiento: fila.pending_mantenimiento,
    cuentasEnMora: fila.cuentas_en_mora,
    otsPendientes: fila.ots_pendientes,
    altasUsuarioPendientes: fila.altas_pendientes,
    eventosSinProcesar: fila.eventos_sin_procesar,
    morososSinContactar: fila.morosos_sin_contactar,
    feedbackPendiente,
    cambiosTurnoPendientes: fila.cambios_turno_pendientes,
    serviciosSolicitados: fila.servicios_solicitados,
    stockBajo: fila.stock_bajo,
    pedidosPendientes: fila.pedidos_pendientes,
  };
}
