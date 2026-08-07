import { AlertTriangle, CheckCircle2, Clock, PackageCheck, PackageX, XCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { BadgeVariant } from "@/components/ui/Badge";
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
 * Estado del pedido con TRIPLE CANAL (color + icono + texto), igual que
 * `NIVEL_STOCK`. El icono va siempre `aria-hidden`: quien usa lector de pantalla
 * lee la etiqueta, que es la que lleva el significado.
 *
 * `ayudaCliente` está escrita para el titular ("qué me va a pasar") y
 * `ayudaOperador` para quien atiende ("qué tengo que hacer"): es el mismo estado
 * contado desde los dos lados del mostrador.
 */
export interface EstadoPedidoConfig {
  label: string;
  icon: LucideIcon;
  variant: BadgeVariant;
  cls: string;
  ledCls: string;
  ayudaCliente: string;
  ayudaOperador: string;
}

export const ESTADO_PEDIDO: Record<string, EstadoPedidoConfig> = {
  PENDIENTE_PAGO: {
    label: "Esperando pago",
    icon: Clock,
    variant: "warning",
    cls: "text-amber-300",
    ledCls: "bg-amber-500",
    ayudaCliente: "Te guardamos la mercadería hasta que se acredite el pago.",
    ayudaOperador: "Tiene stock reservado. Si vence la reserva, el barrido lo cancela.",
  },
  PAGADO: {
    label: "Pagado",
    icon: CheckCircle2,
    variant: "success",
    cls: "text-emerald-300",
    ledCls: "bg-emerald-500",
    ayudaCliente: "Recibimos tu pago. Ya estamos preparando tu pedido.",
    ayudaOperador: "La mercadería salió del depósito. Falta prepararlo o instalarlo.",
  },
  EN_PREPARACION: {
    label: "En preparación",
    icon: PackageCheck,
    variant: "info",
    cls: "text-sky-300",
    ledCls: "bg-sky-500",
    ayudaCliente: "Estamos armando tu pedido para entregártelo o instalarlo.",
    ayudaOperador: "En curso. Cuando se entregue o se instale, pasalo a completado.",
  },
  COMPLETADO: {
    label: "Completado",
    icon: PackageCheck,
    variant: "success",
    cls: "text-emerald-400",
    ledCls: "bg-emerald-600",
    ayudaCliente: "Tu pedido ya está entregado.",
    ayudaOperador: "Cerrado. Para revertirlo hay que registrar una devolución en el depósito.",
  },
  CANCELADO: {
    label: "Cancelado",
    icon: XCircle,
    variant: "neutral",
    cls: "text-slate-300",
    ledCls: "bg-slate-500",
    ayudaCliente: "Este pedido no sigue adelante. Podés armar uno nuevo cuando quieras.",
    ayudaOperador: "Sin efecto: la mercadería volvió al depósito o a la vitrina.",
  },
};

/** Defensivo ante un estado que esta versión del front no conoce. */
export function estadoPedidoConfig(estado: string): EstadoPedidoConfig {
  return ESTADO_PEDIDO[estado] ?? ESTADO_PEDIDO.PENDIENTE_PAGO;
}

export const METODO_PAGO_LABEL: Record<string, string> = {
  MERCADOPAGO: "Mercado Pago",
  TALO_CVU: "Talo",
  EFECTIVO: "Efectivo",
  CHEQUE: "Cheque",
  TRANSFERENCIA_BANCARIA: "Transferencia",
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
