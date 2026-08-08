"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Carrito de la tienda — estado del NAVEGADOR, sin tabla.
 *
 * Vive en `sessionStorage` y no en la base a propósito: un carrito no es una
 * intención comercial, es una pantalla a medio llenar. Persistirlo obligaría a
 * decidir cuándo caduca, quién lo limpia y qué pasa si el producto cambió de
 * precio — y nada de eso le sirve a nadie. Lo que SÍ es un compromiso (apartar
 * mercadería) empieza recién al crear el pedido, que es cuando se reserva stock.
 *
 * `sessionStorage` y no `localStorage`: el carrito muere con la pestaña. Un
 * carrito que reaparece tres días después muestra precios y disponibilidad
 * viejos, y el cliente descubre el cambio recién al pagar.
 *
 * Store externo con `useSyncExternalStore` porque hay DOS componentes que lo
 * leen a la vez (los botones "agregar" de cada tarjeta y el panel del carrito):
 * con `useState` local cada uno tendría su propia copia y el panel no se
 * enteraría de lo que agrega la tarjeta.
 */

export interface ItemCarrito {
  productoId: string;
  cantidad: number;
}

const CLAVE = "ei-carrito-tienda";
/** El evento `storage` no dispara en la pestaña que escribe: se notifica a mano. */
const EVENTO = "ei-carrito-cambio";

/** Snapshot estable para SSR y para el primer render del cliente. */
const VACIO: ItemCarrito[] = [];

// Caché de la última lectura: `useSyncExternalStore` exige que el snapshot sea
// la MISMA referencia mientras el valor no cambie, o React entra en un bucle de
// renders ("The result of getSnapshot should be cached").
let ultimoCrudo = "";
let ultimoParseado: ItemCarrito[] = VACIO;

function parsear(crudo: string): ItemCarrito[] {
  try {
    const datos = JSON.parse(crudo);
    if (!Array.isArray(datos)) return VACIO;
    return datos
      .filter(
        (i): i is ItemCarrito =>
          typeof i?.productoId === "string" && Number.isInteger(i?.cantidad) && i.cantidad > 0,
      )
      .map((i) => ({ productoId: i.productoId, cantidad: i.cantidad }));
  } catch {
    // Contenido corrupto (edición manual, versión vieja del formato): se
    // descarta en silencio. Un carrito ilegible no puede romper la tienda.
    return VACIO;
  }
}

function leerCarrito(): ItemCarrito[] {
  if (typeof window === "undefined") return VACIO;
  const crudo = window.sessionStorage.getItem(CLAVE) ?? "[]";
  if (crudo !== ultimoCrudo) {
    ultimoCrudo = crudo;
    ultimoParseado = parsear(crudo);
  }
  return ultimoParseado;
}

function escribirCarrito(items: ItemCarrito[]) {
  window.sessionStorage.setItem(CLAVE, JSON.stringify(items));
  window.dispatchEvent(new Event(EVENTO));
}

function suscribir(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(EVENTO, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(EVENTO, cb);
  };
}

export interface CarritoApi {
  items: ItemCarrito[];
  /** Unidades totales, para el contador del botón. */
  unidades: number;
  agregar: (productoId: string, cantidad?: number, tope?: number) => void;
  fijarCantidad: (productoId: string, cantidad: number, tope?: number) => void;
  quitar: (productoId: string) => void;
  vaciar: () => void;
}

export function useCarrito(): CarritoApi {
  const items = useSyncExternalStore(suscribir, leerCarrito, () => VACIO);

  const agregar = useCallback((productoId: string, cantidad = 1, tope?: number) => {
    const actuales = leerCarrito();
    const previa = actuales.find((i) => i.productoId === productoId)?.cantidad ?? 0;
    // El tope es el DISPONIBLE que la pantalla tenía a la vista. No reemplaza a
    // la validación del servidor (que reserva contra la base): es para que el
    // cliente no arme un carrito que ya se sabe que va a fallar.
    const deseada = previa + Math.max(1, Math.trunc(cantidad));
    const nueva = tope !== undefined ? Math.min(deseada, Math.max(0, tope)) : deseada;
    if (nueva <= 0) return;

    escribirCarrito(
      previa > 0
        ? actuales.map((i) => (i.productoId === productoId ? { ...i, cantidad: nueva } : i))
        : [...actuales, { productoId, cantidad: nueva }],
    );
  }, []);

  const fijarCantidad = useCallback((productoId: string, cantidad: number, tope?: number) => {
    const actuales = leerCarrito();
    const limpia = Math.trunc(cantidad);
    if (limpia <= 0) {
      escribirCarrito(actuales.filter((i) => i.productoId !== productoId));
      return;
    }
    const nueva = tope !== undefined ? Math.min(limpia, Math.max(1, tope)) : limpia;
    escribirCarrito(
      actuales.some((i) => i.productoId === productoId)
        ? actuales.map((i) => (i.productoId === productoId ? { ...i, cantidad: nueva } : i))
        : [...actuales, { productoId, cantidad: nueva }],
    );
  }, []);

  const quitar = useCallback((productoId: string) => {
    escribirCarrito(leerCarrito().filter((i) => i.productoId !== productoId));
  }, []);

  const vaciar = useCallback(() => escribirCarrito([]), []);

  return {
    items,
    unidades: items.reduce((suma, i) => suma + i.cantidad, 0),
    agregar,
    fijarCantidad,
    quitar,
    vaciar,
  };
}
