"use client";

import { usePathname } from "next/navigation";
import { PagoRequeridoModal } from "./PagoRequeridoModal";

/**
 * Guard que decide si mostrar el hard paywall modal.
 *
 * El modal NO aparece donde el cliente está haciendo exactamente lo que el
 * paywall le pide:
 *
 *   /portal/pagos    ver la deuda y abonarla.
 *   /portal/tienda   la tienda SE VE SIEMPRE por decisión del negocio (lo que
 *                    se bloquea es el checkout, y la vitrina lo explica con un
 *                    mensaje propio y un botón "Regularizar mi deuda"). Con el
 *                    paywall tapando la pantalla, esa UI —banner de la vitrina,
 *                    rama bloqueada del carrito y de la ficha de producto— era
 *                    inalcanzable para la única audiencia a la que apunta. El
 *                    checkout no se abre por esto: `crearPedido` rechaza a los
 *                    SUSPENDED del lado del servidor.
 */
const RUTAS_PERMITIDAS_SUSPENDIDO = ["/portal/pagos", "/portal/tienda"];

export function PagoRequeridoGuard({
  deudaTotal,
  impersonando = false,
}: {
  deudaTotal: number;
  impersonando?: boolean;
}) {
  const pathname = usePathname();

  // En la página de pagos el usuario está haciendo exactamente lo que necesita:
  // pagar. No lo bloqueamos allí.
  if (RUTAS_PERMITIDAS_SUSPENDIDO.some((r) => pathname.startsWith(r))) {
    return null;
  }

  return <PagoRequeridoModal deudaTotal={deudaTotal} impersonando={impersonando} />;
}
