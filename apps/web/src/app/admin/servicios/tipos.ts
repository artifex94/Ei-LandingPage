/**
 * Formas que viajan del Server Component a los componentes cliente de
 * /admin/servicios. Módulo aparte (no "use server") porque un archivo de
 * acciones no puede exportar tipos: rompe el build de Turbopack aunque tsc y
 * eslint pasen.
 *
 * Todo lo que sale de Prisma llega acá ya convertido: `Decimal` → `number`
 * (sumar Decimals como strings da resultados absurdos) y `Date` → `YYYY-MM-DD`
 * (las vigencias son columnas DATE y el cliente no tiene que adivinar zonas).
 */

export interface PrecioFila {
  monto: number;
  /** `YYYY-MM-DD`. */
  vigenteDesde: string;
  creadoPor: string;
}

export interface ServicioFila {
  id: string;
  codigo: string;
  nombre: string;
  descripcion: string | null;
  tipo: string;
  ambito: string;
  grupoExclusivo: string | null;
  requiereCodigo: string | null;
  facturable: boolean;
  contratableOnline: boolean;
  permiteCantidad: boolean;
  /** JSON plano de la ficha comercial, tal cual está en la base. */
  metadata: string | null;
  orden: number;
  activo: boolean;
  /** Precio de lista vigente hoy. null = todavía no rige ninguno. */
  precioVigente: number | null;
  /**
   * Próximo escalón programado (el más cercano con `vigente_desde` futuro).
   * Es lo que hace legible la columna: los escalones se cargan para el 1° del
   * mes que viene, así que un servicio recién cargado no tiene precio HOY pero
   * tampoco es "a cotizar".
   */
  precioProgramado: PrecioFila | null;
  /** Historial completo, del escalón más nuevo al más viejo. */
  precios: PrecioFila[];
  /** Contrataciones abiertas (lo que se deja de cobrar si se da de baja). */
  contratacionesVigentes: number;
}

export interface SolicitudFila {
  id: string;
  cantidad: number;
  /** `YYYY-MM-DD` desde cuándo regiría. */
  vigenteDesde: string;
  solicitadaEl: string;
  servicioCodigo: string;
  servicioNombre: string;
  /** true = sin precio de lista: confirmar exige cargar el precio pactado. */
  aCotizar: boolean;
  precioLista: number | null;
  cuentaId: string;
  cuentaDescripcion: string;
  titularId: string;
  titularNombre: string;
}
