import { AlertTriangle, CheckCircle2, PackageX } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { NivelStock } from "@/lib/stock";

/**
 * Vocabulario visual del stock, compartido por el listado del depósito, el
 * kardex y (más adelante) la vitrina del cliente.
 *
 * Accesibilidad (WCAG 2.2 AA — 1.4.1 Uso del color): cada nivel define TRES
 * canales — color (`cls` / `ledCls`), icono y texto (`label`). El icono va
 * siempre `aria-hidden`: el significado lo lleva la etiqueta, no la forma ni el
 * color. Es el mismo patrón que `PROGRESO_OT` en /portal/solicitudes.
 */

export interface NivelStockConfig {
  /** Texto visible. Es el canal que leen los lectores de pantalla. */
  label: string;
  /** Símbolo decorativo (aria-hidden). */
  icon: LucideIcon;
  /** Color del texto y del icono. */
  cls: string;
  /** Color del punto indicador que acompaña al texto. */
  ledCls: string;
  /** Explicación en dialecto depósito, para tooltips y ayudas. */
  ayuda: string;
}

export const NIVEL_STOCK: Record<NivelStock, NivelStockConfig> = {
  SIN_STOCK: {
    label: "Sin stock",
    icon: PackageX,
    cls: "text-red-300",
    ledCls: "bg-red-500",
    ayuda: "No hay unidades libres: el producto no se ofrece en la tienda.",
  },
  BAJO: {
    label: "Stock bajo",
    icon: AlertTriangle,
    cls: "text-amber-300",
    ledCls: "bg-amber-500",
    ayuda: "El stock físico llegó al mínimo configurado. Conviene reponer.",
  },
  NORMAL: {
    label: "Con stock",
    icon: CheckCircle2,
    cls: "text-emerald-300",
    ledCls: "bg-emerald-500",
    ayuda: "Hay unidades libres por encima del mínimo.",
  },
};

export const CATEGORIA_PRODUCTO_LABEL: Record<string, string> = {
  SENSOR: "Sensor",
  CAMARA: "Cámara",
  KIT: "Kit",
  ACCESORIO: "Accesorio",
  DOMOTICA: "Domótica",
  GPS: "GPS",
  OTRO: "Otro",
};

export const TIPO_MOVIMIENTO_LABEL: Record<string, string> = {
  INGRESO: "Ingreso",
  VENTA: "Venta",
  AJUSTE: "Ajuste",
  DEVOLUCION: "Devolución",
  CONSUMO_OT: "Consumo en OT",
};

export const ESTADO_PEDIDO_LABEL: Record<string, string> = {
  PENDIENTE_PAGO: "Esperando pago",
  PAGADO: "Pagado",
  EN_PREPARACION: "En preparación",
  COMPLETADO: "Completado",
  CANCELADO: "Cancelado",
};

/**
 * Nivel de stock tal como lo entiende la UI, defensivo ante valores
 * inesperados (un enum nuevo en la base que esta versión del front no conoce).
 */
export function nivelStockConfig(nivel: string): NivelStockConfig {
  return NIVEL_STOCK[nivel as NivelStock] ?? NIVEL_STOCK.SIN_STOCK;
}

/**
 * Cantidad del kardex con su signo explícito. El signo es información: "+12"
 * es un ingreso y "-3" una salida, y sin el "+" un lector de pantalla no
 * distingue una compra de una corrección.
 */
export function cantidadConSigno(cantidad: number): string {
  return cantidad > 0 ? `+${cantidad}` : String(cantidad);
}
