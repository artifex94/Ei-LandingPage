"use server";

import { revalidatePath } from "next/cache";
import { MercadoPagoConfig, Preference } from "mercadopago";
import { requireSesion } from "@/lib/actions/auth";
import { prisma } from "@/lib/prisma/client";
import { UUID_RE } from "@/lib/constants/validation";
import { refCuotas } from "@/lib/pagos/referencia-externa";

// ─── Mercado Pago ─────────────────────────────────────────────────────────────

export async function crearPreferenciaMercadoPago(
  cuentaId: string,
  mes: number,
  anio: number
): Promise<{ checkoutUrl: string } | { error: string }> {
  if (!UUID_RE.test(cuentaId)) return { error: "Cuenta inválida." };
  if (!Number.isInteger(mes) || mes < 1 || mes > 12) return { error: "Mes inválido." };
  if (!Number.isInteger(anio) || anio < 2020 || anio > 2100) return { error: "Año inválido." };
  const sesionPago = await requireSesion();
  if (sesionPago.impersonacion) {
    return { error: "Vista de administrador: el portal está en solo lectura." };
  }
  const { userId: user_id } = sesionPago;

  const pago = await prisma.pago.findUnique({
    where: { cuenta_id_mes_anio: { cuenta_id: cuentaId, mes, anio } },
    include: { cuenta: true },
  });

  if (!pago || pago.cuenta.perfil_id !== user_id) {
    return { error: "Pago no encontrado." };
  }

  // Pestaña vieja: si un webhook ya acreditó la cuota, no habilitar un
  // checkout nuevo (doble cobro).
  if (pago.estado === "PAGADO") {
    return { error: "Esta cuota ya figura como pagada. Actualizá la página." };
  }

  const client = new MercadoPagoConfig({
    accessToken: process.env.MP_ACCESS_TOKEN!,
  });
  const preference = new Preference(client);

  const mesNombre = new Date(anio, mes - 1).toLocaleString("es-AR", {
    month: "long",
    year: "numeric",
  });

  let result;
  try {
    result = await preference.create({
      body: {
        items: [
          {
            id: pago.id,
            title: `Monitoreo ${mesNombre} — ${pago.cuenta.descripcion}`,
            quantity: 1,
            unit_price: Number(pago.importe),
            currency_id: "ARS",
          },
        ],
        notification_url: `${process.env.NEXT_PUBLIC_APP_URL}/api/webhooks/mercadopago`,
        external_reference: refCuotas([pago.id]),
        back_urls: {
          success: `${process.env.NEXT_PUBLIC_APP_URL}/portal/pagos?status=ok`,
          failure: `${process.env.NEXT_PUBLIC_APP_URL}/portal/pagos?status=error`,
          pending: `${process.env.NEXT_PUBLIC_APP_URL}/portal/pagos?status=pending`,
        },
      },
    });
  } catch (err) {
    console.error("[MP] Error al crear preferencia:", err);
    return { error: "No se pudo conectar con Mercado Pago. Intentá de nuevo." };
  }

  if (!result.init_point) return { error: "No se pudo crear la preferencia de pago." };

  return { checkoutUrl: result.init_point };
}

// ─── Talo Pay ─────────────────────────────────────────────────────────────────

export async function crearIntencionTalo(
  cuentaId: string,
  mes: number,
  anio: number
): Promise<{ paymentUrl: string } | { error: string }> {
  if (!UUID_RE.test(cuentaId)) return { error: "Cuenta inválida." };
  if (!Number.isInteger(mes) || mes < 1 || mes > 12) return { error: "Mes inválido." };
  if (!Number.isInteger(anio) || anio < 2020 || anio > 2100) return { error: "Año inválido." };
  const sesionPago = await requireSesion();
  if (sesionPago.impersonacion) {
    return { error: "Vista de administrador: el portal está en solo lectura." };
  }
  const { userId: user_id } = sesionPago;

  const pago = await prisma.pago.findUnique({
    where: { cuenta_id_mes_anio: { cuenta_id: cuentaId, mes, anio } },
    include: { cuenta: true },
  });

  if (!pago || pago.cuenta.perfil_id !== user_id) {
    return { error: "Pago no encontrado." };
  }

  // Pestaña vieja: la cuota ya fue acreditada (webhook, conciliación o registro
  // manual) — no generar una intención de pago nueva sobre un pago cobrado.
  if (pago.estado === "PAGADO") {
    return { error: "Esta cuota ya figura como pagada. Actualizá la página." };
  }

  // Si ya tiene una intención generada, reutilizarla
  if (pago.ref_externa && pago.estado === "PROCESANDO") {
    // Reconstruimos la URL de pago de Talo a partir del ID guardado
    return { paymentUrl: `https://talo.com.ar/payments/${pago.ref_externa}` };
  }

  const mesNombre = new Date(anio, mes - 1).toLocaleString("es-AR", {
    month: "long",
    year: "numeric",
  });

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
        price: { amount: Number(pago.importe), currency: "ARS" },
        description: `Monitoreo ${mesNombre} — Escobar Instalaciones`,
        external_id: refCuotas([pago.id]),
        payment_methods: ["transfer"],
      }),
    });
  } catch (err) {
    console.error("[Talo] Error de red:", err);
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

  // Guard de estado (mismo criterio que acreditar.ts): un webhook o un
  // registro manual pudo acreditar la cuota entre la lectura y este update —
  // sin el guard se pisaba PAGADO y su ref_externa (la prueba del cobro).
  const { count } = await prisma.pago.updateMany({
    where: { id: pago.id, estado: { not: "PAGADO" } },
    data: {
      estado: "PROCESANDO",
      metodo: "TALO_CVU",
      ref_externa: taloId,
      procesando_desde: new Date(),
    },
  });

  if (count === 0) {
    return { error: "Esta cuota ya figura como pagada. Actualizá la página." };
  }

  return { paymentUrl };
}

// ─── Transferencia bancaria ────────────────────────────────────────────────

export async function avisarTransferencia(
  cuentaId: string,
  mes: number,
  anio: number
): Promise<{ ok: boolean } | { error: string }> {
  if (!UUID_RE.test(cuentaId)) return { error: "Cuenta inválida." };
  if (!Number.isInteger(mes) || mes < 1 || mes > 12) return { error: "Mes inválido." };
  if (!Number.isInteger(anio) || anio < 2020 || anio > 2100) return { error: "Año inválido." };
  const sesionPago = await requireSesion();
  if (sesionPago.impersonacion) {
    return { error: "Vista de administrador: el portal está en solo lectura." };
  }
  const { userId: user_id } = sesionPago;

  const pago = await prisma.pago.findUnique({
    where: { cuenta_id_mes_anio: { cuenta_id: cuentaId, mes, anio } },
    include: { cuenta: true },
  });

  if (!pago || pago.cuenta.perfil_id !== user_id) {
    return { error: "Pago no encontrado." };
  }

  // Pestaña vieja: la cuota ya fue acreditada — avisar una transferencia sobre
  // un pago cobrado lo devolvía a PROCESANDO y pisaba la ref de la pasarela.
  if (pago.estado === "PAGADO") {
    return { error: "Esta cuota ya figura como pagada. Actualizá la página." };
  }

  // Código de referencia único derivado del ID del pago (12 hex chars = ~280 billones de combinaciones)
  const refCode = `EI-${pago.id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;

  // Guard de estado (mismo criterio que acreditar.ts): cierra la carrera con
  // un webhook que acredite entre la lectura y este update.
  const { count } = await prisma.pago.updateMany({
    where: { id: pago.id, estado: { not: "PAGADO" } },
    data: {
      estado: "PROCESANDO",
      metodo: "TRANSFERENCIA_BANCARIA",
      ref_externa: refCode,
      procesando_desde: new Date(),
    },
  });

  if (count === 0) {
    return { error: "Esta cuota ya figura como pagada. Actualizá la página." };
  }

  revalidatePath("/portal/pagos");
  return { ok: true };
}

// ─── Pago total (todas las deudas juntas) ──────────────────────────────────

// Límite máximo de pagos por operación "pagar todo".
// Previene array bomb: un cliente autenticado no puede enviar 10.000 UUIDs
// para causar una query findMany sin límite.
const MAX_PAGOS_BULK = 50;

export async function crearPreferenciaTodoMP(
  pagoIds: string[]
): Promise<{ checkoutUrl: string } | { error: string }> {
  if (!pagoIds.length) return { error: "No hay pagos seleccionados." };
  if (pagoIds.length > MAX_PAGOS_BULK) {
    return { error: `No podés seleccionar más de ${MAX_PAGOS_BULK} pagos a la vez.` };
  }
  if (pagoIds.some((id) => !UUID_RE.test(id))) return { error: "IDs de pago inválidos." };

  const sesionPago = await requireSesion();
  if (sesionPago.impersonacion) {
    return { error: "Vista de administrador: el portal está en solo lectura." };
  }
  const { userId: user_id } = sesionPago;

  const pagos = await prisma.pago.findMany({
    where: { id: { in: pagoIds } },
    include: { cuenta: true },
  });

  // Verificar propiedad de todos los pagos
  if (pagos.some((p) => p.cuenta.perfil_id !== user_id)) {
    return { error: "No tenés permiso sobre alguno de estos pagos." };
  }

  // Pestaña vieja: si alguna cuota del lote ya fue acreditada, el total del
  // checkout estaría inflado y el cliente pagaría de nuevo lo ya cobrado.
  if (pagos.some((p) => p.estado === "PAGADO")) {
    return { error: "Alguna de las cuotas seleccionadas ya figura como pagada. Actualizá la página." };
  }

  const client = new MercadoPagoConfig({
    accessToken: process.env.MP_ACCESS_TOKEN!,
  });
  const preference = new Preference(client);

  const items = pagos.map((p) => {
    const mesNombre = new Date(p.anio, p.mes - 1).toLocaleString("es-AR", {
      month: "long",
      year: "numeric",
    });
    return {
      id: p.id,
      title: `Monitoreo ${mesNombre} — ${p.cuenta.descripcion}`,
      quantity: 1,
      unit_price: Number(p.importe),
      currency_id: "ARS",
    };
  });

  let result;
  try {
    result = await preference.create({
      body: {
        items,
        notification_url: `${process.env.NEXT_PUBLIC_APP_URL}/api/webhooks/mercadopago`,
        external_reference: refCuotas(pagoIds),
        back_urls: {
          success: `${process.env.NEXT_PUBLIC_APP_URL}/portal/pagos?status=ok`,
          failure: `${process.env.NEXT_PUBLIC_APP_URL}/portal/pagos?status=error`,
          pending: `${process.env.NEXT_PUBLIC_APP_URL}/portal/pagos?status=pending`,
        },
      },
    });
  } catch (err) {
    console.error("[MP] Error al crear preferencia total:", err);
    return { error: "No se pudo conectar con Mercado Pago. Intentá de nuevo." };
  }

  if (!result.init_point) return { error: "No se pudo crear la preferencia de pago." };

  return { checkoutUrl: result.init_point };
}

export async function avisarTransferenciaTodo(
  pagoIds: string[]
): Promise<{ ok: boolean; refCodes: string[] } | { error: string }> {
  if (!pagoIds.length) return { error: "No hay pagos seleccionados." };
  if (pagoIds.length > MAX_PAGOS_BULK) {
    return { error: `No podés seleccionar más de ${MAX_PAGOS_BULK} pagos a la vez.` };
  }
  if (pagoIds.some((id) => !UUID_RE.test(id))) return { error: "IDs de pago inválidos." };

  const sesionPago = await requireSesion();
  if (sesionPago.impersonacion) {
    return { error: "Vista de administrador: el portal está en solo lectura." };
  }
  const { userId: user_id } = sesionPago;

  const pagos = await prisma.pago.findMany({
    where: { id: { in: pagoIds } },
    include: { cuenta: true },
  });

  if (pagos.some((p) => p.cuenta.perfil_id !== user_id)) {
    return { error: "No tenés permiso sobre alguno de estos pagos." };
  }

  // Pestaña vieja: no avisar transferencias sobre cuotas ya acreditadas — el
  // aviso las devolvía a PROCESANDO y pisaba la ref de la pasarela.
  if (pagos.some((p) => p.estado === "PAGADO")) {
    return { error: "Alguna de las cuotas seleccionadas ya figura como pagada. Actualizá la página." };
  }

  // H8: todos los avisos en UNA transacción — antes era un loop de updates
  // suelto y un fallo a mitad de camino dejaba la mitad de las cuotas
  // PROCESANDO y la otra mitad sin aviso.
  const ahora = new Date();
  const avisos = pagos.map((p) => ({
    id: p.id,
    refCode: `EI-${p.id.replace(/-/g, "").slice(0, 12).toUpperCase()}`,
  }));

  // updateMany con guard de estado (mismo criterio que acreditar.ts): si un
  // webhook acredita una cuota entre la lectura y la transacción, esa fila se
  // salta sin pisar PAGADO ni romper el resto del lote.
  await prisma.$transaction(
    avisos.map((aviso) =>
      prisma.pago.updateMany({
        where: { id: aviso.id, estado: { not: "PAGADO" } },
        data: {
          estado: "PROCESANDO",
          metodo: "TRANSFERENCIA_BANCARIA",
          ref_externa: aviso.refCode,
          procesando_desde: ahora,
        },
      }),
    ),
  );

  revalidatePath("/portal/pagos");
  return { ok: true, refCodes: avisos.map((a) => a.refCode) };
}
