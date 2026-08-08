/**
 * Lector del "Reporte de Cuentas" que se descarga de SoftGuard.
 *
 * Vivía adentro de `src/app/admin/higienizar/actions.ts` y se movió acá cuando
 * la conciliación del padrón necesitó leer el MISMO archivo: un módulo
 * `"use server"` sólo puede exportar funciones asíncronas, así que sus helpers
 * eran inalcanzables desde afuera y el único camino era copiarlos. Dos parsers
 * del mismo archivo es la forma más barata de que dos pantallas discrepen sobre
 * qué cuentas existen.
 *
 * EL ARCHIVO NO SIEMPRE ES UN .XLS DE VERDAD. SoftGuard lo genera muchas veces
 * como una tabla HTML con extensión .xls (arranca con `/***` o con un DOCTYPE):
 * `parsearFilasXLS` detecta el caso y lo parsea como HTML en vez de tirarle la
 * librería de planillas encima.
 *
 * SIN `import "server-only"`: es código de Node (`xlsx`), así que no se importa
 * desde un componente de cliente, pero el marcador rompería a los scripts que
 * corren bajo tsx fuera del bundler. Mismo criterio que
 * `src/lib/padron/lectura-xlsx.ts`.
 */

import { read, utils } from "xlsx";
import type { CuentaSoftguard } from "@/lib/padron/faltantes";

/**
 * Cuentas de la central que NO son clientes y nunca se importan al portal.
 *
 * ESI-0000 es la cuenta de eventos de la receptora, _MP-0001 la interna de
 * Mercado Pago, ESI-999A la de pruebas y _SG-INTE la interna de SoftGuard.
 */
export const EXCLUSIONES_SOFTGUARD = new Set(["ESI-0000", "_MP-0001", "ESI-999A", "_SG-INTE"]);

/**
 * Encabezados de SoftGuard → campos internos.
 *
 * El archivo puede traer los encabezados exactos o con variaciones de espaciado
 * y acentos, por eso la clave se busca en minúsculas y sin espacios sobrantes.
 */
export const HEADER_MAP: Record<string, string> = {
  "dealer/cuenta": "softguard_ref",
  nombre: "nombre",
  "tipo de cuenta": "tipo_titular_raw",
  "provincia-estado": "provincia",
  localidad: "localidad",
  calle: "calle",
  "código postal": "codigo_postal",
  "codigo postal": "codigo_postal",
  teléfono: "telefono",
  telefono: "telefono",
  email: "email",
  "ubicacion de la cuenta": "gps",
};

/** Celda a texto: null y undefined valen cadena vacía, nunca "null". */
export function strVal(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code)))
    .replace(/&nbsp;/g, " ")
    .trim();
}

function parseHtmlTable(html: string): Record<string, string>[] {
  const headers = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => decodeHtmlEntities(m[1]));
  if (headers.length === 0) return [];

  const rows: Record<string, string>[] = [];
  for (const trMatch of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...trMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => decodeHtmlEntities(m[1]));
    if (cells.length === 0) continue;

    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = cells[i] ?? "";
    });
    rows.push(row);
  }
  return rows;
}

/** Filas crudas del archivo, con los encabezados TAL COMO vienen. */
export function parsearFilasXLS(buffer: Buffer): Record<string, string>[] {
  const content = buffer.toString("utf8");
  const isHtml = content.trimStart().startsWith("/***") || content.includes("<!DOCTYPE html>");

  if (isHtml) {
    return parseHtmlTable(content);
  }

  const wb = read(buffer, { type: "buffer", raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return utils.sheet_to_json<Record<string, string>>(sheet, { defval: "", raw: false });
}

/** Renombra las claves conocidas de SoftGuard a los campos internos. */
export function normalizarHeaders(row: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    const keyNorm = k.toLowerCase().trim();
    const mapped = HEADER_MAP[keyNorm];
    if (mapped) out[mapped] = v;
    else out[keyNorm] = v;
  }
  return out;
}

/**
 * Filas de DATOS, salteando el encabezado cuando quedó como primera fila.
 *
 * `sheet_to_json` ya usa la primera fila como claves, pero la variante HTML
 * puede traer el encabezado repetido como fila normal. Se detecta por la
 * presencia de "dealer" entre las claves.
 */
export function filasDeDatos(rows: Record<string, string>[]): Record<string, string>[] {
  const primera = rows[0] ?? {};
  const esEncabezado = Object.keys(primera).some((k) => k.toLowerCase().includes("dealer"));
  return esEncabezado ? rows : rows.slice(1);
}

export interface LecturaCuentasSoftguard {
  cuentas: CuentaSoftguard[];
  /** Refs de cuentas internas de la central que se saltearon. */
  excluidas: string[];
  /** Filas de datos leídas, antes de descartar nada. */
  filas: number;
}

/**
 * Las cuentas del reporte, listas para cruzar contra el padrón del portal.
 *
 * TIRA si el archivo no tiene la columna `Dealer/Cuenta`: sin el código de
 * abonado el reporte no sirve para nada de lo que viene después, y devolver una
 * lista vacía se leería como "SoftGuard no tiene ninguna cuenta que el portal no
 * tenga", que es la conclusión más equivocada posible.
 */
export function leerCuentasSoftguard(buffer: Buffer): LecturaCuentasSoftguard {
  const filas = filasDeDatos(parsearFilasXLS(buffer));

  const cuentas: CuentaSoftguard[] = [];
  const excluidas: string[] = [];
  let conRef = 0;

  for (const cruda of filas) {
    const fila = normalizarHeaders(cruda);
    const ref = strVal(fila["softguard_ref"]).replace(/\s+/g, "");
    if (!ref) continue;
    conRef++;

    if (EXCLUSIONES_SOFTGUARD.has(ref)) {
      excluidas.push(ref);
      continue;
    }

    cuentas.push({
      ref,
      nombre: strVal(fila["nombre"]),
      calle: strVal(fila["calle"]) || null,
      localidad: strVal(fila["localidad"]) || null,
      provincia: strVal(fila["provincia"]) || null,
      codigoPostal: strVal(fila["codigo_postal"]) || null,
    });
  }

  if (conRef === 0) {
    throw new Error(
      "El archivo no tiene la columna «Dealer/Cuenta». ¿Es el Reporte de Cuentas que se baja de SoftGuard?",
    );
  }

  return { cuentas, excluidas, filas: filas.length };
}
