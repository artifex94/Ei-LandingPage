/**
 * Adaptador del módulo MONITOREO (MultiMonitor Web / Monitoreo Web Remoto).
 *
 * Funcionalidades cubiertas (solo lectura):
 *   - fetchEventosHistoricoMM  → últimos eventos recibidos (grilla del multimonitor)
 *   - fetchEventosPendientes   → cola de alarmas SIN ATENDER (se vacía al procesarlas)
 *   - fetchCodigosAlarma       → catálogo código → descripción/prioridad/tipo
 *
 * Shapes verificados con datos reales el 2026-06-10. OJO: los campos del
 * histórico y de pendientes difieren en mayúsculas (rec_iPrioridad vs
 * rec_iprioridad, rec_isoFechaHora vs rec_isofechahora).
 */

import {
  readConfig,
  restGet,
  restGetTodo,
  s,
  num,
  refCuenta,
  TAMANIO_PAGINA_DEFAULT,
  MAX_PAGINAS_DEFAULT,
  type RespuestaSoftguard,
} from "./core";
import { parseFechaSoftguard } from "@/lib/fecha-ar";

// ── Tipos crudos (campos reales del modelo ExtJS) ────────────────────────────────

interface RawCodigoAlarma {
  cod_ccodigo: string; cod_cdescripcion: string; cod_nprioridad: string;
  cod_ntipo: string; cod_nMultiMonitor: string;
}

interface RawEventoPendiente {
  rec_iid: number | string; rec_iidcuenta: number | string;
  cue_ncuenta: string; cue_cnombre: string; cue_ccalle?: string;
  cue_clocalidad?: string; cue_cprovincia?: string; cue_clinea?: string;
  rec_calarma: string; rec_czona?: string; zon_cdescripcion?: string;
  rec_iprioridad?: number | string; rec_isofechahora?: string; rec_tfechahora?: string;
  rec_ccontenido?: string; rec_cobservaciones?: string;
  rec_ioperador?: number | string; rec_nestado?: number | string;
}

interface RawEventoHistorico {
  rec_iid: number | string; rec_iidcuenta: number | string;
  cue_clinea?: string; cue_ncuenta: string; cue_cnombre: string;
  rec_calarma: string; rec_czona?: string; zon_cdescripcion?: string;
  rec_iPrioridad?: number | string; cod_nprioridad?: number | string;
  rec_isoFechaHora?: string; rec_tfechahora?: string;
  rec_cContenido?: string; rec_cObservaciones?: string;
  cod_cdescripcion?: string;
  rec_ioperador?: number | string; rec_nestado?: number | string;
}

// ── Salida normalizada (lista para mapear a EventoAlarma) ────────────────────────

export interface WebEvento {
  id_evento: string;
  iid_cuenta: number;
  softguard_ref: string;
  titular: string;
  fecha_evento: Date;
  codigo: string;            // rec_calarma (alfanumérico, ej. "V16")
  descripcion: string;       // del catálogo codigosalarmas, o rec_ccontenido
  zona: string | null;       // zon_cdescripcion || rec_czona (etiqueta para mostrar)
  zonaNumero: string | null; // rec_czona crudo (número), aparte del nombre — para "(3) patio"
  prioridad: number | null;
  operador_id: string | null;
  observacion: string | null;
  estado_raw: string | null;
}

/** Catálogo código → metadatos, tal como lo consumen los fetchers de eventos. */
export type CatalogoCodigos = Map<string, { descripcion: string; prioridad: number; tipo: number }>;

/**
 * Catálogo de códigos de alarma → mapa código → {descripcion, prioridad, tipo}.
 *
 * `tamanioPagina` conserva las 5000 filas históricas: el catálogo entero entra
 * en un request y la paginación solo aparece si la central lo hace crecer.
 * Un catálogo incompleto no pierde eventos, pero deja códigos sin descripción
 * legible (caen al `rec_ccontenido` crudo o al código pelado), así que el
 * metadato viaja igual.
 */
export async function fetchCodigosAlarma(tamanioPagina = 5000): Promise<RespuestaSoftguard<CatalogoCodigos>> {
  const c = readConfig();
  const lista = await restGetTodo<RawCodigoAlarma>(
    c, "/rest/search/codigosalarmas", {}, { tamanioPagina },
  );
  const datos: CatalogoCodigos = new Map();
  for (const r of lista.rows) {
    datos.set(s(r.cod_ccodigo), {
      descripcion: s(r.cod_cdescripcion),
      prioridad: num(r.cod_nprioridad) ?? 0,
      tipo: num(r.cod_ntipo) ?? 0,
    });
  }
  return { datos, total: lista.total, completo: lista.completo };
}

/**
 * Últimos eventos recibidos por la central (grilla del MultiMonitor Web).
 * Solo lectura: es la misma query GET que dispara la UI oficial, con
 * cod_nMultiMonitor=1 (códigos marcados para mostrarse en el multimonitor)
 * y orden por fecha de recepción descendente. La respuesta ya incluye la
 * descripción legible (cod_cdescripcion), sin necesidad del catálogo.
 *
 * ── Qué significa `completo` acá ─────────────────────────────────────────────
 * Esta es una consulta "los últimos N", NO un padrón: `total` es el tamaño del
 * histórico ENTERO de la central (decenas de miles de eventos), y que sea mayor
 * que `limit` es lo esperado, no un problema. Por eso `completo` responde a la
 * pregunta que sí importa: ¿la central entregó las `limit` filas que se le
 * pidieron (o todo el histórico, si es más chico)? Se pagina solo si la grilla
 * capea el `limit` server-side y hacen falta varias páginas para llegar a N.
 */
export async function fetchEventosHistoricoMM(limit = 50): Promise<RespuestaSoftguard<WebEvento[]>> {
  const c = readConfig();
  const pedidas = Math.max(1, Math.trunc(limit));
  const tamanioPagina = Math.min(pedidas, TAMANIO_PAGINA_DEFAULT);
  const lista = await restGetTodo<RawEventoHistorico>(c, "/Rest/Search/ReporteHistoricoMM", {
    cod_nMultiMonitor: 1,
    Origenes: "", Estados: "", Tipos: "", short: 1,
    cue_clinea: "", Prioridad: "", cue_ncuenta: "",
    Operador: "", OperadorNot: "",
    Mostrar: pedidas,
    FechaDesde: "", FechaHasta: "", cod_cgrupoExcluir: "",
    extramonth: "false",
    sort: '[{"property":"r.rec_tfechahora","direction":"DESC"}]',
  }, { tamanioPagina, maxPaginas: Math.ceil(pedidas / tamanioPagina) });

  // Nunca más de las pedidas: la última página puede pasarse de N.
  const filas = lista.rows.slice(0, pedidas);
  const datos = filas.map((r) => {
    const codigo = s(r.rec_calarma);
    const fecha = r.rec_isoFechaHora || r.rec_tfechahora || "";
    return {
      id_evento:     s(r.rec_iid),
      iid_cuenta:    num(r.rec_iidcuenta) ?? 0,
      softguard_ref: refCuenta(r.cue_clinea, r.cue_ncuenta),
      titular:       s(r.cue_cnombre),
      fecha_evento:  fecha ? parseFechaSoftguard(fecha) : new Date(),
      codigo,
      descripcion:   s(r.cod_cdescripcion) || s(r.rec_cContenido) || codigo,
      // Nombre de zona (zon_cdescripcion) si la cuenta la tiene nombrada; si no, el número.
      zona:          s(r.zon_cdescripcion) || s(r.rec_czona) || null,
      zonaNumero:    s(r.rec_czona) || null,
      prioridad:     num(r.rec_iPrioridad) ?? num(r.cod_nprioridad),
      operador_id:   r.rec_ioperador != null ? s(r.rec_ioperador) : null,
      observacion:   s(r.rec_cObservaciones) || null,
      estado_raw:    r.rec_nestado != null ? s(r.rec_nestado) : null,
    };
  });
  return {
    datos,
    total: lista.total,
    completo: datos.length >= Math.min(pedidas, lista.total),
  };
}

/**
 * Cuántas alarmas hay SIN ATENDER en la central, sin traerse la cola.
 *
 * Mismo criterio que `fetchCuentasCount`: `restGet` con `limit: 1` porque el
 * dato sale del encabezado `total`. Para un KPI ("¿hay algo urgente?") drenar
 * la cola entera serían hasta 20 requests contra la central para devolver un
 * número que ya viene en la primera respuesta.
 */
export async function fetchEventosPendientesCount(): Promise<number> {
  const c = readConfig();
  const res = await restGet<unknown>(c, "/Rest/search/EventosPendientes", { page: 1, start: 0, limit: 1 });
  return res.total;
}

/**
 * Eventos pendientes (cola de alarmas SIN ATENDER del multimonitor — se vacía
 * cuando los operadores procesan). Para el feed de "eventos que van llegando"
 * usar fetchEventosHistoricoMM. Si se pasa el catálogo de códigos, completa
 * la descripción legible.
 *
 * ⚠ ES LA LISTA MÁS SENSIBLE DEL ACL: son alarmas que NADIE atendió todavía.
 * Por default la cola se DRENA ENTERA (a diferencia del histórico, que es "los
 * últimos N"): `tamanioPagina` es cuántas filas por request, no un tope de
 * eventos. Un `completo: false` significa que hay alarmas sin atender que el
 * portal no vio — el llamador TIENE QUE REPORTARLO (log, sonda o cartel),
 * nunca tragárselo. Esta función no loguea: el mismo dato desde un cron de 5
 * minutos y desde un poll de 10 segundos necesita tratamientos distintos.
 *
 * `maxPaginas` acota el drenaje para los llamadores que no pueden permitirse
 * una cascada de requests contra la central (el feed que se pollea lo fija en
 * 1). Bajarlo NO oculta nada: si la cola no entra, sale `completo: false`.
 */
export async function fetchEventosPendientes(
  catalogo?: CatalogoCodigos,
  tamanioPagina = 200,
  maxPaginas = MAX_PAGINAS_DEFAULT,
): Promise<RespuestaSoftguard<WebEvento[]>> {
  const c = readConfig();
  const lista = await restGetTodo<RawEventoPendiente>(
    c, "/Rest/search/EventosPendientes", {}, { tamanioPagina, maxPaginas },
  );
  const datos = lista.rows.map((r) => {
    const codigo = s(r.rec_calarma);
    const meta = catalogo?.get(codigo);
    const fecha = r.rec_isofechahora || r.rec_tfechahora || "";
    return {
      id_evento:     s(r.rec_iid),
      iid_cuenta:    num(r.rec_iidcuenta) ?? 0,
      softguard_ref: refCuenta(r.cue_clinea, r.cue_ncuenta),
      titular:       s(r.cue_cnombre),
      fecha_evento:  fecha ? parseFechaSoftguard(fecha) : new Date(),
      codigo,
      descripcion:   meta?.descripcion || s(r.rec_ccontenido) || codigo,
      zona:          s(r.zon_cdescripcion) || s(r.rec_czona) || null,
      zonaNumero:    s(r.rec_czona) || null,
      prioridad:     num(r.rec_iprioridad) ?? meta?.prioridad ?? null,
      operador_id:   r.rec_ioperador != null ? s(r.rec_ioperador) : null,
      observacion:   s(r.rec_cobservaciones) || null,
      estado_raw:    r.rec_nestado != null ? s(r.rec_nestado) : null,
    };
  });
  return { datos, total: lista.total, completo: lista.completo, motivo: lista.motivo };
}
