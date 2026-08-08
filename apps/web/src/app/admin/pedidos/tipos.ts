/**
 * Formas que viajan del Server Component a los componentes cliente de
 * /admin/pedidos. Módulo aparte (no "use server") porque un archivo de acciones
 * no puede exportar tipos: rompe el build de Turbopack aunque tsc y eslint pasen.
 *
 * Todo lo que sale de Prisma llega acá convertido: `Decimal` → `number` y
 * `Date` → ISO (el cliente formatea con la zona del navegador).
 */

export interface RenglonPedidoAdmin {
  id: string;
  descripcion: string;
  cantidad: number;
  precioUnit: number;
  subtotal: number;
  requiereInstalacion: boolean;
  /**
   * Qué hay que juntar del depósito si el renglón es un KIT, con las unidades
   * YA multiplicadas por la cantidad del renglón. Vacío en un producto suelto.
   */
  componentes: { sku: string; nombre: string; cantidad: number }[];
}

export interface PedidoAdminFila {
  id: string;
  numero: number;
  cliente: string;
  clienteId: string;
  /** Instalación asociada, si el cliente eligió una. */
  cuenta: string | null;
  estado: string;
  total: number;
  metodo: string | null;
  /** ISO-8601. */
  creadoEl: string;
  /** ISO-8601, o null si todavía no se cobró. */
  pagadoEl: string | null;
  /** ISO-8601 mientras el pedido reserva mercadería. */
  reservaExpira: string | null;
  otId: string | null;
  otNumero: number | null;
  otEstado: string | null;
  facturaId: string | null;
  facturaNumero: string | null;
  direccionEntrega: string | null;
  notasCliente: string | null;
  motivoCancelacion: string | null;
  items: RenglonPedidoAdmin[];
}
