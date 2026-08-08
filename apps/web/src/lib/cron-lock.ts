/**
 * Guarda de solapamiento para los crons del portal.
 *
 * Los crons se disparan por HTTP desde un proveedor externo (cron-job.org) con
 * un intervalo FIJO: si una corrida tarda más que el intervalo, el proveedor
 * dispara la siguiente igual y las dos escriben las mismas filas a la vez. El
 * sync de SoftGuard es el caso real: con la cola de alarmas acumulada, una
 * corrida puede pasarse largo de los 5 minutos, y `conRegistroCronRun` solo
 * REGISTRA la corrida — no impide que arranque otra.
 *
 * Qué es y qué no es:
 *   - Es una guarda EN PROCESO (un Map en memoria). Alcanza porque el portal
 *     corre como un único proceso Node en Hostinger.
 *   - NO es un lock distribuido. Con varias instancias haría falta llevarlo a
 *     la base (un update condicional sobre `CronRun`).
 *
 * `ventanaMs` es el seguro contra una corrida que nunca libera (proceso que se
 * cuelga, excepción fuera del `finally`): pasada esa ventana la marca se
 * considera vencida y la corrida nueva entra igual. Elegirla en varios
 * períodos del cron, nunca en uno.
 *
 * SIN `import "server-only"`: lógica pura y testeable, sin IO.
 */

/** cron → momento (ms epoch) en que arrancó la corrida que tiene la marca. */
const enCurso = new Map<string, number>();

/**
 * Intenta tomar la marca de "corrida en curso" para `nombre`.
 * Devuelve true si se puede correr (y deja la marca tomada), false si ya hay
 * otra corrida viva dentro de la ventana.
 */
export function intentarTomarCorrida(nombre: string, ventanaMs: number, ahora = Date.now()): boolean {
  const desde = enCurso.get(nombre);
  if (desde !== undefined && ahora - desde < ventanaMs) return false;
  enCurso.set(nombre, ahora);
  return true;
}

/** Libera la marca. Va SIEMPRE en un `finally`, salga bien o mal la corrida. */
export function liberarCorrida(nombre: string): void {
  enCurso.delete(nombre);
}

/** Hace cuánto arrancó la corrida en curso, o null si no hay ninguna. */
export function msDesdeInicioCorrida(nombre: string, ahora = Date.now()): number | null {
  const desde = enCurso.get(nombre);
  return desde === undefined ? null : ahora - desde;
}
