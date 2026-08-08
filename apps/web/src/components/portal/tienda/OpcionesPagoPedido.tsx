"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import {
  avisarTransferenciaPedido,
  iniciarPagoPedidoMP,
  iniciarPagoPedidoTalo,
} from "@/lib/actions/pedidos";

/**
 * Formas de pago de un PEDIDO de la tienda.
 *
 * Es el mismo repertorio y la misma estética que `PagoModal` (la pantalla con
 * la que el cliente ya paga sus cuotas): Mercado Pago con confirmación previa,
 * transferencia con instrucciones paso a paso y código de referencia, y Talo.
 * Repetir el patrón no es pereza — el cliente aprendió a pagar de una forma y
 * cambiarle el flujo porque ahora compra un sensor en vez de pagar el abono lo
 * obliga a aprender dos veces.
 *
 * Vive suelto (no dentro de un Modal) para poder usarse en los dos lugares donde
 * hace falta: el último paso del checkout y la ficha de un pedido que quedó sin
 * pagar.
 */

function CopyButton({ texto }: { texto: string }) {
  const [copiado, setCopiado] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timerRef.current), []);

  function copiar() {
    navigator.clipboard.writeText(texto).then(() => {
      setCopiado(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiado(false), 2000);
    });
  }

  return (
    <button
      onClick={copiar}
      type="button"
      className="min-h-[44px] min-w-[64px] shrink-0 rounded-md bg-slate-600 px-2 py-1 text-xs text-white transition-colors hover:bg-slate-500"
    >
      {copiado ? "¡Copiado!" : "Copiar"}
    </button>
  );
}

function CampoCopia({
  etiqueta,
  valor,
  grande = false,
  hideCopy = false,
}: {
  etiqueta: string;
  valor: string;
  grande?: boolean;
  hideCopy?: boolean;
}) {
  return (
    <div className="rounded-xl border border-slate-600 bg-slate-700/50 p-4">
      <p className="mb-2 text-xs font-medium text-slate-300">{etiqueta}</p>
      <div className="flex items-center justify-between gap-3">
        <span
          className={`break-all font-mono font-bold text-white ${grande ? "text-xl" : "text-base"}`}
        >
          {valor}
        </span>
        {!hideCopy && <CopyButton texto={valor} />}
      </div>
    </div>
  );
}

type Vista = "opciones" | "confirmar-mp" | "transferencia" | "talo";

export function OpcionesPagoPedido({
  pedidoId,
  numero,
  total,
  onCambio,
}: {
  pedidoId: string;
  numero: number;
  total: number;
  /** Se llama cuando el estado del pedido pudo haber cambiado (para refrescar). */
  onCambio?: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [vista, setVista] = useState<Vista>("opciones");
  const [taloUrl, setTaloUrl] = useState<string | null>(null);
  const [transferenciaAvisada, setTransferenciaAvisada] = useState(false);

  // Mismo formato que el servidor (`codigoTransferencia`): 12 hex del id.
  const refCode = `EI-${pedidoId.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
  const importeStr = `$${Number(total).toLocaleString("es-AR")}`;

  const cvu = process.env.NEXT_PUBLIC_BUSINESS_CVU ?? "";
  const alias = process.env.NEXT_PUBLIC_BUSINESS_ALIAS ?? "";
  const CVU_FALLBACK = "Consultá al equipo de Escobar Instalaciones";

  function conMercadoPago() {
    setError("");
    startTransition(async () => {
      const resultado = await iniciarPagoPedidoMP(pedidoId);
      if ("error" in resultado) setError(resultado.error);
      else window.location.href = resultado.checkoutUrl;
    });
  }

  function conTalo() {
    setError("");
    startTransition(async () => {
      const resultado = await iniciarPagoPedidoTalo(pedidoId);
      if ("error" in resultado) setError(resultado.error);
      else {
        setTaloUrl(resultado.paymentUrl);
        setVista("talo");
      }
    });
  }

  function yaTransferi() {
    setError("");
    startTransition(async () => {
      const resultado = await avisarTransferenciaPedido(pedidoId);
      if ("error" in resultado) setError(resultado.error);
      else {
        setTransferenciaAvisada(true);
        onCambio?.();
      }
    });
  }

  const alerta = error ? (
    <div
      role="alert"
      className="mb-4 rounded-lg border border-amber-700/60 bg-amber-900/30 px-4 py-3 text-sm text-amber-200"
    >
      {error}
    </div>
  ) : null;

  if (vista === "talo" && taloUrl) {
    return (
      <div className="space-y-4">
        {alerta}
        <div className="rounded-xl border border-amber-700 bg-amber-900/30 p-4 text-sm text-amber-200">
          Se generó tu enlace de pago. Completá el pago en Talo y el estado del pedido se actualiza
          solo cuando se confirme.
        </div>
        <a
          href={taloUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="portal-action portal-action-primary w-full"
        >
          Ir a Talo Pay →
        </a>
        <button
          type="button"
          onClick={() => setVista("opciones")}
          className="min-h-[44px] w-full py-2 text-sm text-slate-400 hover:text-slate-200"
        >
          ← Volver a las opciones de pago
        </button>
      </div>
    );
  }

  if (vista === "confirmar-mp") {
    return (
      <div className="space-y-5">
        {alerta}
        <div className="rounded-xl bg-slate-700/40 p-4 text-center">
          <p className="text-base text-slate-200">Vas a pagar</p>
          <p className="text-3xl font-bold text-white">{importeStr}</p>
          <p className="mt-1 text-sm text-slate-300">Pedido #{numero}</p>
        </div>
        <p className="text-center text-base text-slate-200">
          Te vamos a llevar a Mercado Pago para completar el pago.
        </p>
        <button
          type="button"
          onClick={conMercadoPago}
          disabled={isPending}
          className="min-h-[60px] w-full rounded-xl bg-[#009ee3] px-5 py-4 text-lg font-bold text-white transition-colors hover:bg-[#0082c0] disabled:opacity-60"
        >
          {isPending ? "Conectando…" : "Sí, ir a pagar"}
        </button>
        <button
          type="button"
          onClick={() => setVista("opciones")}
          disabled={isPending}
          className="portal-action w-full"
        >
          Volver
        </button>
      </div>
    );
  }

  if (vista === "transferencia") {
    if (transferenciaAvisada) {
      return (
        <div className="space-y-4 text-center">
          <p className="text-lg font-semibold text-white">
            ¡Gracias! Ya sabemos que vas a transferir.
          </p>
          <p className="text-sm text-slate-300">
            Te guardamos la mercadería mientras verificamos el pago en nuestra cuenta. En cuanto lo
            confirmemos vas a ver el pedido como pagado.
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-5">
        {alerta}
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-orange-400">
            Paso 1 — Anotá tu código de pago
          </p>
          <CampoCopia etiqueta="Tu código de referencia" valor={refCode} grande />
        </div>

        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-orange-400">
            Paso 2 — Hacé la transferencia
          </p>
          <div className="space-y-2">
            <CampoCopia etiqueta="CVU" valor={cvu || CVU_FALLBACK} hideCopy={!cvu} />
            <CampoCopia etiqueta="Alias" valor={alias || CVU_FALLBACK} hideCopy={!alias} />
            <div className="rounded-xl border border-slate-600 bg-slate-700/50 p-4">
              <p className="mb-1 text-xs font-medium text-slate-300">Importe exacto a transferir</p>
              <p className="text-2xl font-bold text-white">{importeStr}</p>
            </div>
          </div>
        </div>

        <div className="space-y-1 rounded-xl border border-amber-700 bg-amber-900/30 p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-orange-400">
            Paso 3 — Muy importante
          </p>
          <p className="text-sm text-amber-100">
            En el campo "Concepto" o "Referencia" de tu banco escribí tu código:{" "}
            <strong className="font-mono text-white">{refCode}</strong>
          </p>
          <p className="mt-1 text-xs text-amber-200">
            Es lo que nos permite identificar tu pago entre los de todos los clientes. Sin el
            código, la confirmación puede demorar.
          </p>
        </div>

        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-orange-400">
            Paso 4 — Avisanos cuando termines
          </p>
          <button
            type="button"
            onClick={yaTransferi}
            disabled={isPending}
            className="min-h-[64px] w-full rounded-xl bg-green-700 px-5 py-4 text-lg font-bold text-white transition-colors hover:bg-green-600 disabled:opacity-60"
          >
            {isPending ? "Registrando aviso…" : "✓ Ya hice la transferencia"}
          </button>
          <p className="mt-2 text-center text-sm text-slate-300">
            Tocá este botón después de completar la transferencia en tu banco.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setVista("opciones")}
          className="min-h-[44px] w-full py-2 text-sm text-slate-400 hover:text-slate-200"
        >
          ← Volver a las opciones de pago
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {alerta}
      <button
        type="button"
        onClick={() => setVista("confirmar-mp")}
        disabled={isPending}
        className="min-h-[60px] w-full rounded-xl bg-[#009ee3] px-5 py-4 text-lg font-bold text-white transition-colors hover:bg-[#0082c0] disabled:opacity-60"
      >
        Pagar con Mercado Pago
      </button>

      <button
        type="button"
        onClick={() => setVista("transferencia")}
        disabled={isPending}
        className="min-h-[60px] w-full rounded-xl bg-slate-700 px-5 py-4 text-lg font-bold text-white transition-colors hover:bg-slate-600 disabled:opacity-60"
      >
        Transferencia bancaria (CBU/CVU)
      </button>

      <button
        type="button"
        onClick={conTalo}
        disabled={isPending}
        className="min-h-[56px] w-full rounded-xl bg-slate-700 px-5 py-4 text-base font-semibold text-white transition-colors hover:bg-slate-600 disabled:opacity-60"
      >
        {isPending ? "Generando enlace…" : "Pagar con cripto (Talo)"}
      </button>
    </div>
  );
}
