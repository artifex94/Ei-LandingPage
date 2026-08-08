/**
 * Lectura del resumen que el cron de SoftGuard deja en `CronRun.resumen`.
 *
 * `conRegistroCronRun` guarda el `JSON.stringify` del resultado de la corrida
 * (`{ cuentas, eventos, ots }`) y el panel de crons lo muestra truncado a 60
 * caracteres: el motivo por el que el recorrido inverso NO evaluó ausencias
 * queda siempre fuera del corte. Sin esto, "el recorrido inverso está apagado"
 * y "el recorrido inverso funciona y no hay nada que informar" se ven
 * exactamente igual en la única pantalla que los muestra.
 *
 * Puro y tolerante: el resumen es texto libre (ante una excepción del cron
 * guarda el mensaje de error, no JSON), así que cualquier cosa que no calce
 * con la forma esperada devuelve null.
 *
 * SIN `import "server-only"`: lógica pura, testeable y sin IO.
 */

/**
 * Motivo por el que la última corrida NO evaluó ausencias nuevas, o null si
 * las evaluó (o si el resumen no es el del cron de SoftGuard).
 */
export function motivoAbortoAusenciasDeResumen(resumen: string | null | undefined): string | null {
  if (!resumen) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(resumen);
  } catch {
    return null; // corrida en ERROR: el resumen es el mensaje de la excepción
  }

  if (typeof parsed !== "object" || parsed === null) return null;
  const cuentas = (parsed as { cuentas?: unknown }).cuentas;
  if (typeof cuentas !== "object" || cuentas === null) return null;

  const motivo = (cuentas as { motivoAbortoAusencias?: unknown }).motivoAbortoAusencias;
  return typeof motivo === "string" && motivo.trim() !== "" ? motivo : null;
}

/** Etiqueta legible de cada lista que el sync trae de la central. */
export const LISTAS_DEL_SYNC = {
  cuentas: "Padrón de cuentas",
  eventos: "Cola de alarmas sin atender",
  ots:     "Órdenes de servicio",
} as const;

export type ListaDelSync = keyof typeof LISTAS_DEL_SYNC;

/**
 * Qué listas de la última corrida vinieron CORTADAS (la central declara más
 * filas de las que entregó).
 *
 * Sin esto, `eventos.listaIncompleta` y `ots.listaIncompleta` no llegan a
 * ninguna pantalla: viven dentro del JSON de `CronRun.resumen`, que el panel de
 * crons muestra truncado a 60 caracteres. Para alarmas sin atender que el
 * portal NO importó —lo más grave que puede hacer esta integración— el único
 * rastro era un `console.error` en el stdout del servidor, invisible en
 * Hostinger. `cuentas` viaja de rebote por `motivoAbortoAusencias`, pero se
 * incluye igual para que la pantalla las muestre a las tres con el mismo peso.
 */
export function listasIncompletasDeResumen(resumen: string | null | undefined): ListaDelSync[] {
  if (!resumen) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(resumen);
  } catch {
    return []; // corrida en ERROR: el resumen es el mensaje de la excepción
  }

  if (typeof parsed !== "object" || parsed === null) return [];

  return (Object.keys(LISTAS_DEL_SYNC) as ListaDelSync[]).filter((clave) => {
    const job = (parsed as Record<string, unknown>)[clave];
    if (typeof job !== "object" || job === null) return false;
    return (job as { listaIncompleta?: unknown }).listaIncompleta === true;
  });
}
