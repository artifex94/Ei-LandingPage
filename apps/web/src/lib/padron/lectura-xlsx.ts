/**
 * Abrir el .xlsx de Treinta y quedarse con el consolidado.
 *
 * Recibe BYTES y no una ruta: el script los saca de disco y la pantalla del
 * archivo que subió el navegador. Todo lo que pasa después —elegir la hoja,
 * detectar el encabezado, tipar las filas— es idéntico en los dos caminos, y
 * tiene que serlo: si la pantalla leyera el archivo distinto que el script, el
 * SHA-256 seguiría siendo el mismo y la importación se "actualizaría" con
 * filas que significan otra cosa.
 *
 * SIN `import "server-only"`: lo importa `scripts/auditar-padron.ts` bajo tsx.
 * Es código de Node igual (`node:crypto`, `xlsx`), así que no se importa desde
 * un componente de cliente.
 */

import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import { parsearConsolidado, type FilaDescartada, type FilaTreinta } from "./parseo-treinta";

export interface ConsolidadoLeido {
  /** Nombre de la hoja de la que salieron las filas. */
  hoja: string;
  filas: FilaTreinta[];
  descartadas: FilaDescartada[];
  /**
   * SHA-256 del contenido. Junto con el período forma la identidad de la
   * importación, así subir dos veces el mismo export actualiza la misma fila en
   * vez de duplicar 157 líneas. Es del CONTENIDO y no del nombre porque Treinta
   * genera un nombre distinto en cada descarga.
   */
  hash: string;
}

/**
 * Elige la hoja del consolidado por CONTENIDO, no por nombre ni por posición:
 * la primera cuyo encabezado tenga Contacto, Producto, Cant. y Total. La hoja
 * "Deudas" no tiene Producto ni Cant., así que queda descartada sola.
 *
 * TIRA si ninguna hoja sirve, con el detalle de qué falló en cada una. Devolver
 * un consolidado vacío sería peor: se leería como "este mes no hay deuda".
 */
export function leerConsolidado(bytes: Buffer | Uint8Array): ConsolidadoLeido {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const libro = XLSX.read(bytes, { type: "buffer" });
  const errores: string[] = [];

  for (const hoja of libro.SheetNames) {
    const matriz = XLSX.utils.sheet_to_json<unknown[]>(libro.Sheets[hoja], {
      header: 1,
      raw: true,
      blankrows: true,
    });
    try {
      const { filas, descartadas } = parsearConsolidado(matriz);
      return { hoja, filas, descartadas, hash };
    } catch (err) {
      errores.push(`«${hoja}»: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`Ninguna hoja del archivo es un consolidado de Treinta. ${errores.join(" · ")}`);
}
