/**
 * Inventario canónico de rutas a revalidar cuando cambia el estado de cobros.
 *
 * Vivía dentro de `acreditar.ts` y solo lo usaba el flujo de webhooks: las
 * Server Actions de tesorería revalidaban dos o tres rutas a mano y se iban
 * quedando cortas a medida que aparecían vistas nuevas. Al unificar el módulo
 * en vistas compartidas (`components/tesoreria/`) el problema se agravaba: las
 * MISMAS cuatro vistas existen bajo /admin y bajo /cobros, así que cada
 * mutación tiene que refrescar las dos audiencias.
 *
 * Módulo propio (sin `server-only`, sin Prisma) para que cualquier Server
 * Action pueda importarlo sin arrastrar la maquinaria de acreditación.
 */

/** Rutas del PORTAL del cliente que muestran estado de pagos. */
const RUTAS_PORTAL = ["/portal/pagos", "/portal/dashboard"];

/** Las cuatro vistas de tesorería, en sus dos audiencias (ver components/tesoreria/audiencia.ts). */
const RUTAS_TESORERIA = [
  "/admin/pagos",
  "/admin/morosidad",
  "/admin/tesoreria",
  "/admin/conciliacion",
  "/cobros",
  "/cobros/pagos",
  "/cobros/tesoreria",
  "/cobros/conciliacion",
];

/** Todo lo que muestra estado de cobros y debe refrescarse tras acreditar o registrar un pago. */
export const RUTAS_REVALIDAR_COBROS = [...RUTAS_PORTAL, ...RUTAS_TESORERIA];

/**
 * Solo las vistas internas de tesorería. Para mutaciones que no cambian lo que
 * ve el cliente en su portal (conciliar un movimiento, resolver un candidato de
 * suspensión).
 */
export const RUTAS_REVALIDAR_TESORERIA = RUTAS_TESORERIA;
