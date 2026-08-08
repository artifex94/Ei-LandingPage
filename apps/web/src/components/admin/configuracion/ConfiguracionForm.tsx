"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { actualizarTarifa } from "@/lib/actions/configuracion";
import { siteConfig } from "@/config/site";

export function ConfiguracionForm({ tarifaActual }: { tarifaActual: number }) {
  const [pending, startTransition] = useTransition();
  const [ok, setOk] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(fd: FormData) {
    setOk(false);
    setError(null);
    startTransition(async () => {
      const res = await actualizarTarifa(fd);
      if (res?.error) { setError(res.error); return; }
      setOk(true);
    });
  }

  return (
    <div className="space-y-6">
      {/* Datos fiscales — solo lectura por ahora */}
      <section className="rounded-xl border border-slate-700 bg-slate-800/50 p-5 space-y-3">
        <h2 className="text-sm font-bold text-white uppercase tracking-wider">Datos del emisor</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <p className="text-xs text-slate-400 mb-0.5">Razón social</p>
            <p className="text-white">{siteConfig.fiscal.razonSocial}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400 mb-0.5">CUIT</p>
            <p className="text-white">{siteConfig.fiscal.cuitDisplay}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400 mb-0.5">Condición IVA</p>
            <p className="text-white">{siteConfig.fiscal.condicionIva}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400 mb-0.5">Domicilio fiscal</p>
            <p className="text-white">{siteConfig.address.full}</p>
          </div>
        </div>
        <p className="text-xs text-slate-400">Para modificar los datos fiscales, actualizá <code>src/config/site.ts</code>.</p>
      </section>

      {/* Tarifa estándar */}
      <section className="rounded-xl border border-slate-700 bg-slate-800/50 p-5 space-y-4">
        <h2 className="text-sm font-bold text-white uppercase tracking-wider">Tarifa estándar mensual</h2>
        <p className="text-xs text-slate-400">
          Es el precio del <strong className="text-slate-200">abono base</strong> del catálogo:
          editarlo cambia lo que van a pagar todas las cuentas que no tengan un precio propio, desde
          el cierre mensual siguiente. Las cuentas con precio propio no se tocan.
        </p>
        <p className="text-xs text-slate-400">
          Al guardar se escribe el historial de tarifas y, con la misma fecha, un escalón nuevo del
          abono base — así la pantalla y el cobro nunca dicen números distintos. Para programar una
          suba a futuro o ver el historial completo, entrá a{" "}
          <Link
            href="/admin/servicios"
            className="text-orange-400 underline underline-offset-2 transition-colors hover:text-orange-300"
          >
            Servicios
          </Link>
          .
        </p>

        <form action={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1.5">
              Monto actual: ${tarifaActual.toLocaleString("es-AR")}
            </label>
            <div className="flex items-center gap-2">
              <span className="text-slate-400 text-sm">$</span>
              <input
                name="monto"
                type="number"
                min="1"
                step="1"
                defaultValue={tarifaActual}
                required
                className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:outline-2 focus:outline-orange-500"
              />
            </div>
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-400 bg-red-400/10 rounded-lg px-3 py-2">{error}</p>
          )}
          {ok && (
            <p className="text-sm text-emerald-400">Tarifa actualizada correctamente.</p>
          )}

          <button
            type="submit"
            disabled={pending}
            className="text-sm font-semibold bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-slate-900 px-5 py-2.5 rounded-lg transition-colors"
          >
            {pending ? "Guardando…" : "Actualizar tarifa"}
          </button>
        </form>
      </section>

      {/* Variables de entorno — referencia */}
      <section className="rounded-xl border border-slate-700 bg-slate-800/50 p-5 space-y-3">
        <h2 className="text-sm font-bold text-white uppercase tracking-wider">Variables de entorno</h2>
        <div className="space-y-2 text-xs font-mono">
          {[
            { key: "SOFTGUARD_API_BASE",      label: "SoftGuard API base (:8080)" },
            { key: "SOFTGUARD_API_USER",      label: "SoftGuard API user" },
            { key: "SOFTGUARD_EMBED_SECRET",  label: "Embed Secret (rotable)" },
            { key: "TWILIO_ACCOUNT_SID",      label: "Twilio SID" },
            { key: "TWILIO_PHONE_NUMBER",     label: "Twilio número" },
          ].map(({ key, label }) => (
            <div key={key} className="flex items-center justify-between">
              <span className="text-slate-400">{label}</span>
              <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                process.env[key] ? "bg-emerald-500/20 text-emerald-300" : "bg-red-500/20 text-red-400"
              }`}>
                {process.env[key] ? "configurado" : "no configurado"}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
