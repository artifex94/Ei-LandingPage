import type { PrismaClient } from "@/generated/prisma/client";
import { enviarWhatsApp, enviarWhatsAppTemplate } from "@/lib/twilio";
import { prepararBorradoresFactura } from "@/lib/facturacion/preparar-borradores";
import { DIAS_SUSPENSION } from "@/lib/constants/billing";
import { calcDPD } from "@/lib/billing-state";
import { filtroPagoCobrable, filtroPagoVencido, type Periodo } from "@/lib/deuda-vencida";
import { prepararAvisoMorosidad } from "@/lib/aviso-morosidad";
import {
  conceptosDeCuenta,
  importeMensual,
  type ConceptoFacturable,
  type ServicioCatalogo,
} from "@/lib/tarifario";
import { cargarCatalogo, contratacionesVigentes, tarifaEstandarVigente } from "@/lib/servicios/catalogo";
import { decidirCandidatoSuspension } from "@/lib/candidato-suspension";
import { getParam } from "@/lib/parametros";
import { revertirOverridesSuspensionExpirados } from "./revertir-overrides";

/**
 * Cierre mensual — fuente ÚNICA de verdad del proceso del día 1 de cada mes.
 *
 * Antes existían dos implementaciones divergentes (scripts/cron-mensual.ts y
 * app/api/cron/route.ts) que se desincronizaban. Ahora ambas son wrappers
 * delgados sobre esta función; solo cambian el adapter (CLI vs HTTP).
 *
 * Pasos:
 *   0. Revierte/limpia overrides de suspensión expirados.
 *   1. Crea pagos PENDIENTE del mes para cada cuenta ACTIVA, con su desglose
 *      de conceptos (`PagoItem`) — idempotente.
 *   2. Marca VENCIDO los PENDIENTE de meses anteriores.
 *   3. Notifica por WhatsApp SOLO a quien tiene deuda realmente vencida
 *      (idempotente: no re-avisa este mes).
 *   4. Genera/actualiza la cola "A suspender hoy" (CandidatoSuspension); la
 *      suspensión real la decide siempre un humano desde /cobros.
 *   5. Prepara borradores de factura del período.
 *
 * Recibe el cliente Prisma por parámetro para no acoplarse al entry point.
 */

const MESES_ES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

type Logger = (msg: string) => void;
const noop: Logger = () => {};

export interface ResumenCierreMensual {
  mes: number;
  anio: number;
  overridesRevertidos: number;
  overridesLimpiados: number;
  pagosCreados: number;
  /** Ítems de detalle creados para los pagos del período (ver `crearItemsDePagosDelPeriodo`). */
  pagoItemsCreados: number;
  marcadosVencidos: number;
  /**
   * Contadores del paso 3. Están todos para que la corrida sea auditable sin
   * adivinar: `candidatosNotificacion` es el universo de titulares con deuda
   * VENCIDA que trajo la base, y los cinco de abajo son una partición de ese
   * universo (notificados + descartados). Si alguna vez `notificados` sube de
   * golpe, estos números dicen por qué.
   */
  candidatosNotificacion: number;
  notificados: number;
  yaAvisados: number;
  sinTelefono: number;
  /** Descartados en memoria por no tener deuda vencida con monto > 0 (ver `prepararAvisoMorosidad`). */
  sinDeudaVencida: number;
  /** Twilio respondió que no, o falló el registro del intento. Se reintentan en la próxima corrida. */
  erroresEnvio: number;
  /**
   * El `fetch` a Twilio reventó: el intento quedó registrado como PENDIENTE y
   * NO se reintenta este mes. Si este número no es 0, alguien tiene que mirar
   * el historial de notificaciones y decidir a mano.
   */
  enviosSinConfirmar: number;
  candidatosSuspensionCreados: number;
  candidatosSuspensionActualizados: number;
  candidatosSuspensionCerradosPago: number;
  /** Mensaje si el paso 4 (cola de suspensión) falló y se omitió — best-effort, no aborta el cron. */
  candidatosSuspensionError: string | null;
  facturasBorradores: number;
  facturasOmitidas: number;
  /**
   * Titulares cuyo borrador falló. Va en el resumen a propósito: con 0 creados
   * y 0 omitidos, una corrida donde TODAS las facturas reventaron es idéntica a
   * una corrida limpia si no se mira este número.
   */
  facturasErrores: number;
}

export async function ejecutarCierreMensual(
  prisma: PrismaClient,
  log: Logger = noop,
): Promise<ResumenCierreMensual> {
  const ahora = new Date();
  const mes = ahora.getMonth() + 1;
  const anio = ahora.getFullYear();

  // Período de referencia del criterio de deuda vencida (paso 3). Es el MISMO
  // con el que el paso 1 emite las cuotas: así, corra el día 1 o el día 5, lo
  // que esta corrida acaba de facturar nunca cuenta como mora.
  const periodo: Periodo = { mes, anio };

  // Fecha de resolución del período. TODO lo que decide plata (vigencias de
  // contrataciones, escalones de precio, tarifa estándar) se resuelve al PRIMER
  // día del período, tanto acá como en `prepararBorradoresFactura` (paso 5). Si
  // el pago usara `ahora` y la factura `periodoDesde`, una corrida que no sea
  // la del día 1 —el cron falló y se re-corre el 5, se dio de alta una cuenta a
  // mitad de mes— cobraría un importe distinto al que dice la factura del mismo
  // período.
  const periodoDesde = new Date(anio, mes - 1, 1);
  const periodoHasta = new Date(anio, mes, 0);

  log(`🗓  Cierre mensual — ${MESES_ES[mes - 1]} ${anio}`);

  // ── 0. Overrides de suspensión expirados ──────────────────────────────────
  // Lógica compartida con el barrido diario — ver src/lib/cron/revertir-overrides.ts.
  const { overridesRevertidos, overridesLimpiados } =
    await revertirOverridesSuspensionExpirados(prisma, ahora);
  log(`🔒 Overrides expirados: ${overridesRevertidos + overridesLimpiados} (revertidos ${overridesRevertidos}, limpiados ${overridesLimpiados})`);

  // ── 1. Crear pagos PENDIENTE del mes (idempotente vía unique) ─────────────
  // El importe ya no es un único número por cuenta: se compone de los
  // servicios contratados (abono base + addons). El catálogo, las
  // contrataciones y la tarifa estándar se cargan UNA vez, antes del loop —
  // con ~200 cuentas un N+1 acá serían cientos de queries.
  //
  // Cuenta sin contrataciones vigentes = camino legacy: `conceptosDeCuenta`
  // devuelve el mismo concepto sintético de siempre (`costo_mensual ?? tarifa
  // estándar`), así que mientras `cuenta_servicios` esté vacía este paso
  // calcula exactamente lo mismo que antes.
  const [cuentasActivas, catalogo] = await Promise.all([
    prisma.cuenta.findMany({ where: { estado: "ACTIVA" }, select: { id: true, costo_mensual: true } }),
    cargarCatalogo(),
  ]);
  const [tarifaEstandar, contratacionesPorCuenta] = await Promise.all([
    tarifaEstandarVigente(periodoDesde, catalogo),
    contratacionesVigentes(cuentasActivas.map((c) => c.id), periodoDesde),
  ]);

  const conceptosPorCuenta = new Map<string, ConceptoFacturable[]>(
    cuentasActivas.map((cuenta) => [
      cuenta.id,
      conceptosDeCuenta({
        costoMensual: cuenta.costo_mensual === null ? null : Number(cuenta.costo_mensual),
        contrataciones: contratacionesPorCuenta.get(cuenta.id) ?? [],
        catalogo,
        tarifaEstandar,
        al: periodoDesde,
      }),
    ]),
  );

  const { count: pagosCreados } = await prisma.pago.createMany({
    data: cuentasActivas.map((cuenta) => ({
      cuenta_id: cuenta.id,
      mes,
      anio,
      importe: importeMensual(conceptosPorCuenta.get(cuenta.id) ?? []),
      estado: "PENDIENTE" as const,
    })),
    skipDuplicates: true,
  });
  log(`📋 Pagos creados: ${pagosCreados} (de ${cuentasActivas.length} cuentas activas)`);

  const pagoItemsCreados = await crearItemsDePagosDelPeriodo(
    prisma,
    { mes, anio, cuentaIds: cuentasActivas.map((c) => c.id) },
    conceptosPorCuenta,
    catalogo,
  );
  log(`🧮 Detalle de pagos: ${pagoItemsCreados} ítems creados`);

  // ── 2. Marcar VENCIDO los PENDIENTE de meses anteriores ───────────────────
  // H12: las cuentas dadas de baja no siguen generando deuda vencida (sus
  // pendientes históricos quedan como están). Las SUSPENDIDA_PAGO sí vencen:
  // la suspensión no condona la deuda real.
  const { count: marcadosVencidos } = await prisma.pago.updateMany({
    where: {
      estado: "PENDIENTE",
      cuenta: { estado: { not: "BAJA_DEFINITIVA" } },
      OR: [{ anio: { lt: anio } }, { anio, mes: { lt: mes } }],
    },
    data: { estado: "VENCIDO" },
  });
  log(`⏰ Pagos marcados VENCIDO: ${marcadosVencidos}`);

  // ── 3. Notificar por WhatsApp a los MOROSOS (idempotente) ─────────────────
  // Criterio de deuda: el compartido de `deuda-vencida.ts`, el mismo que las
  // vistas de tesorería/morosidad y el hub de mensajería. NO es un detalle:
  // antes acá se pedían todos los PENDIENTE/VENCIDO sin filtrar el período, así
  // que el aviso de morosidad incluía la cuota que el paso 1 había creado
  // segundos antes y le llegaba a titulares que no debían nada.
  const filtroVencido = filtroPagoVencido(periodo);

  const perfilesConDeuda = await prisma.perfil.findMany({
    where: {
      activo: true,
      telefono: { not: null },
      cuentas: {
        some: {
          estado: { not: "BAJA_DEFINITIVA" },
          pagos: { some: filtroVencido },
        },
      },
    },
    select: {
      id: true,
      nombre: true,
      telefono: true,
      cuentas: {
        where: { estado: { not: "BAJA_DEFINITIVA" } },
        select: {
          descripcion: true,
          pagos: {
            where: filtroVencido,
            select: { mes: true, anio: true, estado: true, importe: true },
            orderBy: [{ anio: "asc" }, { mes: "asc" }],
          },
        },
      },
    },
  });

  // Clientes a los que este mes YA se les intentó el aviso AUTOMÁTICO. Cuenta
  // ENVIADA (llegó) y también PENDIENTE (se registró el intento y el envío
  // quedó sin confirmar: el fetch a Twilio reventó y no sabemos si el mensaje
  // salió). Solo los FALLIDA —Twilio respondió que NO— se reintentan: ante la
  // duda no se le manda dos veces el mismo aviso a un cliente real.
  //
  // Filtra por canal "whatsapp" (Twilio) para NO confundirse con los avisos
  // manuales del hub de mensajería (canal "WHATSAPP_WALINK"), que no deben suprimir el cron.
  const inicioMes = new Date(anio, mes - 1, 1);
  const yaNotificados = new Set(
    (
      await prisma.notificacionCliente.findMany({
        where: {
          origen: "COBRANZA",
          canal: "whatsapp",
          estado: { in: ["ENVIADA", "PENDIENTE"] },
          fecha_envio: { gte: inicioMes },
        },
        select: { perfil_id: true },
      })
    ).map((n) => n.perfil_id),
  );

  let notificados = 0;
  let yaAvisados = 0;
  let sinTelefono = 0;
  let sinDeudaVencida = 0;
  let erroresEnvio = 0;
  let enviosSinConfirmar = 0;

  const morosidadTemplateSid = process.env.TWILIO_TEMPLATE_MOROSIDAD;

  for (const perfil of perfilesConDeuda) {
    if (!perfil.telefono) { sinTelefono++; continue; }

    // Segunda pasada del MISMO criterio, ahora en memoria. Es redundante con el
    // `where` de arriba a propósito: es lo último que se interpone entre un
    // titular al día y un WhatsApp que lo trata de moroso. Si el aviso queda
    // vacío no se envía nada NI se registra `NotificacionCliente` — un envío
    // fantasma en el historial bloquearía por idempotencia el aviso real del
    // mes que viene.
    const aviso = prepararAvisoMorosidad(
      perfil.cuentas.map((cuenta) => ({
        descripcion: cuenta.descripcion,
        pagos: cuenta.pagos.map((pago) => ({
          mes: pago.mes,
          anio: pago.anio,
          estado: pago.estado,
          importe: Number(pago.importe),
        })),
      })),
      periodo,
    );
    if (!aviso) { sinDeudaVencida++; continue; }

    if (yaNotificados.has(perfil.id)) { yaAvisados++; continue; }

    // Borde de error POR TITULAR: `enviarWhatsApp*` usa `fetch` pelado, así que
    // un problema de red (DNS, TLS, timeout) RECHAZA en vez de devolver false.
    // Sin este try/catch, el titular #40 de 100 abortaba `ejecutarCierreMensual`
    // entero: los 60 morosos restantes se quedaban sin aviso, la cola de
    // suspensión del paso 4 no se reconstruía y los borradores de factura del
    // paso 5 no se creaban en todo el mes.
    try {
      const nombre = perfil.nombre.split(" ")[0];

      // Se registra el intento ANTES de enviar. El par envío + registro no es
      // atómico y no hay unique que lo garantice; en ese orden, el peor caso es
      // una fila PENDIENTE sin mensaje (visible en el historial, recuperable a
      // mano). Al revés —enviar y después registrar— el peor caso era un
      // WhatsApp entregado SIN rastro, y la re-corrida documentada en el
      // runbook le mandaba un segundo aviso de morosidad el mismo mes.
      const notificacion = await prisma.notificacionCliente.create({
        data: {
          perfil_id: perfil.id,
          origen: "COBRANZA",
          canal: "whatsapp",
          destino: perfil.telefono,
          asunto: "Recordatorio de pago",
          cuerpo_resumen: aviso.resumen,
          estado: "PENDIENTE",
          fecha_envio: new Date(),
          ref_externa: `cobranza-${perfil.id}-${anio}-${mes}`,
        },
        select: { id: true },
      });

      // ENVIADA = Twilio aceptó · FALLIDA = Twilio dijo que no (se reintenta) ·
      // PENDIENTE = el fetch reventó y no sabemos si salió (NO se reintenta).
      let estadoEnvio: "ENVIADA" | "FALLIDA" | "PENDIENTE";
      try {
        const ok = morosidadTemplateSid
          ? await enviarWhatsAppTemplate(perfil.telefono, morosidadTemplateSid, {
              "1": nombre,
              "2": new Intl.NumberFormat("es-AR").format(aviso.totalImporte),
              "3": aviso.mesesTexto,
            })
          : await enviarWhatsApp(
              perfil.telefono,
              `Hola ${nombre}! Te recordamos que tenés pagos vencidos en Escobar Instalaciones:\n\n` +
                aviso.lineas.join("\n") +
                `\n\nPodés abonar desde tu portal o al WhatsApp si necesitás ayuda.`,
            );
        estadoEnvio = ok ? "ENVIADA" : "FALLIDA";
      } catch (err) {
        estadoEnvio = "PENDIENTE";
        console.warn(`[cierre-mensual] envío sin confirmar a ${perfil.id}:`, err);
      }

      await prisma.notificacionCliente.update({
        where: { id: notificacion.id },
        data: { estado: estadoEnvio },
      });

      if (estadoEnvio === "ENVIADA") notificados++;
      else if (estadoEnvio === "FALLIDA") erroresEnvio++;
      else enviosSinConfirmar++;

      log(
        estadoEnvio === "ENVIADA"
          ? `   ✓ ${perfil.nombre}`
          : estadoEnvio === "FALLIDA"
            ? `   ✗ ${perfil.nombre} — fallo de envío`
            : `   ? ${perfil.nombre} — envío sin confirmar (no se reintenta este mes)`,
      );
    } catch (err) {
      erroresEnvio++;
      console.warn(`[cierre-mensual] no se pudo avisar a ${perfil.id}, se continúa:`, err);
      log(`   ✗ ${perfil.nombre} — ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  log(
    `💬 Avisos de morosidad: ${notificados} enviados de ${perfilesConDeuda.length} titulares con deuda vencida ` +
      `(ya avisados ${yaAvisados} | sin tel ${sinTelefono} | sin deuda vencida ${sinDeudaVencida} | ` +
      `errores ${erroresEnvio} | sin confirmar ${enviosSinConfirmar})`,
  );

  // ── 4. Cola "A suspender hoy" (CandidatoSuspension) ────────────────────────
  // Recorre cuentas ACTIVA con pagos impagos (o que ya tenían un candidato
  // abierto, por si se saldó la deuda) y delega en `decidirCandidatoSuspension`
  // (función pura) qué hacer. La suspensión real (Cuenta.estado =
  // SUSPENDIDA_PAGO) es SIEMPRE decisión humana desde /cobros — acá solo se
  // arma/actualiza la cola visible.
  let candidatosSuspensionCreados = 0;
  let candidatosSuspensionActualizados = 0;
  let candidatosSuspensionCerradosPago = 0;
  let candidatosSuspensionError: string | null = null;

  // Best-effort: si `candidatos_suspension` todavía no existe en la DB (drift
  // conocido del repo — el SQL manual de sync puede estar pendiente), este
  // paso completo se omite SIN abortar el cron. Antes crasheaba acá y nunca
  // llegaba al paso 5 (borradores de factura), aunque los pagos y avisos del
  // paso 1-3 ya se hubieran generado/enviado — mismo espíritu best-effort que
  // `conRegistroCronRun`.
  try {
    const diasSuspension = await getParam("DIAS_SUSPENSION", DIAS_SUSPENSION);

    // MISMO criterio que el paso 3 (`deuda-vencida.ts`): período ya cerrado y
    // monto > 0. Sin esto, la cuota que el paso 1 acababa de emitir hacía que
    // `deudaTotal` fuera > 0 para CUALQUIER cuenta activa, y la rama
    // `deudaTotal <= 0 → CERRAR_PAGO_RECIBIDO` de `decidirCandidatoSuspension`
    // era inalcanzable: el candidato de un cliente que ya había pagado todo
    // quedaba abierto para siempre en la cola "A suspender hoy" de /cobros.
    const filtroCobrable = filtroPagoCobrable(periodo);

    const cuentasParaEvaluar = await prisma.cuenta.findMany({
      where: {
        estado: "ACTIVA",
        OR: [
          { pagos: { some: filtroCobrable } },
          { candidatos_suspension: { some: { resuelto_en: null } } },
        ],
      },
      select: {
        id: true,
        pagos: {
          where: filtroCobrable,
          select: { estado: true, mes: true, anio: true, importe: true },
        },
        candidatos_suspension: {
          where: { resuelto_en: null },
          select: { id: true, dpd: true, deuda_total: true },
        },
      },
    });

    for (const cuenta of cuentasParaEvaluar) {
      const dpd = calcDPD(cuenta.pagos);
      const deudaTotal = cuenta.pagos.reduce((s, p) => s + Number(p.importe), 0);
      const [abierto] = cuenta.candidatos_suspension;
      const decision = decidirCandidatoSuspension(
        dpd,
        deudaTotal,
        diasSuspension,
        abierto ? { id: abierto.id, dpd: abierto.dpd, deuda_total: Number(abierto.deuda_total) } : null,
      );

      if (decision.tipo === "CREAR") {
        await prisma.candidatoSuspension.create({
          data: { cuenta_id: cuenta.id, dpd: decision.dpd, deuda_total: decision.deuda_total },
        });
        candidatosSuspensionCreados++;
      } else if (decision.tipo === "ACTUALIZAR") {
        await prisma.candidatoSuspension.update({
          where: { id: decision.id },
          data: { dpd: decision.dpd, deuda_total: decision.deuda_total },
        });
        candidatosSuspensionActualizados++;
      } else if (decision.tipo === "CERRAR_PAGO_RECIBIDO") {
        await prisma.candidatoSuspension.update({
          where: { id: decision.id },
          data: { resuelto_en: new Date(), accion: "PAGO_RECIBIDO" },
        });
        candidatosSuspensionCerradosPago++;
      }
    }
    log(
      `🚫 Cola de suspensión: ${candidatosSuspensionCreados} nuevos, ${candidatosSuspensionActualizados} actualizados, ${candidatosSuspensionCerradosPago} cerrados por pago`,
    );
  } catch (err) {
    candidatosSuspensionError = err instanceof Error ? err.message : String(err);
    console.warn("[cierre-mensual] paso 4 (cola de suspensión) falló, se continúa con el paso 5:", err);
    log(`⚠️  Cola de suspensión: paso omitido — ${candidatosSuspensionError}`);
  }

  // ── 5. Borradores de factura del período ──────────────────────────────────
  const facturas = await prepararBorradoresFactura(periodoDesde, periodoHasta, "cron");
  log(
    `🧾 Borradores: ${facturas.creadas} creados, ${facturas.omitidas} omitidos, ${facturas.errores.length} con error`,
  );
  for (const fallo of facturas.errores) {
    log(`   ✗ ${fallo.nombre}: ${fallo.error}`);
  }

  return {
    mes,
    anio,
    overridesRevertidos,
    overridesLimpiados,
    pagosCreados,
    pagoItemsCreados,
    marcadosVencidos,
    candidatosNotificacion: perfilesConDeuda.length,
    notificados,
    yaAvisados,
    sinTelefono,
    sinDeudaVencida,
    erroresEnvio,
    enviosSinConfirmar,
    candidatosSuspensionCreados,
    candidatosSuspensionActualizados,
    candidatosSuspensionCerradosPago,
    candidatosSuspensionError,
    facturasBorradores: facturas.creadas,
    facturasOmitidas: facturas.omitidas,
    facturasErrores: facturas.errores.length,
  };
}

/**
 * Crea el desglose (`PagoItem`) de los pagos del período que todavía no lo
 * tienen. La suma de los subtotales de un pago es igual a su `importe`, así el
 * detalle que ve el cliente y lo que se le cobra nunca se despegan.
 *
 * IDEMPOTENCIA — `createMany` no devuelve los ids de lo que insertó, así que no
 * se puede "crear los ítems de los pagos recién creados" a partir de su
 * resultado. En vez de romper la idempotencia del paso (haciendo N `create`
 * individuales o un upsert por cuenta), se invierte la pregunta: se buscan los
 * pagos del período que están SIN ítems (`items: { none: {} }`) y se les crea
 * el detalle. Consecuencias:
 *
 *   - re-correr el cron el mismo mes no duplica nada (los pagos ya tienen
 *     ítems, la query no los devuelve);
 *   - además repara pagos viejos del período que hubieran quedado sin detalle
 *     (por ejemplo si el cron falló entre el `createMany` y este paso);
 *   - NO reescribe el detalle de un pago que ya lo tiene: el ítem es un
 *     snapshot y un cambio de precio a mitad de mes no debe reescribir lo ya
 *     cobrado.
 *
 * Y no se le pega un detalle a un pago si los números no cierran: si el importe
 * ya guardado no coincide con lo que dan los conceptos de hoy (contrataron algo
 * después del cierre, se aplicó el SQL a mitad de mes), se saltea ese pago y se
 * loguea. Es preferible un pago sin desglose a un desglose que contradice lo
 * que se le cobra al cliente.
 *
 * No hay unique en `pago_items` que lo garantice a nivel de base: dos corridas
 * EN PARALELO del mismo cron podrían duplicar. Es la misma ventana que ya tenía
 * el `createMany` de pagos y el cron corre una sola vez por mes.
 *
 * Best-effort igual que el paso 4: si `pago_items` todavía no existe en la base
 * (SQL manual pendiente), se loguea y se sigue — los pagos ya quedaron creados
 * con el importe correcto.
 */
async function crearItemsDePagosDelPeriodo(
  prisma: PrismaClient,
  periodo: { mes: number; anio: number; cuentaIds: string[] },
  conceptosPorCuenta: Map<string, ConceptoFacturable[]>,
  catalogo: Map<string, ServicioCatalogo>,
): Promise<number> {
  if (periodo.cuentaIds.length === 0) return 0;

  try {
    const pagosSinDetalle = await prisma.pago.findMany({
      where: {
        mes: periodo.mes,
        anio: periodo.anio,
        cuenta_id: { in: periodo.cuentaIds },
        items: { none: {} },
      },
      select: { id: true, cuenta_id: true, importe: true },
    });
    if (pagosSinDetalle.length === 0) return 0;

    const idsPorCodigo = new Map<string, string>();
    for (const servicio of catalogo.values()) {
      if (servicio.id) idsPorCodigo.set(servicio.codigo, servicio.id);
    }

    const data = pagosSinDetalle.flatMap((pago) => {
      const conceptos = conceptosPorCuenta.get(pago.cuenta_id) ?? [];
      if (conceptos.length === 0) return [];

      // Medio centavo de tolerancia: ambos lados son montos de 2 decimales.
      if (Math.abs(importeMensual(conceptos) - Number(pago.importe)) > 0.005) {
        console.warn(
          `[cierre-mensual] el pago ${pago.id} tiene un importe distinto al de sus conceptos actuales; se omite su desglose`,
        );
        return [];
      }

      return conceptos.map((concepto) => ({
        pago_id: pago.id,
        servicio_id: concepto.servicio_codigo ? (idsPorCodigo.get(concepto.servicio_codigo) ?? null) : null,
        descripcion: concepto.descripcion,
        cantidad: concepto.cantidad,
        precio_unit: concepto.precio_unit,
        subtotal: concepto.subtotal,
      }));
    });
    if (data.length === 0) return 0;

    const { count } = await prisma.pagoItem.createMany({ data });
    return count;
  } catch (err) {
    console.warn("[cierre-mensual] no se pudo crear el detalle de los pagos, se continúa:", err);
    return 0;
  }
}
