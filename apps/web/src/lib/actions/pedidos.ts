"use server";

import { revalidatePath } from "next/cache";
import { MercadoPagoConfig, Preference } from "mercadopago";
import { prisma } from "@/lib/prisma/client";
import { registrarAudit, registrarAuditTx } from "@/lib/audit";
import { getSesionReal, requireCapacidad, requireSesion } from "@/lib/auth/session";
import { UUID_RE } from "@/lib/constants/validation";
import { pesos } from "@/lib/constants/servicios";
import { getParam } from "@/lib/parametros";
import { refPedido } from "@/lib/pagos/referencia-externa";
import { RUTAS_REVALIDAR_TIENDA } from "@/lib/pagos/rutas-revalidacion";
import { estadoFinancieroTitular, MENSAJE_CHECKOUT_BLOQUEADO } from "@/lib/billing-titular";
import { totalPedido } from "@/lib/stock";
import { expandirRenglonesDePedido, kitsQueContienen } from "@/lib/tienda/kits";
import { esConflictoStock, MENSAJE_CONFLICTO_STOCK, moverStockEnTx } from "@/lib/stock-tx";
import {
  esEstadoPedido,
  puedeCancelar,
  tieneReservaViva,
  tieneSalidaFisica,
  validarAvanceManual,
} from "@/lib/pedidos/estado";
import {
  calcularVencimientoReserva,
  MAX_PEDIDOS_ABIERTOS,
  MINUTOS_RESERVA_STOCK,
  normalizarItemsPedido,
  reservaVencida,
  validarPedidosAbiertos,
} from "@/lib/pedidos/reserva";
import { acreditarPedido, ErrorAcreditacionPedido } from "@/lib/pedidos/acreditar-pedido";
import { ACCION_INCIDENTE_RESUELTO } from "@/lib/pedidos/incidentes-pago";
import { liberarReservasVencidas as liberarReservasVencidasLib } from "@/lib/pedidos/liberar-reservas";
import { DIAS_VENCE_AVISO_TRANSFERENCIA } from "@/lib/constants/billing";
import { Prisma } from "@/generated/prisma/client";
import type { MetodoPago } from "@/generated/prisma/client";

/**
 * Circuito comercial de la TIENDA: pedido → checkout → acreditación → OT.
 *
 * Dos garantías que este archivo tiene que sostener sí o sí:
 *
 *  1. NO SE PUEDE VENDER STOCK QUE NO EXISTE. La reserva se toma con un UPDATE
 *     condicional (`WHERE stock - stock_reservado >= cantidad`) que la base
 *     resuelve fila por fila: dos clientes que compran la última cámara al mismo
 *     tiempo pelean por la misma fila y uno de los dos ve "sin stock". No hay
 *     ventana entre "leí que había" y "lo aparté", porque nunca se lee para
 *     decidir: se intenta apartar y la base dice si se pudo.
 *  2. NO SE PUEDE ACREDITAR DOS VECES. Toda acreditación pasa por
 *     `acreditarPedido`, que empieza con un claim `updateMany where estado =
 *     PENDIENTE_PAGO`. El webhook de la pasarela y el registro manual del
 *     operador compiten por esa fila y sólo uno la gana.
 *
 * Nota sobre la plata: los pagos de pedido NO crean filas en `Pago`. Viven en el
 * propio `Pedido` para no contaminar la mora, el aging ni el DPD del cliente
 * (ver src/lib/pedidos/acreditar-pedido.ts).
 */

// ── Helpers ─────────────────────────────────────────────────────────────────

function revalidarTienda(pedidoId?: string) {
  for (const ruta of RUTAS_REVALIDAR_TIENDA) revalidatePath(ruta);
  if (pedidoId) {
    revalidatePath(`/portal/tienda/pedidos/${pedidoId}`);
    revalidatePath(`/admin/pedidos/${pedidoId}`);
  }
}

const MENSAJE_SOLO_LECTURA = "Vista de administrador: el portal está en solo lectura.";

/**
 * Sesión del CLIENTE que compra. Bloquea la impersonación: un admin mirando el
 * portal "como" el cliente no puede generarle pedidos ni pagos a su nombre
 * (mismo criterio que /portal/pagos y /portal/solicitud).
 */
async function sesionCliente(): Promise<{ userId: string; nombre: string } | { error: string }> {
  const sesion = await requireSesion();
  if (sesion.impersonacion) return { error: MENSAJE_SOLO_LECTURA };
  return { userId: sesion.userId, nombre: sesion.perfil.nombre };
}

/**
 * Actor con permiso de operador (ADMIN o empleado con `puede_facturar`), o null.
 *
 * A diferencia de `requireCapacidad`, no redirige: `cancelarPedido` es una sola
 * acción con dos caminos (cliente / operador) y necesita PREGUNTAR si quien
 * llama es operador antes de decidir por cuál va.
 */
async function actorOperador(): Promise<{ id: string; nombre: string } | null> {
  const sesion = await getSesionReal();
  if (!sesion) return null;
  const actor = { id: sesion.perfil.id, nombre: sesion.perfil.nombre };
  if (sesion.perfil.rol === "ADMIN") return actor;

  const empleado = await prisma.empleado.findFirst({
    where: { perfil_id: sesion.userId },
    select: { puede_facturar: true },
  });
  return empleado?.puede_facturar ? actor : null;
}

/** Código de referencia de transferencia — MISMO formato que las cuotas (EI- + 12 hex). */
function codigoTransferencia(id: string): string {
  return `EI-${id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
}

/**
 * Se lanza para abortar la transacción cuando una operación sobre el stock del
 * pedido no puede completarse (no hay disponible al reservar, no se puede
 * devolver al cancelar). Rollback total: o el pedido y el depósito quedan
 * coherentes, o no cambia nada.
 */
class ErrorOperacionPedido extends Error {}

// ── Crear pedido (cliente) ──────────────────────────────────────────────────

export async function crearPedido(input: {
  items: { productoId: string; cantidad: number }[];
  cuentaId?: string | null;
  direccionEntrega?: string | null;
  notasCliente?: string | null;
}): Promise<
  | { ok: true; pedidoId: string; numero: number; total: number; requiereInstalacion: boolean }
  | { error: string }
> {
  const sesion = await sesionCliente();
  if ("error" in sesion) return sesion;

  const normalizados = normalizarItemsPedido(input.items ?? []);
  if (!normalizados.ok) return { error: normalizados.error };
  if (normalizados.items.some((i) => !UUID_RE.test(i.productoId))) {
    return { error: "Hay un producto inválido en el carrito." };
  }

  // El bloqueo es SOLO por suspensión: con deuda leve el cliente compra igual
  // (decisión del dueño). Se chequea antes de tocar el depósito para no reservar
  // mercadería de un pedido que va a ser rechazado.
  const estadoFinanciero = await estadoFinancieroTitular(sesion.userId);
  if (estadoFinanciero.tipo === "SUSPENDED") {
    return { error: MENSAJE_CHECKOUT_BLOQUEADO };
  }

  const cuentaId = input.cuentaId?.trim() || null;
  if (cuentaId) {
    if (!UUID_RE.test(cuentaId)) return { error: "Instalación inválida." };
    const cuenta = await prisma.cuenta.findFirst({
      where: { id: cuentaId, perfil_id: sesion.userId, estado: { not: "BAJA_DEFINITIVA" } },
      select: { id: true },
    });
    if (!cuenta) return { error: "Esa instalación no es tuya o ya no está activa." };
  }

  const direccionEntrega = input.direccionEntrega?.trim().slice(0, 300) || null;
  const notasCliente = input.notasCliente?.trim().slice(0, 1000) || null;

  const minutosReserva = await getParam("MINUTOS_RESERVA_STOCK", MINUTOS_RESERVA_STOCK);
  const ahora = new Date();

  // ── Barrido oportunista ANTES de reservar ──────────────────────────────────
  // La reserva dura una hora, pero el único proceso que la libera es el barrido
  // DIARIO: entre medio, un checkout abandonado deja unidades congeladas que no
  // se le ofrecen a nadie (ni siquiera al propio cliente, que choca con su
  // reserva zombi al rearmar el pedido). Liberar acá lo vencido de ESTE titular
  // y de LOS PRODUCTOS del carrito cuesta un SELECT indexado y hace que el TTL
  // signifique lo que dice.
  //
  // La reserva zombi que congela un sensor puede venir de un pedido viejo que
  // pidió el sensor SUELTO o de uno que pidió un KIT que lo lleva, y el criterio
  // del barrido mira los renglones del pedido ajeno (donde figura lo que el
  // cliente eligió), no el contador de reservado. O sea que hay que barrer en
  // las DOS direcciones:
  //
  //   hacia abajo  kit del carrito  → sus componentes (el pedido viejo pidió la
  //                                   parte suelta y nosotros venimos por el combo)
  //   hacia arriba producto del carrito → los kits que lo llevan (el pedido viejo
  //                                   pidió el combo y nosotros venimos por la parte)
  //
  // Sin la segunda, las unidades quedaban congeladas hasta la corrida del cron
  // DIARIO: hasta 24 h de venta perdida sobre mercadería que está en el estante.
  const idsDelCarrito = normalizados.items.map((i) => i.productoId);
  const [expandidoParaBarrido, kitsQueLosLlevan] = await Promise.all([
    expandirRenglonesDePedido(
      prisma,
      normalizados.items.map((i) => ({ producto_id: i.productoId, cantidad: i.cantidad })),
    ),
    kitsQueContienen(prisma, idsDelCarrito),
  ]);
  await liberarReservasVencidasLib(prisma, ahora, {
    perfilId: sesion.userId,
    productoIds: [
      ...new Set([
        ...idsDelCarrito,
        ...expandidoParaBarrido.map((i) => i.producto_id),
        ...kitsQueLosLlevan,
      ]),
    ],
  });

  // Tope de pedidos abiertos: se cuenta DESPUÉS del barrido para no penalizar a
  // quien sólo arrastra reservas ya vencidas.
  const abiertos = await prisma.pedido.count({
    where: { perfil_id: sesion.userId, estado: "PENDIENTE_PAGO" },
  });
  const maxAbiertos = await getParam("MAX_PEDIDOS_ABIERTOS", MAX_PEDIDOS_ABIERTOS);
  const tope = validarPedidosAbiertos(abiertos, maxAbiertos);
  if (!tope.ok) return { error: tope.error };

  try {
    const pedido = await prisma.$transaction(async (tx) => {
      const productos = await tx.producto.findMany({
        where: { id: { in: normalizados.items.map((i) => i.productoId) }, activo: true },
        select: {
          id: true,
          nombre: true,
          precio_venta: true,
          requiere_instalacion: true,
          // Sólo para poder nombrar el kit si falla la reserva de una parte.
          componentes: { select: { componente_id: true } },
        },
      });
      const porId = new Map(productos.map((p) => [p.id, p]));

      const faltante = normalizados.items.find((i) => !porId.has(i.productoId));
      if (faltante) {
        throw new ErrorOperacionPedido(
          "Uno de los productos del carrito ya no está a la venta. Actualizá la tienda y volvé a armar el pedido.",
        );
      }

      // Componente → kit que lo trajo al pedido. El cliente eligió el kit, no
      // la parte: si nos quedamos sin sensores, lo que se agotó "para él" es el
      // combo. Un componente que además está suelto en el carrito ya tiene su
      // propio nombre en `porId`, que gana.
      const nombreDelKitQueLoLleva = new Map<string, string>();
      for (const producto of productos) {
        for (const parte of producto.componentes) {
          if (!nombreDelKitQueLoLleva.has(parte.componente_id)) {
            nombreDelKitQueLoLleva.set(parte.componente_id, producto.nombre);
          }
        }
      }

      const requiereInstalacion = normalizados.items.some(
        (i) => porId.get(i.productoId)!.requiere_instalacion,
      );
      if (requiereInstalacion && !cuentaId && !direccionEntrega) {
        throw new ErrorOperacionPedido(
          "Alguno de los productos necesita instalación: elegí una de tus instalaciones o escribí el domicilio donde te lo instalamos.",
        );
      }

      // ── Congelar la receta ANTES de leerla ──────────────────────────────────
      // La receta de un kit se puede editar desde /admin/productos, y esa
      // edición se niega a correr si hay pedidos con stock en juego. Pero ese
      // chequeo es un `count` sobre `pedidos`, y este pedido todavía no existe:
      // sin el lock, el admin puede subir la receta de 2 a 3 sensores JUSTO
      // entre esta lectura y el INSERT de más abajo, y el pedido quedaría
      // habiendo apartado 2 con una receta que dice 3. Al vencer, el barrido
      // liberaría 3 — una unidad robada a otro pedido, y ese otro pedido después
      // no se puede acreditar.
      //
      // El lock va sobre las filas de los productos del carrito Y de sus
      // componentes, en un solo statement y ordenado por id (mismo criterio
      // anti-deadlock que la reserva). `guardarComponenteKit` toma el mismo lock
      // sobre la fila del kit, así que uno de los dos espera al otro.
      // `Prisma.join` y no un array como parámetro: con el driver adapter, un
      // `= ANY($1)` depende de cómo el driver serialice el array de JS, y esta
      // consulta está en el camino crítico de toda compra. `normalizarItemsPedido`
      // ya garantizó que la lista no viene vacía.
      const idsSql = Prisma.join(normalizados.items.map((i) => i.productoId));
      await tx.$queryRaw`
        SELECT p.id
          FROM productos p
         WHERE p.id IN (${idsSql})
            OR p.id IN (
                 SELECT pc.componente_id
                   FROM producto_componentes pc
                  WHERE pc.kit_id IN (${idsSql})
               )
         ORDER BY p.id
           FOR UPDATE
      `;

      // ── Reserva, renglón por renglón, EN ORDEN ──────────────────────────────
      // Antes de reservar, los KITS se explotan en sus componentes: un kit
      // virtual no tiene existencias propias, así que lo que se aparta son las
      // partes. `expandirRenglonesDePedido` además SUMA las cantidades por
      // producto (un pedido con el kit "Casa segura" y un sensor suelto reserva
      // los tres sensores) y ordena con el criterio anti-deadlock: dos pedidos
      // concurrentes que tocan los mismos productos toman los locks de fila en
      // el MISMO orden, así el segundo espera en vez de abrazarse con el
      // primero (ver src/lib/stock.ts y src/lib/tienda/kits.ts).
      const enOrden = await expandirRenglonesDePedido(
        tx,
        normalizados.items.map((i) => ({ producto_id: i.productoId, cantidad: i.cantidad })),
      );

      for (const item of enOrden) {
        // Claim ATÓMICO: la condición `stock - stock_reservado >= cantidad` la
        // evalúa Postgres con la fila bloqueada. Si matchea 0 filas es que no
        // había disponible — y como esto corre dentro de la transacción, abortar
        // deshace también las reservas de los renglones anteriores.
        const filas = await tx.$executeRaw`
          UPDATE productos
             SET stock_reservado = stock_reservado + ${item.cantidad},
                 updated_at = now()
           WHERE id = ${item.producto_id}
             AND stock - stock_reservado >= ${item.cantidad}
        `;

        if (filas === 0) {
          // El renglón que falló puede ser un COMPONENTE que el cliente nunca
          // vio en el carrito, así que el mensaje nombra lo que él pidió: el
          // kit que lo contiene, o el producto suelto si no es parte de ninguno.
          const nombre =
            porId.get(item.producto_id)?.nombre ??
            nombreDelKitQueLoLleva.get(item.producto_id) ??
            "un producto";
          throw new ErrorOperacionPedido(
            `Nos quedamos sin stock de ${nombre} mientras armabas el pedido. Sacalo del carrito o bajá la cantidad y volvé a intentar.`,
          );
        }
      }

      // Snapshot de descripción y precio: un cambio de precio posterior no puede
      // reescribir lo que el cliente aceptó pagar.
      const renglones = normalizados.items.map((i) => {
        const producto = porId.get(i.productoId)!;
        const precioUnit = Number(producto.precio_venta);
        return {
          producto_id: i.productoId,
          descripcion: producto.nombre,
          cantidad: i.cantidad,
          precio_unit: precioUnit,
          subtotal: Math.round(precioUnit * i.cantidad * 100) / 100,
        };
      });

      const total = totalPedido(
        renglones.map((r) => ({ cantidad: r.cantidad, precio_unit: r.precio_unit })),
      );

      const creado = await tx.pedido.create({
        data: {
          perfil_id: sesion.userId,
          cuenta_id: cuentaId,
          estado: "PENDIENTE_PAGO",
          total,
          direccion_entrega: direccionEntrega,
          notas_cliente: notasCliente,
          reserva_expira: calcularVencimientoReserva(ahora, minutosReserva),
          items: { create: renglones },
        },
        select: { id: true, numero: true, reserva_expira: true },
      });

      await registrarAuditTx(tx, {
        admin_id: sesion.userId,
        admin_nombre: sesion.nombre,
        accion: "PEDIDO_CREADO",
        entidad: "pedido",
        entidad_id: creado.id,
        state_transition: { prior_state: null, new_state: "PENDIENTE_PAGO" },
        detalle: {
          numero: creado.numero,
          total,
          cuenta_id: cuentaId,
          requiere_instalacion: requiereInstalacion,
          reserva_expira: creado.reserva_expira?.toISOString() ?? null,
          items: renglones.map((r) => ({
            producto_id: r.producto_id,
            descripcion: r.descripcion,
            cantidad: r.cantidad,
            precio_unit: r.precio_unit,
          })),
        },
      });

      return { id: creado.id, numero: creado.numero, total, requiereInstalacion };
    });

    revalidarTienda(pedido.id);
    return {
      ok: true,
      pedidoId: pedido.id,
      numero: pedido.numero,
      total: pedido.total,
      requiereInstalacion: pedido.requiereInstalacion,
    };
  } catch (error) {
    if (error instanceof ErrorOperacionPedido) return { error: error.message };
    console.error("[tienda] error al crear el pedido:", error);
    return { error: "No se pudo crear el pedido. Intentá de nuevo en un momento." };
  }
}

// ── Pago del pedido ─────────────────────────────────────────────────────────

/**
 * Pedido del cliente listo para pagar: existe, es suyo, sigue esperando pago y
 * la reserva no venció. Los cuatro chequeos juntos porque los tres métodos de
 * pago necesitan exactamente lo mismo.
 *
 * NO es sólo una consulta: cuando encuentra la reserva vencida la LIBERA. Es el
 * único momento en que alguien mira ese pedido, y sin eso las unidades quedaban
 * retenidas por un pedido muerto hasta la corrida del cron.
 */
async function pedidoPagable(pedidoId: string, userId: string) {
  const pedido = await prisma.pedido.findUnique({
    where: { id: pedidoId },
    select: {
      id: true,
      numero: true,
      perfil_id: true,
      estado: true,
      total: true,
      reserva_expira: true,
      ref_externa: true,
      metodo: true,
      items: { select: { descripcion: true, cantidad: true, precio_unit: true, producto_id: true } },
    },
  });

  if (!pedido || pedido.perfil_id !== userId) {
    return { ok: false as const, error: "Pedido no encontrado." };
  }
  if (pedido.estado !== "PENDIENTE_PAGO") {
    return {
      ok: false as const,
      error: "Este pedido ya no está esperando pago. Actualizá la página.",
    };
  }
  if (reservaVencida(pedido.reserva_expira, new Date())) {
    // El mensaje decía que la mercadería había vuelto a la tienda y era MENTIRA:
    // hasta que corriera el barrido diario, la reserva zombi de este mismo
    // pedido seguía reteniendo las unidades, así que "armá el pedido de nuevo"
    // era imposible de cumplir. Se libera acá para que el texto sea verdad.
    await liberarReservasVencidasLib(prisma, new Date(), { pedidoId: pedido.id });
    return {
      ok: false as const,
      error:
        "La reserva de este pedido venció y la mercadería volvió a la tienda. Armá el pedido de nuevo.",
    };
  }
  return { ok: true as const, pedido };
}

export async function iniciarPagoPedidoMP(
  pedidoId: string,
): Promise<{ checkoutUrl: string } | { error: string }> {
  if (!UUID_RE.test(pedidoId)) return { error: "Pedido inválido." };
  const sesion = await sesionCliente();
  if ("error" in sesion) return sesion;

  const resultado = await pedidoPagable(pedidoId, sesion.userId);
  if (!resultado.ok) return { error: resultado.error };
  const { pedido } = resultado;

  const client = new MercadoPagoConfig({ accessToken: process.env.MP_ACCESS_TOKEN! });
  const preference = new Preference(client);
  const base = process.env.NEXT_PUBLIC_APP_URL;
  const volver = `${base}/portal/tienda/pedidos/${pedido.id}`;

  let result;
  try {
    result = await preference.create({
      body: {
        items: pedido.items.map((i) => ({
          id: i.producto_id,
          title: i.descripcion,
          quantity: i.cantidad,
          unit_price: Number(i.precio_unit),
          currency_id: "ARS",
        })),
        notification_url: `${base}/api/webhooks/mercadopago`,
        // "PED:uuid" — es lo que el webhook usa para saber que acredita un
        // pedido y no cuotas del abono (ver referencia-externa.ts).
        external_reference: refPedido(pedido.id),
        back_urls: {
          success: `${volver}?status=ok`,
          failure: `${volver}?status=error`,
          pending: `${volver}?status=pending`,
        },
      },
    });
  } catch (err) {
    console.error("[MP] Error al crear preferencia de pedido:", err);
    return { error: "No se pudo conectar con Mercado Pago. Intentá de nuevo." };
  }

  if (!result.init_point) return { error: "No se pudo crear la preferencia de pago." };

  // Guard de estado: si el pedido se acreditó o se canceló entre la lectura y
  // este update, no se pisa el método real con el que se cobró.
  await prisma.pedido.updateMany({
    where: { id: pedido.id, estado: "PENDIENTE_PAGO" },
    data: { metodo: "MERCADOPAGO" },
  });

  return { checkoutUrl: result.init_point };
}

export async function iniciarPagoPedidoTalo(
  pedidoId: string,
): Promise<{ paymentUrl: string } | { error: string }> {
  if (!UUID_RE.test(pedidoId)) return { error: "Pedido inválido." };
  const sesion = await sesionCliente();
  if ("error" in sesion) return sesion;

  const resultado = await pedidoPagable(pedidoId, sesion.userId);
  if (!resultado.ok) return { error: resultado.error };
  const { pedido } = resultado;

  // Intención ya generada: se reutiliza en vez de crear una nueva (mismo
  // criterio que las cuotas — dos intenciones abiertas son dos cobros posibles).
  if (pedido.metodo === "TALO_CVU" && pedido.ref_externa && !pedido.ref_externa.startsWith("EI-")) {
    return { paymentUrl: `https://talo.com.ar/payments/${pedido.ref_externa}` };
  }

  let res: Response;
  try {
    res = await fetch("https://api.talo.com.ar/payments/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.TALO_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        user_id: process.env.TALO_USER_ID,
        price: { amount: Number(pedido.total), currency: "ARS" },
        description: `Compra #${pedido.numero} — Escobar Instalaciones`,
        external_id: refPedido(pedido.id),
        payment_methods: ["transfer"],
      }),
    });
  } catch (err) {
    console.error("[Talo] Error de red al pagar un pedido:", err);
    return { error: "No se pudo conectar con el servicio de pago. Intentá de nuevo." };
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error("[Talo] HTTP", res.status, body);
    return { error: `Error al generar el enlace de pago (${res.status}).` };
  }

  const json = await res.json();
  const taloData = json.data ?? json;
  const paymentUrl: string = taloData.payment_url;
  const taloId: string = String(taloData.id);

  if (!paymentUrl) {
    console.error("[Talo] Sin payment_url:", json);
    return { error: "Talo no devolvió un enlace de pago." };
  }

  const { count } = await prisma.pedido.updateMany({
    where: { id: pedido.id, estado: "PENDIENTE_PAGO" },
    data: { metodo: "TALO_CVU", ref_externa: taloId },
  });
  if (count === 0) {
    return { error: "Este pedido ya no está esperando pago. Actualizá la página." };
  }

  return { paymentUrl };
}

/**
 * "Ya transferí". No marca pagado (eso lo hace la conciliación o el operador),
 * pero sí ESTIRA la reserva: una transferencia bancaria puede tardar horas o
 * caer un fin de semana, y con el TTL de una hora el barrido cancelaría una
 * compra por la que el cliente ya mandó la plata. Se extiende la misma ventana
 * que usa tesorería para verificar transferencias.
 *
 * Se toma UNA vez por pedido: repetirlo devuelve el mismo código sin volver a
 * correr el vencimiento (ver más abajo).
 */
export async function avisarTransferenciaPedido(
  pedidoId: string,
): Promise<{ ok: true; refCode: string; total: number } | { error: string }> {
  if (!UUID_RE.test(pedidoId)) return { error: "Pedido inválido." };
  const sesion = await sesionCliente();
  if ("error" in sesion) return sesion;

  const resultado = await pedidoPagable(pedidoId, sesion.userId);
  if (!resultado.ok) return { error: resultado.error };
  const { pedido } = resultado;

  const refCode = codigoTransferencia(pedido.id);

  // El aviso se toma UNA sola vez. Cada llamada estira la reserva varios días y
  // el `updateMany` sólo exigía PENDIENTE_PAGO: reclickeando el botón antes de
  // cada vencimiento se podía retener mercadería para siempre sin haber
  // transferido un peso. Repetido, devuelve el mismo código sin volver a estirar.
  if (pedido.metodo === "TRANSFERENCIA_BANCARIA" && pedido.ref_externa === refCode) {
    return { ok: true, refCode, total: Number(pedido.total) };
  }

  const diasEspera = await getParam(
    "DIAS_VENCE_AVISO_TRANSFERENCIA",
    DIAS_VENCE_AVISO_TRANSFERENCIA,
  );

  const { count } = await prisma.pedido.updateMany({
    where: { id: pedido.id, estado: "PENDIENTE_PAGO" },
    data: {
      metodo: "TRANSFERENCIA_BANCARIA",
      ref_externa: refCode,
      reserva_expira: calcularVencimientoReserva(new Date(), diasEspera * 24 * 60),
    },
  });
  if (count === 0) {
    return { error: "Este pedido ya no está esperando pago. Actualizá la página." };
  }

  await registrarAudit({
    admin_id: sesion.userId,
    admin_nombre: sesion.nombre,
    accion: "PEDIDO_TRANSFERENCIA_AVISADA",
    entidad: "pedido",
    entidad_id: pedido.id,
    state_transition: { prior_state: "PENDIENTE_PAGO", new_state: "PENDIENTE_PAGO" },
    detalle: { numero: pedido.numero, refCode, total: Number(pedido.total), diasEspera },
  });

  revalidarTienda(pedido.id);
  return { ok: true, refCode, total: Number(pedido.total) };
}

// ── Cancelar ────────────────────────────────────────────────────────────────

/**
 * Cancela un pedido. Dos caminos en una sola acción:
 *
 *   - CLIENTE: sólo los suyos y sólo mientras esperan pago.
 *   - OPERADOR (ADMIN o `puede_facturar`): cualquiera que no esté COMPLETADO.
 *
 * Qué pasa con la mercadería depende del estado, y son dos operaciones
 * distintas: si el pedido todavía reservaba, se baja `stock_reservado` (nunca
 * fue un movimiento del depósito, así que no escribe kardex); si ya estaba
 * pagado, la mercadería SALIÓ físicamente y volver a entrarla es una DEVOLUCION
 * con su fila de kardex. Confundirlas dejaría el contador de reservado en
 * negativo o el depósito contando unidades que no están en el estante.
 *
 * Idempotente: el claim `updateMany` sobre el estado hace que una segunda
 * cancelación no devuelva stock dos veces.
 */
export async function cancelarPedido(
  pedidoId: string,
  motivo: string,
): Promise<{ ok: true; mensaje: string } | { error: string }> {
  if (!UUID_RE.test(pedidoId)) return { error: "Pedido inválido." };

  const motivoLimpio = (motivo ?? "").trim();
  if (motivoLimpio.length < 3) {
    return { error: "Contanos por qué cancelás el pedido." };
  }
  if (motivoLimpio.length > 500) {
    return { error: "El motivo no puede superar los 500 caracteres." };
  }

  const operador = await actorOperador();
  const sesion = operador ? null : await requireSesion();
  if (!operador && sesion?.impersonacion) return { error: MENSAJE_SOLO_LECTURA };

  const actor = operador ?? { id: sesion!.userId, nombre: sesion!.perfil.nombre };
  const quien = operador ? ("OPERADOR" as const) : ("CLIENTE" as const);

  const pedido = await prisma.pedido.findUnique({
    where: { id: pedidoId },
    select: {
      id: true,
      numero: true,
      perfil_id: true,
      estado: true,
      total: true,
      pagado_en: true,
      metodo: true,
      items: { select: { producto_id: true, cantidad: true } },
    },
  });
  if (!pedido) return { error: "Pedido no encontrado." };
  if (quien === "CLIENTE" && pedido.perfil_id !== actor.id) {
    return { error: "Pedido no encontrado." };
  }
  if (!esEstadoPedido(pedido.estado)) return { error: "El pedido está en un estado desconocido." };

  const permiso = puedeCancelar(pedido.estado, quien);
  if (!permiso.ok) return { error: permiso.error };

  const estadoPrevio = pedido.estado;
  // Cancelar un pedido YA COBRADO saca su importe de los ingresos del mes
  // (`calcularIngresosPorOrigen` excluye los CANCELADO), pero la plata sigue en
  // la cuenta hasta que alguien la devuelva por fuera del sistema: no hay
  // reintegro automático. Queda marcado en la auditoría y avisado al operador,
  // que es lo que permite cuadrar tesorería contra el extracto después.
  const requiereDevolucionDinero = pedido.pagado_en !== null;

  try {
    const cancelado = await prisma.$transaction(async (tx) => {
      const claim = await tx.pedido.updateMany({
        where: { id: pedido.id, estado: estadoPrevio },
        data: {
          estado: "CANCELADO",
          reserva_expira: null,
          motivo_cancelacion: motivoLimpio,
        },
      });
      // Alguien lo movió en el medio (acreditación, otra cancelación): el estado
      // que leímos ya no es el real y las devoluciones que haríamos serían sobre
      // una situación distinta.
      if (claim.count === 0) return false;

      // Los kits se explotan igual que al reservar: lo que se apartó (o lo que
      // salió del depósito) fueron los COMPONENTES, así que es lo que hay que
      // devolver. Liberar por el kit dejaría el contador de reservado inflado
      // para siempre.
      const enOrden = await expandirRenglonesDePedido(tx, pedido.items);

      if (tieneReservaViva(estadoPrevio)) {
        for (const item of enOrden) {
          await tx.$executeRaw`
            UPDATE productos
               SET stock_reservado = stock_reservado - ${item.cantidad},
                   updated_at = now()
             WHERE id = ${item.producto_id}
               AND stock_reservado >= ${item.cantidad}
          `;
        }
      } else if (tieneSalidaFisica(estadoPrevio)) {
        for (const item of enOrden) {
          const movimiento = await moverStockEnTx(tx, {
            actor,
            productoId: item.producto_id,
            modo: "RETORNO",
            cantidad: item.cantidad,
            tipo: "DEVOLUCION",
            motivo: `Cancelación del pedido #${pedido.numero}: ${motivoLimpio}`,
            pedidoId: pedido.id,
            accionAudit: "STOCK_DEVOLUCION",
          });
          if (!movimiento.ok) {
            throw new ErrorOperacionPedido(
              `No se pudo devolver el stock al depósito: ${movimiento.error}`,
            );
          }
        }
      }

      await registrarAuditTx(tx, {
        admin_id: actor.id,
        admin_nombre: actor.nombre,
        accion: "PEDIDO_CANCELADO",
        entidad: "pedido",
        entidad_id: pedido.id,
        state_transition: { prior_state: estadoPrevio, new_state: "CANCELADO" },
        justification: motivoLimpio,
        detalle: {
          numero: pedido.numero,
          quien,
          devolvio_stock: tieneSalidaFisica(estadoPrevio),
          libero_reserva: tieneReservaViva(estadoPrevio),
          // Marca contable: este importe deja de contarse como ingreso del mes
          // y NO se devolvió solo. Es lo que hay que buscar cuando la caja no
          // cuadra contra el extracto.
          requiere_devolucion_dinero: requiereDevolucionDinero,
          total: Number(pedido.total),
          pagado_en: pedido.pagado_en?.toISOString() ?? null,
          metodo_cobro: pedido.metodo,
        },
      });

      return true;
    });

    if (!cancelado) {
      return { error: "El pedido cambió de estado mientras cancelabas. Actualizá la página." };
    }

    revalidarTienda(pedido.id);

    const mercaderia = tieneSalidaFisica(estadoPrevio)
      ? `Se canceló el pedido #${pedido.numero} y la mercadería volvió al depósito.`
      : `Se canceló el pedido #${pedido.numero} y las unidades reservadas volvieron a la tienda.`;

    return {
      ok: true,
      mensaje: requiereDevolucionDinero
        ? `${mercaderia} Ojo: este pedido estaba cobrado (${pesos(Number(pedido.total))}). Sale de los ingresos del mes, pero la devolución al cliente hay que hacerla a mano desde donde entró la plata.`
        : mercaderia,
    };
  } catch (error) {
    if (error instanceof ErrorOperacionPedido) return { error: error.message };
    if (esConflictoStock(error)) return { error: MENSAJE_CONFLICTO_STOCK };
    console.error("[tienda] error al cancelar el pedido:", error);
    return { error: "No se pudo cancelar el pedido. Intentá de nuevo." };
  }
}

// ── Registrar cobro a mano (operador) ───────────────────────────────────────

const METODOS_MANUALES: MetodoPago[] = ["EFECTIVO", "TRANSFERENCIA_BANCARIA", "CHEQUE"];

/**
 * Cobro registrado a mano (efectivo en el local, transferencia ya verificada).
 * Delega en la MISMA función que el webhook: si el cliente además paga por la
 * pasarela, el claim de estado hace que sólo uno de los dos descuente stock.
 */
export async function marcarPedidoPagadoManual(
  pedidoId: string,
  metodo: string,
): Promise<{ ok: true; mensaje: string } | { error: string }> {
  if (!UUID_RE.test(pedidoId)) return { error: "Pedido inválido." };
  const actor = await requireCapacidad("puede_facturar");

  if (!METODOS_MANUALES.includes(metodo as MetodoPago)) {
    return { error: "Elegí cómo cobraste: efectivo, transferencia o cheque." };
  }

  try {
    const resultado = await prisma.$transaction((tx) =>
      acreditarPedido(tx, pedidoId, {
        metodo: metodo as MetodoPago,
        actor: { id: actor.id, nombre: actor.nombre },
      }),
    );

    if (!resultado.acreditado) {
      if (resultado.motivo === "pedido_inexistente") return { error: "Pedido no encontrado." };
      if (resultado.motivo === "pedido_cancelado") {
        return {
          error:
            "Este pedido está cancelado y la mercadería volvió al depósito. Quedó registrado el cobro para revisar: armá un pedido nuevo o devolvé la plata.",
        };
      }
      return { error: "Este pedido ya figura como pagado. Actualizá la página." };
    }

    revalidarTienda(pedidoId);
    return {
      ok: true,
      mensaje: resultado.otId
        ? `Pedido #${resultado.numero} acreditado. Se generó la orden de instalación.`
        : `Pedido #${resultado.numero} acreditado.`,
    };
  } catch (error) {
    if (error instanceof ErrorAcreditacionPedido) return { error: error.message };
    if (esConflictoStock(error)) return { error: MENSAJE_CONFLICTO_STOCK };
    console.error("[tienda] error al acreditar a mano:", error);
    return { error: "No se pudo registrar el cobro. Intentá de nuevo." };
  }
}

// ── Avanzar estado (operador) ───────────────────────────────────────────────

export async function avanzarEstadoPedido(
  pedidoId: string,
  nuevoEstado: string,
): Promise<{ ok: true; mensaje: string } | { error: string }> {
  if (!UUID_RE.test(pedidoId)) return { error: "Pedido inválido." };
  const actor = await requireCapacidad("puede_facturar");

  if (!esEstadoPedido(nuevoEstado)) return { error: "Estado de pedido inválido." };

  const pedido = await prisma.pedido.findUnique({
    where: { id: pedidoId },
    select: { id: true, numero: true, estado: true },
  });
  if (!pedido) return { error: "Pedido no encontrado." };
  if (!esEstadoPedido(pedido.estado)) return { error: "El pedido está en un estado desconocido." };

  const validacion = validarAvanceManual(pedido.estado, nuevoEstado);
  if (!validacion.ok) return { error: validacion.error };

  const estadoPrevio = pedido.estado;

  const { count } = await prisma.pedido.updateMany({
    where: { id: pedido.id, estado: estadoPrevio },
    data: { estado: nuevoEstado },
  });
  if (count === 0) {
    return { error: "El pedido cambió de estado mientras trabajabas. Actualizá la página." };
  }

  await registrarAudit({
    admin_id: actor.id,
    admin_nombre: actor.nombre,
    accion: "PEDIDO_ESTADO_AVANZADO",
    entidad: "pedido",
    entidad_id: pedido.id,
    state_transition: { prior_state: estadoPrevio, new_state: nuevoEstado },
    detalle: { numero: pedido.numero },
  });

  revalidarTienda(pedido.id);
  return { ok: true, mensaje: `El pedido #${pedido.numero} pasó a ${nuevoEstado}.` };
}

// ── Incidentes de cobro (operador) ──────────────────────────────────────────

/**
 * Cierra un incidente de cobro (plata que entró y no se pudo aplicar al pedido).
 *
 * No toca el estado del pedido a propósito: "ya lo miré y lo resolví" y "el
 * pedido está pagado" son dos hechos distintos: un pago huérfano sobre un pedido
 * cancelado se resuelve devolviendo la plata, y ese pedido nunca va a cambiar de
 * estado. Lo único que cierra el caso es que una persona escriba qué hizo.
 */
export async function marcarIncidentePagoRevisado(
  pedidoId: string,
  nota: string,
): Promise<{ ok: true; mensaje: string } | { error: string }> {
  if (!UUID_RE.test(pedidoId)) return { error: "Pedido inválido." };
  const actor = await requireCapacidad("puede_facturar");

  const notaLimpia = (nota ?? "").trim();
  if (notaLimpia.length < 3) return { error: "Contanos qué hiciste con ese cobro." };
  if (notaLimpia.length > 500) return { error: "La nota no puede superar los 500 caracteres." };

  const pedido = await prisma.pedido.findUnique({
    where: { id: pedidoId },
    select: { id: true, numero: true, estado: true },
  });
  if (!pedido) return { error: "Pedido no encontrado." };

  await registrarAudit({
    admin_id: actor.id,
    admin_nombre: actor.nombre,
    accion: ACCION_INCIDENTE_RESUELTO,
    entidad: "pedido",
    entidad_id: pedido.id,
    state_transition: { prior_state: pedido.estado, new_state: pedido.estado },
    justification: notaLimpia,
    detalle: { numero: pedido.numero },
  });

  revalidarTienda(pedido.id);
  return { ok: true, mensaje: `Listo: el cobro del pedido #${pedido.numero} queda como revisado.` };
}

// ── Liberar reservas vencidas (operador / cron) ─────────────────────────────

/**
 * Envoltorio con guard de la liberación de reservas. La lógica vive en
 * `lib/pedidos/liberar-reservas.ts` porque también la llama el barrido diario,
 * que corre sin sesión (y bajo `tsx`, donde `server-only` no existe).
 */
export async function liberarReservasVencidas(): Promise<{
  ok: true;
  liberados: number;
  unidades: number;
}> {
  await requireCapacidad("puede_facturar");
  const resumen = await liberarReservasVencidasLib(prisma);
  revalidarTienda();
  return { ok: true, liberados: resumen.liberados, unidades: resumen.unidades };
}
