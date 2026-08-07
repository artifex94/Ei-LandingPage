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
  /** Unidades en el depósito. Siempre 0 en un kit virtual. */
  stock: number;
  /** Unidades apartadas por pedidos sin pagar. */
  stockReservado: number;
  /**
   * Lo único que se puede vender. En un producto físico es
   * `stock - stockReservado`; en un kit, cuántos se pueden armar con sus partes.
   */
  disponible: number;
  stockMinimo: number;
  nivel: NivelStock;
  requiereInstalacion: boolean;
  imagenUrl: string | null;
  activo: boolean;
  /**
   * Es un KIT VIRTUAL: tiene receta y por lo tanto NO tiene stock propio. La
   * pantalla lo usa para no ofrecer "Ingreso" ni "Ajustar" sobre un producto
   * cuyo stock no se puede mover (ver src/lib/stock-tx.ts).
   */
  esKit: boolean;
  /** Cuántas partes distintas trae. 0 en un producto físico. */
  componentes: number;
  /** Insumo de OT vinculado, si tiene. Al cerrar una OT descuenta de acá. */
  materialNombre: string | null;
}

/** Insumo de OT del ABM de materiales. */
export interface MaterialFila {
  id: string;
  nombre: string;
  unidad: string;
  costoReferencia: number | null;
  activo: boolean;
  /** Producto de la tienda vinculado (1:1), si tiene. */
  productoId: string | null;
  productoNombre: string | null;
  productoSku: string | null;
  /** Veces que se usó en una OT: un insumo con historia no conviene renombrarlo. */
  usos: number;
}

/**
 * Producto candidato a destino de un vínculo, para el `<Select>` del form.
 *
 * Viene el catálogo ENTERO y no sólo los elegibles: el producto que un insumo
 * ya tiene vinculado TIENE que estar entre las opciones aunque hoy no sea
 * elegible (se convirtió en kit, por ejemplo). Si no está, el `<Select>` cae en
 * "Sin vincular" y el próximo guardado borra el vínculo sin decir nada.
 */
export interface ProductoVinculable {
  id: string;
  sku: string;
  nombre: string;
  /** Insumo que ya lo reclama (el vínculo es 1:1). */
  materialId: string | null;
  /** Un kit virtual no tiene existencias propias que descontar. */
  esKit: boolean;
}

/** Componente de un kit, tal como lo devuelve `getComponentesKit`. */
export interface ComponenteFila {
  /** Id de la FILA de la receta (no del producto): es lo que se borra. */
  id: string;
  componenteId: string;
  sku: string;
  nombre: string;
  cantidad: number;
  /** Unidades libres de esa parte. */
  disponibleComponente: number;
  /** Kits que alcanzan mirando SÓLO esta parte. El mínimo manda. */
  alcanzaPara: number;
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

/**
 * Hueco de inventario detectado al cerrar una OT, ya proyectado para el
 * cliente. Espejo de `FaltanteOT` (src/lib/ot-faltantes-stock.ts) con las
 * fechas en ISO.
 */
export interface FaltanteFila {
  productoId: string;
  sku: string;
  nombre: string;
  faltante: number;
  ordenes: {
    otId: string | null;
    otNumero: number | null;
    material: string | null;
    faltante: number;
    /** Por qué el depósito no se pudo mover, si no fue por falta de unidades. */
    bloqueo: string | null;
    creadoEl: string;
  }[];
  ultimoEl: string;
  detectadoPor: string;
}
