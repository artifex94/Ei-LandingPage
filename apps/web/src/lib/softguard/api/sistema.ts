/**
 * Adaptador de SISTEMA — salud de la sesión y catálogo de módulos de la suite.
 *
 * Funcionalidades cubiertas (solo lectura):
 *   - pingWebApi          → login + validez del token (/rest/token/IsValid)
 *   - fetchModulosDesktop → módulos del Desktop con disponibilidad (DesktopModules)
 */

import {
  readConfig,
  getSessionCookie,
  withTimeout,
  restGetTodo,
  s,
  num,
  type RespuestaSoftguard,
} from "./core";

interface RawDesktopModule {
  udm_idKey: number | string; udm_modulo: string;
  udm_disponible: number | string; udm_key_reference: string;
}

export interface ModuloSuite {
  id: number;
  nombre: string;      // ej. "Monitoreo Web Remoto", "CRM"
  disponible: boolean; // udm_disponible === "1"
  key: string;         // udm_key_reference, ej. "WebRemoto"
}

/** Ping real: login + token válido. Lanza si falla. */
export async function pingWebApi(): Promise<{ ok: boolean; status: number }> {
  const c = readConfig();
  const cookie = await getSessionCookie(c);
  const { signal, done } = withTimeout(c.timeoutMs);
  try {
    const res = await fetch(`${c.base}/rest/token/IsValid?_dc=${Date.now()}`, {
      headers: { Cookie: cookie, "X-Requested-With": "XMLHttpRequest" },
      signal,
    });
    const j = (await res.json()) as { Status?: number };
    return { ok: j.Status === 1, status: j.Status ?? 0 };
  } finally { done(); }
}

/**
 * Módulos del Desktop de la suite web y su disponibilidad para el usuario actual.
 *
 * Esta lista es un chequeo de permisos: un módulo que falta se lee como "el
 * usuario web no lo tiene". Si la lista viene cortada, esa lectura es falsa,
 * así que `completo` viaja hasta el panel de diagnóstico.
 */
export async function fetchModulosDesktop(tamanioPagina = 100): Promise<RespuestaSoftguard<ModuloSuite[]>> {
  const c = readConfig();
  const lista = await restGetTodo<RawDesktopModule>(
    c, "/Rest/Search/DesktopModules", {}, { tamanioPagina },
  );
  const datos = lista.rows.map((r) => ({
    id:         num(r.udm_idKey) ?? 0,
    nombre:     s(r.udm_modulo),
    disponible: s(r.udm_disponible) === "1",
    key:        s(r.udm_key_reference),
  }));
  return { datos, total: lista.total, completo: lista.completo };
}
