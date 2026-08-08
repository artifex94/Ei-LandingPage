/**
 * El primer filtro de un archivo que llega por un formulario.
 *
 * Es barato y a propósito: el `accept` del input se saltea con curl, así que
 * antes de cargar cinco megas en memoria y tirarle la librería de planillas
 * encima se mira lo que no cuesta nada —extensión, tipo declarado y tamaño—.
 * La validación de CONTENIDO la hace el parser, que es el único que puede decir
 * si el archivo es realmente el que se esperaba.
 *
 * PURO: recibe los tres datos del archivo, no el `File`. Así se puede testear sin
 * inventar un `File` y lo comparten las dos subidas de la pantalla del padrón
 * (la planilla de Treinta y el reporte de cuentas de SoftGuard) sin copiar
 * mensajes.
 *
 * SIN `import "server-only"`: vive en `src/lib/padron/`, que `scripts/` carga
 * bajo tsx.
 */

import { MAX_UPLOAD_BYTES } from "@/lib/constants/billing";

/** Sólo lo que hace falta mirar de un archivo subido. */
export interface ArchivoSubido {
  nombre: string;
  /** MIME declarado por el navegador. Puede venir vacío. */
  tipo: string;
  tamano: number;
}

/** Cómo nombrar el archivo esperado en los mensajes de error. */
export interface OrigenPlanilla {
  /** "la planilla que descargás de Treinta". Va después de "tiene que ser". */
  que: string;
  /** "Treinta". Va después de "Descargalo de nuevo desde". */
  desde: string;
}

const EXTENSIONES_PERMITIDAS = new Set(["xlsx", "xls"]);

/**
 * Tipos MIME aceptados.
 *
 * La cadena VACÍA entra a propósito: el navegador la manda cuando el sistema
 * operativo no tiene registrado el tipo de la extensión —una máquina sin Office,
 * o un archivo que llegó por WhatsApp o Drive—. El archivo es una planilla
 * perfectamente legible y rechazarla mandaba a bajarla de nuevo, que es lo único
 * que NO lo arregla.
 */
const MIME_PERMITIDOS = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
  "application/vnd.ms-excel", // .xls, y lo que mandan varios navegadores por .xlsx
  "application/octet-stream", // Windows sin la asociación de tipo registrada
  "text/html", // el reporte de SoftGuard baja como tabla HTML con extensión .xls
  "",
]);

/**
 * Qué está mal con este archivo, o `null` si se puede intentar leerlo.
 *
 * Devuelve el mensaje YA ESCRITO para la persona que lo subió: cada error dice
 * qué hacer, no sólo qué falló.
 */
export function validarPlanilla(archivo: ArchivoSubido | null, origen: OrigenPlanilla): string | null {
  if (!archivo || archivo.tamano === 0) return "No se recibió ningún archivo.";

  const extension = archivo.nombre.split(".").pop()?.toLowerCase() ?? "";
  if (!EXTENSIONES_PERMITIDAS.has(extension)) {
    return `El archivo tiene que ser ${origen.que} (.xlsx o .xls).`;
  }

  if (!MIME_PERMITIDOS.has(archivo.tipo)) {
    return `El archivo no parece una planilla. Descargalo de nuevo desde ${origen.desde} y subilo sin abrirlo.`;
  }

  if (archivo.tamano > MAX_UPLOAD_BYTES) return "El archivo supera los 5 MB.";

  return null;
}
