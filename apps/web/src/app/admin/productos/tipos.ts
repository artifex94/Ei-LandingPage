import type { NivelStock } from "@/lib/stock";

/**
 * Formas que viajan del Server Component a los componentes cliente de
 * /admin/productos. Módulo aparte (no "use server") porque un archivo de
 * acciones no puede exportar tipos: rompe el build de Turbopack aunque tsc y
 * eslint pasen.
 *
 * Todo lo que sale de Prisma llega acá ya convertido: `Decimal` → `number`
 * (los Decimal se serializan como string y sumarlos da resultados absurdos) y
 * `Date` → ISO (el cliente formatea con la zona del navegador).
 */

export interface ProductoFila {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  categoria: string;
  precioVenta: number;
  costoReferencia: number | null;
  /** Unidades en el depósito. */
  stock: number;
  /** Unidades apartadas por pedidos sin pagar. */
  stockReservado: number;
  /** `stock - stockReservado`: lo único que se puede vender. */
  disponible: number;
  stockMinimo: number;
  nivel: NivelStock;
  requiereInstalacion: boolean;
  imagenUrl: string | null;
  activo: boolean;
}

/** Renglón del kardex, tal como lo devuelve `getKardexProducto`. */
export interface MovimientoFila {
  id: string;
  tipo: string;
  /** Con signo: positiva en entradas, negativa en salidas. */
  cantidad: number;
  stockAntes: number;
  stockDespues: number;
  motivo: string | null;
  /** Nombre del actor, o su id si el perfil ya no existe. */
  registradoPor: string;
  /** ISO-8601. */
  creadoEl: string;
}
