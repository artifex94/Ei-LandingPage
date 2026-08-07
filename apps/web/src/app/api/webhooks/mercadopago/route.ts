import crypto from "crypto";
import { parsearReferenciaExterna } from "@/lib/pagos/referencia-externa";
import { acreditarReferencia } from "@/lib/pagos/acreditar";

// Máxima antigüedad aceptable de un webhook — 5 minutos.
// Previene replay attacks: un webhook capturado no puede ser
// reutilizado después de este período.
const MAX_TS_DRIFT_MS = 5 * 60 * 1000;

function validarFirmaMP(
  dataId: string,
  xRequestId: string,
  xSignature: string
): boolean {
  const secret = process.env.MP_WEBHOOK_SECRET;
  if (!secret) return false;

  const parts = xSignature.split(",");
  const tsStr = parts.find((p) => p.startsWith("ts="))?.split("=")[1] ?? "";
  const sig = parts.find((p) => p.startsWith("v1="))?.split("=")[1] ?? "";

  // Validar que el timestamp es reciente (previene replay attacks)
  const ts = Number(tsStr);
  if (!ts || Date.now() - ts > MAX_TS_DRIFT_MS) return false;

  // MP spec: id = data.id query param; request-id = x-request-id header
  const manifest = `id:${dataId};request-id:${xRequestId};ts:${tsStr};`;
  const hash = crypto
    .createHmac("sha256", secret)
    .update(manifest)
    .digest("hex");

  // timingSafeEqual requiere buffers del mismo largo.
  // Si la firma recibida tiene largo diferente al hash esperado (64 chars hex),
  // se descarta directamente para evitar el RangeError.
  const hashBuf = Buffer.from(hash, "utf8");
  const sigBuf = Buffer.from(sig, "utf8");
  if (hashBuf.length !== sigBuf.length) return false;

  try {
    return crypto.timingSafeEqual(hashBuf, sigBuf);
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const body = await req.text();
  const xSignature = req.headers.get("x-signature") ?? "";
  const xRequestId = req.headers.get("x-request-id") ?? "";
  const url = new URL(req.url);
  // MP spec: data.id query param identifies the notification object
  const dataId = url.searchParams.get("data.id") ?? url.searchParams.get("id") ?? "";

  if (!validarFirmaMP(dataId, xRequestId, xSignature)) {
    return new Response("Forbidden", { status: 403 });
  }

  let evento: { type?: string; data?: { id?: string } };
  try {
    evento = JSON.parse(body);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  if (evento.type !== "payment") return new Response("OK");

  const mpPaymentId = evento.data?.id;
  if (!mpPaymentId) return new Response("OK");

  // Validar que el ID solo contiene dígitos antes de interpolarlo en la URL.
  // Previene SSRF via path traversal (ej: "../../users") si el payload
  // estuviera manipulado (doble defensa — la firma HMAC ya lo bloquea).
  if (!/^\d+$/.test(String(mpPaymentId))) {
    return new Response("Bad Request", { status: 400 });
  }

  const detRes = await fetch(
    `https://api.mercadopago.com/v1/payments/${mpPaymentId}`,
    { headers: { Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}` } }
  );
  if (!detRes.ok) return new Response("Error fetching payment", { status: 500 });

  const detalle = await detRes.json();

  if (detalle.status === "approved") {
    // external_reference contiene refCuotas: pago.id (single) o
    // pago.id,pago.id,... (bulk). La acreditación (idempotencia, verificación
    // de monto, auditoría, cierre de candidatos) vive en `acreditarReferencia`
    // — este handler solo valida firma y parsea el payload. Siempre 200 en
    // flujos de negocio: una discrepancia o referencia desconocida no debe
    // hacer reintentar a MP.
    const externalRef: string = String(detalle.external_reference ?? "");

    if (!externalRef) {
      console.error(
        "[conciliacion][mercadopago] pago approved sin external_reference",
        {
          mpPaymentId: String(mpPaymentId),
          monto: detalle.transaction_amount ?? null,
        }
      );
      return new Response("OK");
    }

    await acreditarReferencia(parsearReferenciaExterna(externalRef), {
      metodo: "MERCADOPAGO",
      refPasarela: String(mpPaymentId),
      montoInformado:
        typeof detalle.transaction_amount === "number" ? detalle.transaction_amount : undefined,
      origen: "MP",
    });
  }

  return new Response("OK");
}
