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

/**
 * Todo lo que cambia cuando se mueve un PEDIDO de la tienda.
 *
 * Un pedido toca cuatro pantallas a la vez y por eso la lista es propia (no
 * alcanza con las de cobros): la vitrina del cliente (un producto que se agotó
 * deja de ofrecerse), su historial de pedidos, el listado del operador y el
 * depósito (`/admin/productos` muestra reservado y disponible). Facturación
 * entra porque la pestaña "Pedidos a facturar" se alimenta de los PAGADO sin
 * factura.
 */
export const RUTAS_REVALIDAR_TIENDA = [
  "/portal/tienda",
  "/portal/tienda/pedidos",
  "/portal/dashboard",
  "/admin/pedidos",
  "/admin/productos",
  "/admin/facturacion",
];
