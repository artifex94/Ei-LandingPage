import crypto from "crypto";
import { parsearReferenciaExterna } from "@/lib/pagos/referencia-externa";
import { acreditarReferencia } from "@/lib/pagos/acreditar";

function validarFirmaTalo(body: string, signature: string): boolean {
  const secret = process.env.TALO_WEBHOOK_SECRET;
  if (!secret) return false;

  const hash = crypto.createHmac("sha256", secret).update(body).digest("hex");
  const expected = `sha256=${hash}`;

  const expectedBuf = Buffer.from(expected, "utf8");
  const signatureBuf = Buffer.from(signature, "utf8");
  if (expectedBuf.length !== signatureBuf.length) return false;

  try {
    return crypto.timingSafeEqual(expectedBuf, signatureBuf);
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const body = await req.text();
  const signature = req.headers.get("x-talo-signature") ?? "";

  if (!validarFirmaTalo(body, signature)) {
    return new Response("Forbidden", { status: 403 });
  }

  let evento: {
    type?: string;
    data?: { external_id?: string; id?: string; amount?: number; price?: { amount?: number } };
  };
  try {
    evento = JSON.parse(body);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  if (evento.type === "payment.completed") {
    // `external_id` es el pago.id que enviamos a Talo al crear la intención
    // (crearIntencionTalo → external_id: refCuotas([pago.id])). Es la clave de
    // conciliación. OJO: NO buscar por `ref_externa` — ahí guardamos el ID
    // INTERNO de Talo (para reconstruir la URL de pago), no el pago.id. La
    // acreditación (idempotencia, monto, auditoría, cierre de candidatos) vive
    // en `acreditarReferencia`; este handler solo valida firma y parsea.
    const externalId = String(evento.data?.external_id ?? "");

    // El shape documentado del payload no trae monto; si alguna versión lo
    // incluye (amount o price.amount), se aprovecha para la verificación H7.
    const montoInformado =
      typeof evento.data?.amount === "number"
        ? evento.data.amount
        : typeof evento.data?.price?.amount === "number"
          ? evento.data.price.amount
          : undefined;

    await acreditarReferencia(parsearReferenciaExterna(externalId), {
      metodo: "TALO_CVU",
      refPasarela: String(evento.data?.id ?? externalId),
      montoInformado,
      origen: "TALO",
    });
  }

  return new Response("OK");
}
