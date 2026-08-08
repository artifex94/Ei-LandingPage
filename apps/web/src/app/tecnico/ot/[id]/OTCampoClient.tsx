"use client";

import { useState, useTransition, useRef, useEffect } from "react";
import Link from "next/link";
import {
  cambiarEstadoOT, registrarGPS, subirFotosOT, guardarFirmaCliente,
  agregarMaterialOT, quitarMaterialOT,
} from "@/lib/actions/ot";
import { validarCantidadMaterial, aplicarPresetNota, calcularCostoTotalMateriales } from "@/lib/ot-materiales";
import type { EstadoOT } from "@/generated/prisma/client";

const TIPO_LABEL: Record<string, string> = {
  INSTALACION: "Instalación", CORRECTIVO: "Correctivo",
  PREVENTIVO: "Preventivo",   RETIRO: "Retiro",
};

const NOTA_PRESETS = [
  "Cliente ausente",
  "Batería reemplazada",
  "Falso contacto",
  "Se probó con el cliente",
  "Queda pendiente revisión",
];

const MOTIVO_NO_FIRMA_LABEL: Record<string, string> = {
  AUSENTE: "Cliente ausente",
  RECHAZO: "Cliente rechazó firmar",
  OTRO: "Otro motivo",
};

type OTData = {
  id: string; numero: number; tipo: string; descripcion: string;
  estado: string; fecha_visita: string | null; notas_admin: string | null;
  hora_salida: string | null; hora_llegada: string | null; hora_fin: string | null;
  conformidad_firmada: boolean; firma_cliente_url: string | null; fotos: string[];
  clienteNombre: string; clienteTelefono: string | null; direccion: string | null;
  motivo_no_firma?: string | null;
};

type MaterialCatalogoItem = { id: string; nombre: string; unidad: string };
type MaterialUsadoItem = {
  id: string; material_id: string; nombre: string; unidad: string;
  cantidad: number; costo_unitario: number | null;
};

export function OTCampoClient({
  ot: otInicial,
  catalogo = [],
  materialesInicial = [],
}: {
  ot: OTData;
  catalogo?: MaterialCatalogoItem[];
  materialesInicial?: MaterialUsadoItem[];
}) {
  const [ot, setOt] = useState(otInicial);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [firmando, setFirmando] = useState(false);
  const [notasTecnico, setNotasTecnico] = useState("");
  const [kmFinal, setKmFinal] = useState("");

  // Materiales del catálogo — Fase 9
  const [materiales, setMateriales] = useState<MaterialUsadoItem[]>(materialesInicial);
  const [busquedaMaterial, setBusquedaMaterial] = useState("");
  const [cantidadesPendientes, setCantidadesPendientes] = useState<Record<string, string>>({});
  const [materialPending, setMaterialPending] = useState<string | null>(null);
  /** Corrigiendo los materiales de una OT YA cerrada (ver más abajo). */
  const [corrigiendo, setCorrigiendo] = useState(false);

  // Cliente ausente / rechazó firmar — Fase 9
  const [clienteAusente, setClienteAusente] = useState(false);
  const [motivoTipo, setMotivoTipo] = useState<"AUSENTE" | "RECHAZO" | "OTRO">("AUSENTE");
  const [motivoTexto, setMotivoTexto] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dibujando = useRef(false);

  // Ajustar dimensiones del canvas al tamaño CSS real cuando se muestra
  useEffect(() => {
    if (!firmando) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width  = width  * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
  }, [firmando]);

  // GPS helper
  function obtenerGPS(): Promise<{ lat: number; lng: number }> {
    return new Promise((res, rej) =>
      navigator.geolocation.getCurrentPosition(
        (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
        (e) => rej(new Error(`GPS no disponible: ${e.message}`)),
        { enableHighAccuracy: true, timeout: 10000 }
      )
    );
  }

  function avanzarEstado(nuevoEstado: EstadoOT) {
    setError(null);

    // Sin firma y "cliente ausente / rechazó" tildado: el motivo es obligatorio.
    let motivoNoFirma: string | undefined;
    if (nuevoEstado === "COMPLETADA" && clienteAusente && !ot.firma_cliente_url) {
      if (motivoTipo === "OTRO" && !motivoTexto.trim()) {
        setError("Contá brevemente el motivo por el que no se pudo firmar.");
        return;
      }
      const detalle = motivoTexto.trim();
      motivoNoFirma = detalle
        ? `${MOTIVO_NO_FIRMA_LABEL[motivoTipo]}: ${detalle}`
        : MOTIVO_NO_FIRMA_LABEL[motivoTipo];
    }

    startTransition(async () => {
      try {
        // Capturar GPS antes de cambiar estado si aplica
        if (nuevoEstado === "EN_RUTA" || nuevoEstado === "EN_SITIO" || nuevoEstado === "COMPLETADA") {
          try {
            const { lat, lng } = await obtenerGPS();
            const tipo =
              nuevoEstado === "EN_RUTA"    ? "salida" :
              nuevoEstado === "EN_SITIO"   ? "checkin" : "checkout";
            await registrarGPS(ot.id, tipo, lat, lng);
          } catch {
            // GPS es best-effort — no bloquear el flujo
          }
        }

        await cambiarEstadoOT(ot.id, nuevoEstado, {
          notas_tecnico: notasTecnico || undefined,
          km_final: kmFinal ? parseInt(kmFinal, 10) : undefined,
          motivo_no_firma: motivoNoFirma,
        });

        setOt((prev) => ({
          ...prev,
          estado: nuevoEstado,
          motivo_no_firma: motivoNoFirma ?? prev.motivo_no_firma,
          hora_salida:   nuevoEstado === "EN_RUTA"    ? new Date().toISOString() : prev.hora_salida,
          hora_llegada:  nuevoEstado === "EN_SITIO"   ? new Date().toISOString() : prev.hora_llegada,
          hora_fin:      nuevoEstado === "COMPLETADA" ? new Date().toISOString() : prev.hora_fin,
        }));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Error desconocido");
      }
    });
  }

  function handleFotos(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const fd = new FormData();
    Array.from(files).forEach((f) => fd.append("fotos", f));
    startTransition(async () => {
      try {
        const nuevas = await subirFotosOT(ot.id, fd);
        setOt((prev) => ({ ...prev, fotos: [...prev.fotos, ...nuevas] }));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Error subiendo fotos");
      }
    });
    e.target.value = "";
  }

  // Materiales del catálogo — Fase 9
  function cantidadPendiente(materialId: string, unidad: string): string {
    return cantidadesPendientes[materialId] ?? (unidad.toLowerCase() === "metros" ? "1" : "1");
  }

  function ajustarCantidadPendiente(materialId: string, unidad: string, delta: number) {
    const actual = parseFloat(cantidadPendiente(materialId, unidad)) || 0;
    const paso = unidad.toLowerCase() === "metros" ? 0.5 : 1;
    const nueva = Math.max(paso, actual + delta * paso);
    setCantidadesPendientes((prev) => ({ ...prev, [materialId]: String(nueva) }));
  }

  function handleAgregarMaterial(item: MaterialCatalogoItem) {
    const cantidad = parseFloat(cantidadPendiente(item.id, item.unidad));
    const validacion = validarCantidadMaterial(cantidad, item.unidad);
    if (!validacion.valido) {
      setError(validacion.error ?? "Cantidad inválida.");
      return;
    }
    setError(null);
    setMaterialPending(item.id);
    startTransition(async () => {
      try {
        const registro = await agregarMaterialOT(ot.id, item.id, cantidad);
        setMateriales((prev) => [
          ...prev,
          {
            id: registro.id,
            material_id: item.id,
            nombre: item.nombre,
            unidad: item.unidad,
            cantidad: Number(registro.cantidad),
            costo_unitario: registro.costo_unitario !== null ? Number(registro.costo_unitario) : null,
          },
        ]);
        setCantidadesPendientes((prev) => ({ ...prev, [item.id]: "1" }));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Error agregando material");
      } finally {
        setMaterialPending(null);
      }
    });
  }

  function handleQuitarMaterial(id: string) {
    setMaterialPending(id);
    startTransition(async () => {
      try {
        await quitarMaterialOT(id);
        setMateriales((prev) => prev.filter((m) => m.id !== id));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Error quitando material");
      } finally {
        setMaterialPending(null);
      }
    });
  }

  function agregarPresetNota(preset: string) {
    setNotasTecnico((prev) => aplicarPresetNota(prev, preset));
  }

  const materialesFiltrados = catalogo.filter((m) =>
    m.nombre.toLowerCase().includes(busquedaMaterial.trim().toLowerCase())
  );
  const costoTotalMateriales = calcularCostoTotalMateriales(
    materiales.map((m) => ({ cantidad: m.cantidad, costo_unitario: m.costo_unitario }))
  );

  // Canvas firma
  function iniciarTrazo(e: React.PointerEvent<HTMLCanvasElement>) {
    dibujando.current = true;
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d")!;
    ctx.beginPath();
    ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
  }

  function trazar(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!dibujando.current) return;
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d")!;
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#1e293b";
    ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
    ctx.stroke();
  }

  function finTrazo() { dibujando.current = false; }

  function limpiarFirma() {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  function confirmarFirma() {
    const canvas = canvasRef.current!;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    if (!data.some((v) => v !== 0)) {
      setError("Dibujá la firma antes de confirmar.");
      return;
    }
    setError(null);
    const dataUrl = canvas.toDataURL("image/png");
    startTransition(async () => {
      try {
        const url = await guardarFirmaCliente(ot.id, dataUrl);
        setOt((prev) => ({ ...prev, firma_cliente_url: url, conformidad_firmada: true }));
        setFirmando(false);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Error guardando firma");
      }
    });
  }

  const completada = ot.estado === "COMPLETADA" || ot.estado === "CANCELADA";

  /*
    Corregir los materiales DESPUÉS de cerrar la orden está permitido a
    propósito (ver la cabecera de `agregarMaterialOT` en src/lib/actions/ot.ts):
    el técnico se olvidó una línea, o cargó una de más, y se da cuenta al minuto
    de cerrar. El servidor lo soporta y vuelve a conciliar el depósito, pero la
    pantalla escondía los dos controles justo en ese estado — así que la única
    salida era llamar a la oficina para que hiciera un ajuste de stock a mano,
    que es exactamente el ida y vuelta que el permiso vino a evitar.

    Detrás de un botón y no siempre a la vista: en una orden cerrada, tocar
    materiales es una CORRECCIÓN, no la carga del día. Y sólo en COMPLETADA —
    una orden CANCELADA no registró consumo que corregir.
  */
  const puedeCorregirMateriales = ot.estado === "COMPLETADA";
  const editaMateriales = ot.estado === "EN_SITIO" || (puedeCorregirMateriales && corrigiendo);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-start gap-3">
        <Link href="/tecnico" className="text-slate-400 hover:text-white mt-1">←</Link>
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-slate-500">#{String(ot.numero).padStart(4, "0")}</span>
            <span className="text-xs text-slate-400 bg-slate-700 px-2 py-0.5 rounded">{TIPO_LABEL[ot.tipo]}</span>
          </div>
          <h1 className="text-lg font-bold text-white mt-0.5">{ot.clienteNombre}</h1>
          {ot.direccion && <p className="text-xs text-slate-400">{ot.direccion}</p>}
          {ot.clienteTelefono && (
            <a href={`https://wa.me/549${ot.clienteTelefono.replace(/\D/g, "")}`}
               target="_blank" rel="noopener noreferrer"
               className="text-xs text-emerald-400">WhatsApp ↗</a>
          )}
        </div>
      </div>

      {/* Descripción */}
      <div className="rounded-xl bg-slate-800 border border-slate-700 p-4">
        <p className="text-xs text-slate-500 mb-1">Trabajo a realizar</p>
        <p className="text-sm text-white">{ot.descripcion}</p>
        {ot.notas_admin && (
          <p className="text-xs text-amber-400 mt-2 border-t border-slate-700 pt-2">
            Nota: {ot.notas_admin}
          </p>
        )}
      </div>

      {/* Tiempos */}
      {(ot.hora_salida || ot.hora_llegada || ot.hora_fin) && (
        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            { label: "Salida",  val: ot.hora_salida },
            { label: "Llegada", val: ot.hora_llegada },
            { label: "Fin",     val: ot.hora_fin },
          ].map(({ label, val }) => (
            <div key={label} className={`rounded-lg p-3 ${val ? "bg-slate-800 border border-slate-700" : "bg-slate-800/30 border border-slate-800"}`}>
              <p className="text-xs text-slate-500">{label}</p>
              <p className={`text-sm font-bold ${val ? "text-white" : "text-slate-700"}`}>
                {val ? new Date(val).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" }) : "—"}
              </p>
            </div>
          ))}
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-400 bg-red-400/10 rounded-lg px-3 py-2">{error}</p>
      )}

      {/* Botones de avance */}
      {!completada && (
        <div className="space-y-3">
          {ot.estado === "ASIGNADA" && (
            <button onClick={() => avanzarEstado("EN_RUTA")} disabled={pending}
              className="w-full py-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-lg disabled:opacity-50 transition-colors">
              🚗 Salir hacia el cliente
            </button>
          )}

          {ot.estado === "EN_RUTA" && (
            <button onClick={() => avanzarEstado("EN_SITIO")} disabled={pending}
              className="w-full py-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-lg disabled:opacity-50 transition-colors">
              📍 Llegué al sitio
            </button>
          )}

          {ot.estado === "EN_SITIO" && (
            <div className="space-y-3">
              <div>
                <label htmlFor="notas-tec" className="block text-xs text-slate-400 mb-1">Notas del trabajo (opcional)</label>
                <div className="flex flex-wrap gap-2 mb-2">
                  {NOTA_PRESETS.map((preset) => (
                    <button key={preset} type="button" onClick={() => agregarPresetNota(preset)}
                      className="min-h-[36px] px-3 rounded-full border border-slate-600 text-slate-300 text-xs hover:bg-slate-700 active:bg-slate-600 transition-colors">
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea id="notas-tec" value={notasTecnico} onChange={(e) => setNotasTecnico(e.target.value)}
                  rows={3} placeholder="Materiales usados, observaciones…"
                  className="w-full rounded-lg border border-slate-600 bg-slate-800 text-white px-3 py-2 text-sm resize-none focus:outline-none focus:outline-2 focus:outline-orange-500" />
              </div>
              <div>
                <label htmlFor="km-final" className="block text-xs text-slate-400 mb-1">Km del vehículo al regresar (opcional)</label>
                <input id="km-final" type="number" value={kmFinal} onChange={(e) => setKmFinal(e.target.value)}
                  placeholder="Ej: 80450"
                  className="w-full rounded-lg border border-slate-600 bg-slate-800 text-white px-3 py-2 text-sm focus:outline-none focus:outline-2 focus:outline-orange-500" />
              </div>
              <button onClick={() => avanzarEstado("COMPLETADA")} disabled={pending}
                className="w-full py-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-lg disabled:opacity-50 transition-colors">
                ✓ Completar OT
              </button>
            </div>
          )}
        </div>
      )}

      {completada && ot.estado === "COMPLETADA" && (
        <div className="rounded-xl bg-emerald-900/30 border border-emerald-700 p-4 text-center">
          <p className="text-emerald-400 font-bold">OT completada</p>
          {ot.hora_fin && (
            <p className="text-xs text-emerald-600 mt-1">
              {new Date(ot.hora_fin).toLocaleString("es-AR")}
            </p>
          )}
        </div>
      )}

      {/* Materiales */}
      {(ot.estado === "EN_SITIO" || completada) && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-slate-300">Materiales ({materiales.length})</p>
            {materiales.length > 0 && (
              <p className="text-xs text-slate-500">Total: ${costoTotalMateriales.toLocaleString("es-AR")}</p>
            )}
          </div>

          {puedeCorregirMateriales && !corrigiendo && (
            <button type="button" onClick={() => { setError(null); setCorrigiendo(true); }}
              className="w-full min-h-[44px] rounded-lg border border-slate-600 text-slate-300 text-sm hover:bg-slate-700 active:bg-slate-600 transition-colors">
              Corregir materiales
            </button>
          )}

          {puedeCorregirMateriales && corrigiendo && (
            <div className="rounded-lg border border-amber-700/60 bg-amber-900/20 px-3 py-2 space-y-2">
              <p className="text-xs text-amber-100">
                La orden ya está cerrada: cada material que agregues o quites vuelve a ajustar el
                depósito solo. Usalo para corregir lo que cargaste, no para sumar un trabajo nuevo.
              </p>
              <button type="button" onClick={() => setCorrigiendo(false)}
                className="min-h-[36px] px-3 rounded-lg border border-amber-700 text-amber-200 text-xs hover:bg-amber-900/40">
                Listo, terminé de corregir
              </button>
            </div>
          )}

          {editaMateriales && catalogo.length === 0 && (
            <p className="text-xs text-slate-500 bg-slate-800/50 rounded-lg px-3 py-2">
              Catálogo no disponible todavía — anotá los materiales en las notas del trabajo.
            </p>
          )}

          {editaMateriales && catalogo.length > 0 && (
            <div className="rounded-xl bg-slate-800 border border-slate-700 p-3 space-y-2">
              <input type="search" value={busquedaMaterial} onChange={(e) => setBusquedaMaterial(e.target.value)}
                placeholder="Buscar material…" aria-label="Buscar material en el catálogo"
                className="w-full rounded-lg border border-slate-600 bg-slate-900 text-white px-3 py-2 text-sm focus:outline-none focus:outline-2 focus:outline-orange-500" />
              <div className="max-h-56 overflow-y-auto space-y-2">
                {materialesFiltrados.length === 0 && (
                  <p className="text-xs text-slate-500 py-2 text-center">Sin resultados.</p>
                )}
                {materialesFiltrados.map((item) => {
                  const cantidadActual = cantidadPendiente(item.id, item.unidad);
                  return (
                    <div key={item.id} className="flex items-center gap-2 bg-slate-900 rounded-lg px-2 py-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-white truncate">{item.nombre}</p>
                        <p className="text-xs text-slate-500">{item.unidad}</p>
                      </div>
                      <button type="button" onClick={() => ajustarCantidadPendiente(item.id, item.unidad, -1)}
                        aria-label={`Restar cantidad de ${item.nombre}`}
                        className="w-9 h-9 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-lg leading-none">−</button>
                      <span className="w-10 text-center text-sm text-white tabular-nums">{cantidadActual}</span>
                      <button type="button" onClick={() => ajustarCantidadPendiente(item.id, item.unidad, 1)}
                        aria-label={`Sumar cantidad de ${item.nombre}`}
                        className="w-9 h-9 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-lg leading-none">+</button>
                      <button type="button" onClick={() => handleAgregarMaterial(item)}
                        disabled={materialPending === item.id}
                        className="px-3 h-9 rounded-lg bg-orange-600 hover:bg-orange-500 text-white text-xs font-medium disabled:opacity-50">
                        Agregar
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {materiales.length > 0 && (
            <ul className="space-y-1.5">
              {materiales.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-800 border border-slate-700 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm text-white truncate">{m.nombre}</p>
                    <p className="text-xs text-slate-500">
                      {m.cantidad} {m.unidad}
                      {m.costo_unitario !== null && ` — $${(m.cantidad * m.costo_unitario).toLocaleString("es-AR")}`}
                    </p>
                  </div>
                  {editaMateriales && (
                    <button type="button" onClick={() => handleQuitarMaterial(m.id)}
                      disabled={materialPending === m.id}
                      aria-label={`Quitar ${m.nombre}`}
                      className="min-h-[36px] px-3 rounded-lg border border-red-800 text-red-400 text-xs hover:bg-red-900/30 disabled:opacity-50">
                      Quitar
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Fotos */}
      {(ot.estado === "EN_SITIO" || completada) && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-slate-300">Fotos ({ot.fotos.length})</p>
            {!completada && (
              <label className="cursor-pointer px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-xs transition-colors">
                {pending ? "Subiendo fotos…" : "+ Agregar fotos"}
                <input type="file" accept="image/*" multiple capture="environment"
                  className="sr-only" onChange={handleFotos} disabled={pending} />
              </label>
            )}
          </div>
          {ot.fotos.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {ot.fotos.map((url, i) => (
                <a key={i} href={url} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt={`Foto ${i + 1}`}
                    className="rounded-lg object-cover aspect-square w-full" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Firma del cliente */}
      {(ot.estado === "EN_SITIO" || completada) && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-slate-300">Firma del cliente</p>

          {ot.firma_cliente_url ? (
            <div className="rounded-xl bg-white p-3">
              <div className="h-24 flex items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ot.firma_cliente_url} alt="Firma del cliente" className="max-h-24 mx-auto" />
              </div>
              <p className="text-xs text-center text-emerald-600 mt-1">Conformidad firmada</p>
            </div>
          ) : firmando ? (
            <div className="space-y-2">
              <div className="rounded-xl border-2 border-slate-600 bg-white overflow-hidden touch-none">
                <canvas
                  ref={canvasRef}
                  className="w-full h-40 block"
                  style={{ touchAction: "none" }}
                  onPointerDown={iniciarTrazo}
                  onPointerMove={trazar}
                  onPointerUp={finTrazo}
                />
              </div>
              <div className="flex gap-2">
                <button onClick={limpiarFirma}
                  className="flex-1 py-2 min-h-[44px] rounded-lg border border-slate-600 text-slate-300 text-sm hover:bg-slate-700 transition-colors">
                  Limpiar
                </button>
                <button onClick={confirmarFirma} disabled={pending}
                  className="flex-1 py-2 min-h-[44px] rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium disabled:opacity-50 transition-colors">
                  {pending ? "Guardando…" : "Confirmar firma"}
                </button>
              </div>
              <p className="text-xs text-slate-500 text-center">El cliente firma con el dedo en la pantalla</p>
            </div>
          ) : !completada ? (
            <button onClick={() => setFirmando(true)}
              className="w-full py-3 rounded-xl border-2 border-dashed border-slate-600 text-slate-400 hover:border-slate-500 hover:text-slate-300 text-sm transition-colors">
              ✍ Tomar firma del cliente
            </button>
          ) : (
            <div className="text-xs text-slate-500">
              <p>Sin firma registrada</p>
              {ot.motivo_no_firma && <p className="text-amber-400 mt-1">Motivo: {ot.motivo_no_firma}</p>}
            </div>
          )}

          {/* Cliente ausente / rechazó firmar — habilita completar sin firma con motivo */}
          {!completada && !ot.firma_cliente_url && (
            <div className="rounded-xl bg-slate-800 border border-slate-700 p-3 space-y-2">
              <label className="flex items-center gap-2 min-h-[44px] cursor-pointer">
                <input type="checkbox" checked={clienteAusente}
                  onChange={(e) => setClienteAusente(e.target.checked)}
                  className="w-5 h-5 rounded border-slate-600 bg-slate-900 accent-orange-500" />
                <span className="text-sm text-slate-300">Cliente ausente / rechazó firmar</span>
              </label>
              {clienteAusente && (
                <div className="space-y-2 pl-1">
                  <select value={motivoTipo} onChange={(e) => setMotivoTipo(e.target.value as typeof motivoTipo)}
                    aria-label="Motivo por el que no se pudo firmar"
                    className="w-full rounded-lg border border-slate-600 bg-slate-900 text-white px-3 py-2 text-sm focus:outline-none focus:outline-2 focus:outline-orange-500">
                    <option value="AUSENTE">Cliente ausente</option>
                    <option value="RECHAZO">Cliente rechazó firmar</option>
                    <option value="OTRO">Otro motivo</option>
                  </select>
                  <input type="text" value={motivoTexto} onChange={(e) => setMotivoTexto(e.target.value)}
                    placeholder={motivoTipo === "OTRO" ? "Contá qué pasó (obligatorio)" : "Detalle adicional (opcional)"}
                    className="w-full rounded-lg border border-slate-600 bg-slate-900 text-white px-3 py-2 text-sm focus:outline-none focus:outline-2 focus:outline-orange-500" />
                  <p className="text-xs text-slate-500">Vas a poder completar la OT sin firma con este motivo.</p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
