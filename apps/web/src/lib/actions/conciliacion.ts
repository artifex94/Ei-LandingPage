"use server";

import { revalidatePath } from "next/cache";
import {
  RUTAS_REVALIDAR_COBROS,
  RUTAS_REVALIDAR_TESORERIA,
  RUTAS_REVALIDAR_TIENDA,
} from "@/lib/pagos/rutas-revalidacion";
import { acreditarPedido } from "@/lib/pedidos/acreditar-pedido";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit, registrarAuditTx } from "@/lib/audit";
import { requireCapacidad } from "@/lib/auth/session";
import { UUID_RE } from "@/lib/constants/validation";
import { parsearExtractoCSV } from "@/lib/conciliacion-bancaria";
import { cerrarCandidatosSuspensionPorPago } from "@/lib/pagos/cerrar-candidatos";

/**
 * Persistencia de la conciliación bancaria (Fase 6 del plan maestro). El
 * parseo y el matching son puros (`@/lib/conciliacion-bancaria`); acá solo
 * vive el I/O: importar el extracto (idempotente por hash) y aplicar la
 * conciliación que confirma el tesorero.
 */

// Límite de pares por lote — mismo criterio que MAX_PAGOS_BULK en portal/pagos/actions.ts.
const MAX_PARES_BULK = 200;

export interface ImportarExtractoResult {
  ok?: boolean;
  importados?: number;
  duplicados?: number;
  erroresParseo?: string[];
  error?: string;
}

/** Importa un extracto CSV pegado o subido. Idempotente: createMany + skipDuplicates por hash. */
export async function importarExtracto(texto: string): Promise<ImportarExtractoResult> {
  const admin = await requireCapacidad("puede_facturar");

  if (!texto || !texto.trim()) return { error: "El extracto está vacío." };

  const { movimientos, errores } = parsearExtractoCSV(texto);

  if (movimientos.length === 0) {
    return {
      error: errores.length > 0
        ? `No se pudo importar ninguna fila. ${errores[0]}`
        : "El extracto no tiene créditos para importar.",
      erroresParseo: errores,
    };
  }

  const { count } = await prisma.movimientoBancario.createMany({
    data: movimientos.map((m) => ({
      hash: m.hash,
      fecha: m.fecha,
      importe: m.importe,
      descripcion: m.descripcion,
      importado_por: admin.nombre,
    })),
    skipDuplicates: true,
  });

  const duplicados = movimientos.length - count;

  await registrarAudit({
    admin_id: admin.id,
    admin_nombre: admin.nombre,
    accion: "EXTRACTO_BANCARIO_IMPORTADO",
    entidad: "movimiento_bancario",
    entidad_id: "batch",
    detalle: { importados: count, duplicados, erroresParseo: errores.length },
  });

  for (const ruta of RUTAS_REVALIDAR_TESORERIA) revalidatePath(ruta);
  return { ok: true, importados: count, duplicados, erroresParseo: errores };
}

export interface ParConciliacion {
  movimiento_id: string;
  /** Cobro elegido por el tesorero. `tipo` decide contra qué tabla se escribe. */
  cobro_id: string;
  /** "CUOTA" = fila de `Pago` (abono mensual). "PEDIDO" = venta de la tienda. */
  tipo: "CUOTA" | "PEDIDO";
}

export interface ConciliarMovimientosResult {
  ok?: boolean;
  conciliados?: number;
  omitidos?: { movimiento_id: string; motivo: string }[];
  error?: string;
}

/**
 * Aplica la conciliación confirmada por el tesorero: por cada par
 * movimiento/cobro, en una transacción propia, acredita el cobro y marca el
 * movimiento conciliado. Idempotente por par: si el cobro ya estaba acreditado o
 * el movimiento ya fue conciliado, se omite (no rompe el resto del lote).
 *
 * Un crédito bancario puede corresponder a una CUOTA del abono o a una VENTA de
 * la tienda: el cliente avisa las dos con el mismo código EI-. Acreditarlas es
 * distinto —una marca un `Pago`, la otra descuenta stock y puede generar una
 * orden de instalación— y por eso el pedido NO se acredita acá a mano: se delega
 * en `acreditarPedido`, la misma función que usan el webhook y el cobro en
 * mostrador. Un pedido no puede terminar acreditado por dos caminos distintos
 * con reglas distintas.
 */
export async function conciliarMovimientos(pares: ParConciliacion[]): Promise<ConciliarMovimientosResult> {
  const admin = await requireCapacidad("puede_facturar");

  if (!pares || pares.length === 0) return { error: "No hay movimientos seleccionados." };
  if (pares.length > MAX_PARES_BULK) {
    return { error: `No se pueden conciliar más de ${MAX_PARES_BULK} movimientos a la vez.` };
  }
  if (pares.some((p) => !UUID_RE.test(p.movimiento_id) || !UUID_RE.test(p.cobro_id))) {
    return { error: "IDs inválidos." };
  }
  if (pares.some((p) => p.tipo !== "CUOTA" && p.tipo !== "PEDIDO")) {
    return { error: "Tipo de cobro inválido." };
  }

  let conciliados = 0;
  let huboPedidos = false;
  const omitidos: { movimiento_id: string; motivo: string }[] = [];
  const cuentasAcreditadas = new Set<string>();

  for (const par of pares) {
    try {
      await prisma.$transaction(async (tx) => {
        const movimiento = await tx.movimientoBancario.findUnique({
          where: { id: par.movimiento_id },
        });

        if (!movimiento) {
          omitidos.push({ movimiento_id: par.movimiento_id, motivo: "Movimiento no encontrado." });
          return;
        }
        if (movimiento.conciliado_en) {
          omitidos.push({ movimiento_id: par.movimiento_id, motivo: "El movimiento ya estaba conciliado." });
          return;
        }

        // ── Venta de la tienda ────────────────────────────────────────────────
        if (par.tipo === "PEDIDO") {
          const pedido = await tx.pedido.findUnique({
            where: { id: par.cobro_id },
            select: { id: true, numero: true, estado: true, total: true },
          });
          if (!pedido) {
            omitidos.push({ movimiento_id: par.movimiento_id, motivo: "Pedido no encontrado." });
            return;
          }
          if (pedido.estado !== "PENDIENTE_PAGO") {
            omitidos.push({ movimiento_id: par.movimiento_id, motivo: "El pedido ya estaba acreditado." });
            return;
          }
          if (!movimiento.importe.equals(pedido.total)) {
            omitidos.push({
              movimiento_id: par.movimiento_id,
              motivo: `El importe no coincide (movimiento $${movimiento.importe.toFixed(2)} vs pedido $${pedido.total.toFixed(2)}).`,
            });
            return;
          }

          const resultado = await acreditarPedido(tx, pedido.id, {
            metodo: "TRANSFERENCIA_BANCARIA",
            // La plata entró el día del extracto, no hoy: es lo que hace que la
            // liquidez del mes cuente el ingreso en el mes correcto.
            fechaPago: movimiento.fecha,
            actor: { id: admin.id, nombre: admin.nombre },
          });

          if (!resultado.acreditado) {
            omitidos.push({
              movimiento_id: par.movimiento_id,
              motivo: "El pedido ya estaba acreditado.",
            });
            return;
          }

          await tx.movimientoBancario.update({
            where: { id: movimiento.id },
            data: { pedido_id: pedido.id, conciliado_en: new Date() },
          });

          await registrarAuditTx(tx, {
            admin_id: admin.id,
            admin_nombre: admin.nombre,
            accion: "TRANSFERENCIA_CONCILIADA_PEDIDO",
            entidad: "pedido",
            entidad_id: pedido.id,
            state_transition: { prior_state: "PENDIENTE_PAGO", new_state: "PAGADO" },
            detalle: {
              numero: pedido.numero,
              movimiento_id: movimiento.id,
              importe: Number(movimiento.importe),
              fecha_movimiento: movimiento.fecha,
              ot_id: resultado.otId ?? null,
            },
          });

          conciliados++;
          huboPedidos = true;
          return;
        }

        // ── Cuota del abono ───────────────────────────────────────────────────
        const pago = await tx.pago.findUnique({ where: { id: par.cobro_id } });

        if (!pago) {
          omitidos.push({ movimiento_id: par.movimiento_id, motivo: "Pago no encontrado." });
          return;
        }
        if (pago.estado === "PAGADO") {
          omitidos.push({ movimiento_id: par.movimiento_id, motivo: "El pago ya estaba acreditado." });
          return;
        }
        if (!movimiento.importe.equals(pago.importe)) {
          omitidos.push({
            movimiento_id: par.movimiento_id,
            motivo: `El importe no coincide (movimiento $${movimiento.importe.toFixed(2)} vs pago $${pago.importe.toFixed(2)}).`,
          });
          return;
        }

        const estadoPrevio = pago.estado;

        await tx.pago.update({
          where: { id: pago.id },
          data: {
            estado: "PAGADO",
            metodo: "TRANSFERENCIA_BANCARIA",
            acreditado_en: movimiento.fecha,
            registrado_por: admin.nombre,
            procesando_desde: null,
          },
        });

        await tx.movimientoBancario.update({
          where: { id: movimiento.id },
          data: { pago_id: pago.id, conciliado_en: new Date() },
        });

        await registrarAuditTx(tx, {
          admin_id: admin.id,
          admin_nombre: admin.nombre,
          accion: "TRANSFERENCIA_CONCILIADA",
          entidad: "pago",
          entidad_id: pago.id,
          state_transition: { prior_state: estadoPrevio, new_state: "PAGADO" },
          detalle: {
            movimiento_id: movimiento.id,
            importe: Number(movimiento.importe),
            fecha_movimiento: movimiento.fecha,
          },
        });

        conciliados++;
        cuentasAcreditadas.add(pago.cuenta_id);
      });
    } catch (err) {
      console.error("[conciliacion] error al conciliar un par:", err);
      omitidos.push({ movimiento_id: par.movimiento_id, motivo: "Error al conciliar." });
    }
  }

  // H4: cerrar candidatos de suspensión abiertos de las cuentas que quedaron
  // al día con este lote. Best-effort: la tabla puede no existir (drift conocido).
  // Sólo aplica a cuotas: una venta de la tienda no salda deuda del abono.
  if (cuentasAcreditadas.size > 0) {
    try {
      await cerrarCandidatosSuspensionPorPago(prisma, [...cuentasAcreditadas], {
        admin_id: admin.id,
        admin_nombre: admin.nombre,
      });
    } catch (err) {
      console.warn("[conciliacion] no se pudieron cerrar candidatos de suspensión:", err);
    }
  }

  for (const ruta of RUTAS_REVALIDAR_COBROS) revalidatePath(ruta);
  if (huboPedidos) {
    for (const ruta of RUTAS_REVALIDAR_TIENDA) revalidatePath(ruta);
  }
  return { ok: true, conciliados, omitidos };
}
