import { registrarAuditTx } from "@/lib/audit";
import { disponible } from "@/lib/stock";
import { esConflictoStock, moverStockEnTx, type TxStock } from "@/lib/stock-tx";

/**
 * Consumo de DEPÓSITO al cerrar una orden de trabajo.
 *
 * El técnico registra en `MaterialUsadoOT` lo que puso en el domicilio del
 * cliente. Si ese insumo tiene un `Producto` vinculado (`Producto.material_id`),
 * la mercadería salió FÍSICAMENTE del depósito y el inventario tiene que
 * enterarse: por cada material vinculado se escribe un `MovimientoStock` de tipo
 * `CONSUMO_OT` con el `ot_id`.
 *
 * DOS REGLAS QUE MANDAN SOBRE TODO LO DEMÁS:
 *
 * ── 1. IDEMPOTENTE ─────────────────────────────────────────────────────────
 * Cerrar dos veces —o reabrir y volver a cerrar— no puede descontar dos veces.
 * La verdad NO es un flag en la OT (se desincroniza en cuanto alguien toca los
 * materiales por otro camino): es el propio KARDEX. Antes de mover nada se suma
 * lo que ya está registrado para esa OT y se descuenta sólo la DIFERENCIA.
 *
 *   necesario  = suma de MaterialUsadoOT del material vinculado, redondeada
 *   yaMovido   = -(suma de cantidad de los MovimientoStock CONSUMO_OT de la OT)
 *   pendiente  = necesario - yaMovido
 *
 * Con la OT cerrada dos veces seguidas, la segunda corrida da `pendiente = 0` y
 * no escribe nada. Si el técnico AGREGA material después de cerrar, da positivo
 * y descuenta la diferencia; si QUITA material, da negativo y DEVUELVE al
 * depósito lo que se había descontado de más (movimiento `CONSUMO_OT` con
 * cantidad positiva, para que la resta de arriba siga cerrando sola).
 *
 * ── 2. NUNCA BLOQUEA EL CIERRE ─────────────────────────────────────────────
 * El técnico está parado en la casa del cliente. Si el sistema cree que hay 2
 * unidades y él usó 5, el material YA salió: negarse a cerrar la orden no
 * devuelve las tres que faltan, sólo deja la visita sin registrar. Entonces se
 * descuenta lo que haya, se registra el faltante con una fila de auditoría
 * `STOCK_INSUFICIENTE_OT` y el cierre sigue. Esa fila es la que después aparece
 * en el panel de faltantes de /admin/productos para que alguien concilie.
 *
 * Ninguna función de este módulo lanza: los errores se acumulan en el resumen.
 * Lo único que podría voltear la transacción del cierre es `STOCK_CONFLICTO`
 * (una carrera perdida), y se atrapa acá mismo por lo mismo — perder una
 * carrera contra otro movimiento no puede costarle al técnico la orden entera.
 *
 * Sin `import "server-only"`: el cliente entra por parámetro, igual que en
 * `moverStockEnTx`.
 */

/** Cuánto se descontó y qué quedó sin cubrir, para el audit del cierre. */
export interface ResumenConsumoOT {
  /** Productos que efectivamente movieron stock. */
  movimientos: {
    productoId: string;
    sku: string;
    nombre: string;
    /** Con signo: negativo si salió del depósito, positivo si volvió. */
    cantidad: number;
  }[];
  /** Materiales que no se pudieron descontar del todo. */
  faltantes: {
    productoId: string;
    sku: string;
    nombre: string;
    /** Unidades que la OT consumió y todavía no están descontadas. */
    esperado: number;
    /** Unidades que sí se pudieron descontar en esta corrida. */
    descontado: number;
    /** La diferencia: mercadería que salió y el sistema no puede explicar. */
    faltante: number;
  }[];
}

export const ACCION_STOCK_INSUFICIENTE_OT = "STOCK_INSUFICIENTE_OT";
export const ACCION_FALTANTE_OT_CONCILIADO = "STOCK_FALTANTE_OT_CONCILIADO";

/**
 * Unidades enteras que hay que sacar del depósito por una cantidad de material.
 *
 * `MaterialUsadoOT.cantidad` es `Decimal(10,2)` porque un material puede
 * medirse en metros; `Producto.stock` es `Int`. El vínculo entre los dos sólo
 * se permite para insumos que se cuentan de a uno (ver `validarVinculoMaterial`
 * en src/lib/stock.ts), así que en la práctica esto siempre recibe un entero.
 *
 * Queda el redondeo HACIA ARRIBA para el vínculo que haya entrado por SQL a
 * mano antes de que esa regla existiera: si de una caja salieron 2,5 unidades,
 * en el estante faltan 3, no 2. Redondear para abajo dejaría el faltante
 * escondido dentro del propio inventario.
 */
export function unidadesADescontar(cantidad: number): number {
  if (!Number.isFinite(cantidad) || cantidad <= 0) return 0;
  return Math.ceil(cantidad);
}

interface ParamsConciliacion {
  otId: string;
  otNumero: number;
  actor: { id: string; nombre: string };
}

/**
 * Deja el depósito al día con los materiales cargados en la OT.
 *
 * Se llama al COMPLETAR la orden (dentro de la transacción del cierre) y
 * también cuando se agrega o se quita un material de una OT YA COMPLETADA —
 * dos caminos, la misma función, porque la pregunta es siempre la misma:
 * "¿cuánto falta descontar para que el kardex diga lo que dice la OT?".
 */
export async function conciliarStockDeOT(
  tx: TxStock,
  { otId, otNumero, actor }: ParamsConciliacion,
): Promise<ResumenConsumoOT> {
  const resumen: ResumenConsumoOT = { movimientos: [], faltantes: [] };

  // ── Lo que la OT dice haber consumido, por producto vinculado ───────────────
  const usados = await tx.materialUsadoOT.findMany({
    where: { ot_id: otId },
    select: {
      cantidad: true,
      material: {
        select: {
          id: true,
          nombre: true,
          producto: { select: { id: true, sku: true, nombre: true } },
        },
      },
    },
  });

  // Un material puede estar cargado en varias líneas de la misma OT (el técnico
  // agregó 2 y después 1 más): lo que importa es el total por PRODUCTO.
  const necesarioPorProducto = new Map<
    string,
    { sku: string; nombre: string; material: string; unidades: number }
  >();

  for (const uso of usados) {
    const producto = uso.material.producto;
    if (!producto) continue; // insumo sin SKU en la tienda: no mueve inventario

    const unidades = unidadesADescontar(Number(uso.cantidad));
    if (unidades <= 0) continue;

    const acumulado = necesarioPorProducto.get(producto.id);
    if (acumulado) {
      acumulado.unidades += unidades;
    } else {
      necesarioPorProducto.set(producto.id, {
        sku: producto.sku,
        nombre: producto.nombre,
        material: uso.material.nombre,
        unidades,
      });
    }
  }

  // ── Lo que el kardex ya registró para esta OT ──────────────────────────────
  // Ésta es la fuente de la idempotencia: se lee el histórico real en vez de
  // confiar en un flag. `cantidad` viene con signo (negativa al salir), así que
  // invertirla da las unidades netas ya descontadas.
  const yaRegistrados = await tx.movimientoStock.findMany({
    where: { ot_id: otId, tipo: "CONSUMO_OT" },
    select: { producto_id: true, cantidad: true },
  });

  const yaMovidoPorProducto = new Map<string, number>();
  for (const movimiento of yaRegistrados) {
    yaMovidoPorProducto.set(
      movimiento.producto_id,
      (yaMovidoPorProducto.get(movimiento.producto_id) ?? 0) - movimiento.cantidad,
    );
  }

  // Los productos que ya movieron stock pero que hoy no figuran en la OT
  // (el técnico borró la línea después de cerrar) tienen que devolver: entran
  // al recorrido con `necesario = 0`.
  const productoIds = new Set<string>([
    ...necesarioPorProducto.keys(),
    ...yaMovidoPorProducto.keys(),
  ]);

  // Orden determinístico por producto, mismo criterio anti-deadlock que la
  // reserva de pedidos: dos cierres concurrentes que comparten insumos toman
  // los locks de fila en el mismo orden.
  for (const productoId of [...productoIds].sort()) {
    const necesario = necesarioPorProducto.get(productoId)?.unidades ?? 0;
    const yaMovido = yaMovidoPorProducto.get(productoId) ?? 0;
    const pendiente = necesario - yaMovido;
    if (pendiente === 0) continue;

    const datos = necesarioPorProducto.get(productoId);

    if (pendiente < 0) {
      // Se descontó de más: el material se quitó de la OT después del cierre.
      // Vuelve al depósito como `CONSUMO_OT` con cantidad POSITIVA, para que la
      // resta que calcula `pendiente` siga cerrando sola en la próxima corrida.
      await moverConTolerancia(tx, resumen, {
        productoId,
        delta: -pendiente,
        motivo: `Devolución al depósito: se quitó material de la OT #${otNumero}`,
        accionAudit: "STOCK_DEVUELTO_OT",
        otId,
        actor,
      });
      continue;
    }

    // ── Falta descontar ──────────────────────────────────────────────────────
    // El techo NO es el stock físico sino el DISPONIBLE: bajar de lo reservado
    // rompería el invariante `stock_reservado <= stock` (el CHECK de la tabla
    // lo rechazaría) y, peor, le sacaría del estante mercadería ya prometida a
    // un cliente que la pagó. Lo que no entra se registra como faltante.
    const producto = await tx.producto.findUnique({
      where: { id: productoId },
      select: { id: true, sku: true, nombre: true, stock: true, stock_reservado: true },
    });

    const sku = producto?.sku ?? datos?.sku ?? "—";
    const nombre = producto?.nombre ?? datos?.nombre ?? "producto dado de baja";
    const techo = producto ? disponible(producto) : 0;
    const aDescontar = Math.min(pendiente, Math.max(0, techo));

    let descontado = 0;
    if (aDescontar > 0) {
      descontado = await moverConTolerancia(tx, resumen, {
        productoId,
        delta: -aDescontar,
        motivo: `Consumo de la OT #${otNumero}${datos ? ` — ${datos.material}` : ""}`,
        accionAudit: "STOCK_CONSUMO_OT",
        otId,
        actor,
      });
    }

    const faltante = pendiente - descontado;
    if (faltante <= 0) continue;

    resumen.faltantes.push({ productoId, sku, nombre, esperado: pendiente, descontado, faltante });

    // El rastro del faltante vive en AuditLog y no en una tabla nueva, mismo
    // criterio que los incidentes de cobro: es un hecho que alguien tiene que
    // mirar y cerrar, no una entidad del negocio.
    await registrarAuditTx(tx, {
      admin_id: actor.id,
      admin_nombre: actor.nombre,
      accion: ACCION_STOCK_INSUFICIENTE_OT,
      entidad: "producto",
      entidad_id: productoId,
      state_transition: {
        prior_state: `stock ${producto?.stock ?? 0}`,
        new_state: `stock ${(producto?.stock ?? 0) - descontado}`,
      },
      detalle: {
        ot_id: otId,
        ot_numero: otNumero,
        material: datos?.material ?? null,
        sku,
        nombre,
        esperado: pendiente,
        descontado,
        faltante,
        stock_al_cerrar: producto?.stock ?? 0,
        reservado_al_cerrar: producto?.stock_reservado ?? 0,
      },
    });
  }

  return resumen;
}

/**
 * Aplica un movimiento sin dejar que nada voltee el cierre de la OT.
 *
 * Devuelve las unidades efectivamente movidas (0 si no se pudo). El
 * `STOCK_CONFLICTO` de `moverStockEnTx` se LANZA por diseño para abortar la
 * transacción del llamador; acá se atrapa porque el llamador es el cierre de
 * una orden de trabajo, y perder una carrera contra otro movimiento de stock no
 * puede costarle al técnico la visita entera. El faltante queda registrado, que
 * es exactamente el mismo tratamiento que "no había suficiente".
 *
 * Atrapar es seguro porque `STOCK_CONFLICTO` nace de un `updateMany` que
 * devolvió 0 filas —una consulta EXITOSA— y no de un error de Postgres: la
 * transacción sigue viva y las siguientes escrituras funcionan.
 */
async function moverConTolerancia(
  tx: TxStock,
  resumen: ResumenConsumoOT,
  params: {
    productoId: string;
    /** Con signo: negativo saca del depósito, positivo devuelve. */
    delta: number;
    motivo: string;
    accionAudit: string;
    otId: string;
    actor: { id: string; nombre: string };
  },
): Promise<number> {
  try {
    const resultado = await moverStockEnTx(tx, {
      actor: params.actor,
      productoId: params.productoId,
      modo: "FISICO",
      cantidad: params.delta,
      tipo: "CONSUMO_OT",
      motivo: params.motivo,
      accionAudit: params.accionAudit,
      otId: params.otId,
    });

    if (!resultado.ok) return 0;

    resumen.movimientos.push({
      productoId: resultado.productoId,
      sku: resultado.sku,
      nombre: resultado.nombre,
      cantidad: params.delta,
    });
    return Math.abs(params.delta);
  } catch (error) {
    if (esConflictoStock(error)) return 0;
    throw error;
  }
}
