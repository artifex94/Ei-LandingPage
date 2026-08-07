/**
 * Referencia externa de pagos — parser y builders PUROS (sin Prisma/React).
 *
 * La referencia externa viaja en dos direcciones:
 *   - Hacia la pasarela: `external_reference` (Mercado Pago) / `external_id`
 *     (Talo) se arma con `refCuotas` ("uuid" o "uuid,uuid,...") o, cuando
 *     exista la tienda, con `refPedido` ("PED:uuid").
 *   - Desde la pasarela: el webhook la recibe de vuelta y `parsearReferenciaExterna`
 *     decide qué acreditar. Todo lo que no matchee un formato conocido es
 *     DESCONOCIDA — nunca se adivina.
 *
 * Además, al acreditar guardamos en `Pago.ref_externa` el id del pago de la
 * pasarela. Como `ref_externa` es @unique y un pago bulk de MP acredita N
 * filas con el MISMO id de pasarela, `refExternaAcreditada` agrega un sufijo
 * determinístico por fila (":{pagoId[0..8)}") — estable entre reintentos del
 * webhook, sin colisión de unique. `refBaseDePasarela` recupera la parte
 * previa al ":" para matchear en conciliación (compatible con el formato
 * viejo sin sufijo).
 */

import { UUID_RE } from "@/lib/constants/validation";

export type RefExterna =
  | { tipo: "CUOTAS"; pagoIds: string[] }
  | { tipo: "PEDIDO"; pedidoId: string }
  | { tipo: "DESCONOCIDA"; raw: string };

const PREFIJO_PEDIDO = "PED:";

/**
 * "uuid" o "uuid,uuid,..." → CUOTAS (cada segmento debe ser un UUID válido;
 * si alguno no lo es, DESCONOCIDA). "PED:uuid" → PEDIDO. Resto → DESCONOCIDA.
 */
export function parsearReferenciaExterna(raw: string): RefExterna {
  const texto = raw.trim();
  if (!texto) return { tipo: "DESCONOCIDA", raw };

  if (texto.startsWith(PREFIJO_PEDIDO)) {
    const pedidoId = texto.slice(PREFIJO_PEDIDO.length).trim();
    if (UUID_RE.test(pedidoId)) return { tipo: "PEDIDO", pedidoId };
    return { tipo: "DESCONOCIDA", raw };
  }

  const segmentos = texto.split(",").map((s) => s.trim());
  if (segmentos.length > 0 && segmentos.every((s) => UUID_RE.test(s))) {
    return { tipo: "CUOTAS", pagoIds: segmentos };
  }

  return { tipo: "DESCONOCIDA", raw };
}

/** Builder del external_reference/external_id de cuotas: "uuid" o "uuid,uuid,...". */
export function refCuotas(pagoIds: string[]): string {
  return pagoIds.join(",");
}

/** Builder de la referencia de un pedido de tienda: "PED:uuid". */
export function refPedido(pedidoId: string): string {
  return `${PREFIJO_PEDIDO}${pedidoId}`;
}

/**
 * ref_externa a guardar en cada Pago al acreditar. Para un pago bulk (varias
 * cuotas con el mismo id de pasarela) agrega un sufijo determinístico por
 * fila para no chocar el unique de `ref_externa`; para un pago single
 * devuelve el id de pasarela pelado (compat con los datos existentes).
 */
export function refExternaAcreditada(refPasarela: string, pagoId: string, esBulk: boolean): string {
  return esBulk ? `${refPasarela}:${pagoId.slice(0, 8)}` : refPasarela;
}

/**
 * Parte de `ref_externa` previa al sufijo ":{pagoId[0..8)}" — la referencia
 * real de la pasarela/banco. Acepta el formato viejo sin sufijo tal cual.
 */
export function refBaseDePasarela(refGuardada: string): string {
  const idx = refGuardada.indexOf(":");
  return idx === -1 ? refGuardada : refGuardada.slice(0, idx);
}
