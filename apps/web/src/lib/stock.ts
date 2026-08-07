/**
 * Stock de la tienda — lógica PURA.
 *
 * Sin Prisma, sin React, sin `server-only`: todo lo que decide "cuánto hay",
 * "se puede vender" y "este ajuste es válido" vive acá para poder testearlo sin
 * base de datos. La capa de I/O (src/lib/actions/productos.ts) lee, llama a
 * estas funciones y escribe dentro de una transacción.
 *
 * MODELO — reserva al pedir, descuento físico al pagar:
 *
 *   stock            lo que hay FÍSICAMENTE en el depósito
 *   stock_reservado  lo apartado por pedidos que todavía no se pagaron
 *   disponible       stock - stock_reservado  ← lo único que se puede ofrecer
 *
 * Que la reserva no toque `stock` es deliberado: si el pedido se cae, alcanza
 * con bajar `stock_reservado` y la mercadería nunca dejó de estar contada en el
 * depósito. El kardex (`MovimientoStock`) sólo registra el stock físico, así
 * que un pedido abandonado no ensucia el histórico con un par de movimientos
 * que se anulan entre sí.
 *
 * KITS — un producto con COMPONENTES cargados es VIRTUAL: no tiene existencias
 * propias, se arma en el momento de venderlo. Su disponibilidad es
 *
 *   disponibleKit = min( floor(disponible(componente) / cantidadEnKit) )
 *
 * y venderlo descuenta los COMPONENTES, nunca una existencia del kit. Un
 * producto SIN componentes es FÍSICO y funciona con `stock`/`stock_reservado`.
 *
 * Los dos modos son EXCLUYENTES y eso es lo importante: si un kit tuviera a la
 * vez stock propio y componentes, las mismas cinco cámaras figurarían como
 * stock de cámara Y como stock de kit, y el depósito prometería diez. O Rami
 * arma los kits y los cuenta como unidad (producto físico, sin componentes), o
 * vende un combo que se arma al momento (kit virtual, sin stock propio).
 *
 * Al reservar y al vender un kit hay que tomar los componentes en el orden de
 * `ordenarParaReserva` sobre el conjunto EXPANDIDO (ver `expandirParaStock`):
 * si no, dos kits que comparten componentes se abrazan en un deadlock.
 */

/** Lo mínimo que hace falta saber de un producto para razonar sobre su stock. */
export interface StockProducto {
  stock: number;
  stock_reservado: number;
}

/** Una parte de un kit: cuántas unidades entran y qué stock tiene esa parte. */
export interface ComponenteDeKit {
  /** Unidades del componente que lleva UN kit. */
  cantidad: number;
  componente: StockProducto;
}

/**
 * Producto tal como lo necesita `disponible` para decidir por qué rama va.
 * `componentes` ausente o vacío = producto FÍSICO.
 */
export interface ProductoConKit extends StockProducto {
  componentes?: ComponenteDeKit[] | null;
}

/**
 * ¿Es un kit VIRTUAL? Lo define tener componentes cargados, no la categoría:
 * `CategoriaProducto.KIT` es una etiqueta comercial para la vitrina y un kit
 * armado a mano y contado en el estante es un producto físico como cualquier
 * otro.
 */
export function esVirtual(producto: { componentes?: ComponenteDeKit[] | null }): boolean {
  return Array.isArray(producto.componentes) && producto.componentes.length > 0;
}

/**
 * Cuántos kits se pueden armar hoy con lo que hay de sus partes.
 *
 * `min(floor(disponible(componente) / cantidad))`: el componente más escaso
 * marca el techo, y el `floor` es porque medio kit no se vende.
 *
 * Casos borde, los dos FAIL-CLOSED (devuelven 0):
 *   - lista vacía: no hay receta, no hay nada que armar. Quien llama tiene que
 *     preguntar antes con `esVirtual`, porque un producto físico sin
 *     componentes SÍ se vende — acá 0 es "este kit no se puede armar", no "este
 *     producto no existe";
 *   - una cantidad que no es entero positivo (un 0 cargado a mano, un NaN de un
 *     import): dividir por cero daría `Infinity` y el kit pasaría a ofrecerse
 *     sin límite. Ante una receta que no se entiende, no se vende.
 */
export function disponibleDeKit(componentes: ComponenteDeKit[]): number {
  if (!Array.isArray(componentes) || componentes.length === 0) return 0;

  let techo = Number.POSITIVE_INFINITY;
  for (const parte of componentes) {
    if (!Number.isInteger(parte.cantidad) || parte.cantidad <= 0) return 0;
    const armables = Math.floor(disponible(parte.componente) / parte.cantidad);
    if (armables < techo) techo = armables;
  }
  return Math.max(0, techo);
}

/** Nivel de stock para el triple canal (color + icono + texto) de la UI. */
export type NivelStock = "SIN_STOCK" | "BAJO" | "NORMAL";

/**
 * Unidades que se pueden vender.
 *
 * Dos ramas, según lo que el producto SEA (ver `esVirtual`):
 *   - kit virtual → lo que alcancen sus componentes;
 *   - producto físico → lo que hay en el depósito menos lo ya apartado.
 *
 * Nunca devuelve negativo. En una base sana `stock_reservado <= stock` lo
 * garantiza el CHECK de la tabla, pero la UI no puede quedar mostrando "-2
 * disponibles" si alguna vez ese invariante se rompe por un SQL a mano.
 */
export function disponible(producto: ProductoConKit): number {
  if (esVirtual(producto)) return disponibleDeKit(producto.componentes!);
  return Math.max(0, producto.stock - producto.stock_reservado);
}

/**
 * ¿Alcanza para vender `cantidad` unidades? Es la pregunta que decide si un
 * producto se ofrece en la tienda y si un pedido se puede confirmar.
 *
 * Una cantidad no positiva o no entera es `false`: no existe "vender media
 * cámara", y dejar pasar un 0 haría que un renglón vacío parezca vendible.
 */
export function estaDisponible(producto: ProductoConKit, cantidad = 1): boolean {
  if (!Number.isInteger(cantidad) || cantidad <= 0) return false;
  return disponible(producto) >= cantidad;
}

/**
 * ¿Hay que reponer? Mira el stock FÍSICO, no el disponible: el punto de pedido
 * al proveedor depende de lo que queda en el depósito, y lo reservado va a
 * salir igual (o vuelve a estar disponible si el pedido se cae).
 *
 * Con `stock_minimo` en 0 (el default) nunca pide reposición salvo que el
 * producto esté en cero: sin umbral cargado, quedarse sin nada es la única
 * señal inequívoca.
 */
export function necesitaReposicion({
  stock,
  stock_minimo,
}: {
  stock: number;
  stock_minimo: number;
}): boolean {
  return stock <= stock_minimo || stock === 0;
}

/**
 * Nivel de stock para el triple canal de la UI.
 *
 * SIN_STOCK mira el DISPONIBLE (es lo que el cliente puede comprar hoy) y BAJO
 * mira el físico contra el mínimo (es lo que le dice al depósito que compre).
 * Son dos preguntas distintas y por eso usan dos números distintos: un producto
 * con 10 unidades todas reservadas está SIN_STOCK para vender aunque el depósito
 * esté lleno.
 *
 * Un KIT VIRTUAL nunca es BAJO: no se repone un kit, se reponen sus partes, y
 * su `stock` propio es 0 por definición. Sin esta salida temprana, todo kit
 * figuraría con faltante en el depósito para siempre y el badge del menú
 * contaría pendientes que nadie puede resolver.
 */
export function nivelStock(
  producto: ProductoConKit & { stock_minimo: number },
): NivelStock {
  if (disponible(producto) <= 0) return "SIN_STOCK";
  if (esVirtual(producto)) return "NORMAL";
  if (necesitaReposicion(producto)) return "BAJO";
  return "NORMAL";
}

/** Renglón de un pedido, tal como lo necesita el total. */
export interface ItemPedido {
  cantidad: number;
  precio_unit: number;
}

/**
 * Total del pedido. Redondea a 2 decimales al final porque `precio_unit` es
 * `Decimal(10,2)` en la base y la suma en punto flotante arrastra basura
 * (0.1 + 0.2 = 0.30000000000000004): sin el redondeo, `Pedido.total` podría no
 * coincidir con la suma de los `PedidoItem.subtotal` que guarda Postgres.
 *
 * Lista vacía = 0 (un pedido sin renglones no cuesta nada; que no se pueda
 * crear es una regla de la action, no de la aritmética).
 */
export function totalPedido(items: ItemPedido[]): number {
  const bruto = items.reduce((suma, item) => suma + item.cantidad * item.precio_unit, 0);
  return Math.round(bruto * 100) / 100;
}

/**
 * Orden total y determinístico por `producto_id`, ANTI-DEADLOCK.
 *
 * Dos pedidos concurrentes que tocan los mismos productos toman locks de fila
 * en el orden en que los actualizan. Si el pedido A va [cámara, sensor] y el B
 * va [sensor, cámara], cada uno se queda con la fila que el otro necesita y
 * Postgres tiene que matar a uno por deadlock. Ordenando SIEMPRE por el mismo
 * criterio antes de reservar, los dos piden la cámara primero: el segundo
 * espera y después sigue, sin deadlock.
 *
 * Devuelve un array NUEVO (no muta el de entrada) para que el llamador pueda
 * seguir usando el orden original si le sirve para mostrar.
 */
export function ordenarParaReserva<T extends { producto_id: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.producto_id < b.producto_id ? -1 : a.producto_id > b.producto_id ? 1 : 0));
}

/** Renglón tal como se toca el depósito: un producto FÍSICO y sus unidades. */
export interface RenglonStock {
  producto_id: string;
  cantidad: number;
}

/** Receta de un kit, ya proyectada a lo que necesita la expansión. */
export interface RecetaKit {
  componente_id: string;
  cantidad: number;
}

/**
 * Traduce los renglones de un PEDIDO a los renglones del DEPÓSITO.
 *
 * Cada kit virtual se reemplaza por sus componentes (`cantidad del renglón ×
 * cantidad de la receta`) y los productos físicos pasan tal cual. El resultado
 * viene AGRUPADO por producto y ordenado con `ordenarParaReserva`.
 *
 * Agrupar no es cosmético, es la corrección del modelo:
 *
 *   1. Un pedido con un kit "Casa segura" (2 sensores) Y un sensor suelto tiene
 *      que reservar TRES sensores, no dos ni uno. Sin la suma, el segundo
 *      UPDATE pisaría al primero o quedaría corto y el depósito prometería
 *      mercadería que no existe.
 *   2. `ordenarParaReserva` sólo garantiza un orden TOTAL si las claves son
 *      únicas. Dos entradas del mismo producto rompen esa garantía y con ella
 *      la protección anti-deadlock (ver `normalizarItemsPedido`).
 *
 * `recetas` mapea `kit_id → componentes`. Un producto que no está en el mapa
 * (o cuya receta está vacía) es FÍSICO y no se expande.
 *
 * Una cantidad no positiva en la receta se IGNORA en vez de multiplicar por
 * cero: un renglón de 0 unidades no reserva nada y escribirlo ensuciaría el
 * kardex. La disponibilidad de ese kit ya dio 0 en `disponibleDeKit`, así que
 * el pedido no debería haber llegado hasta acá.
 */
export function expandirParaStock(
  items: RenglonStock[],
  recetas: Map<string, RecetaKit[]>,
): RenglonStock[] {
  const acumulado = new Map<string, number>();

  const sumar = (productoId: string, cantidad: number) => {
    if (!Number.isFinite(cantidad) || cantidad <= 0) return;
    acumulado.set(productoId, (acumulado.get(productoId) ?? 0) + cantidad);
  };

  for (const item of items) {
    const receta = recetas.get(item.producto_id);
    if (!receta || receta.length === 0) {
      sumar(item.producto_id, item.cantidad);
      continue;
    }
    for (const parte of receta) {
      sumar(parte.componente_id, item.cantidad * parte.cantidad);
    }
  }

  return ordenarParaReserva(
    [...acumulado].map(([producto_id, cantidad]) => ({ producto_id, cantidad })),
  );
}

export type ResultadoValidacion = { ok: true } | { ok: false; error: string };

/**
 * Techo de unidades de una sola operación. No es un límite del negocio (nadie
 * compra un millón de sensores): es la red contra un cero de más al tipear, que
 * en un ajuste dejaría el depósito con un número absurdo y un movimiento de
 * kardex que lo respalda.
 */
export const MAX_UNIDADES = 999_999;

/** Qué hacer con un conteo del estante. */
export type ResultadoConteo =
  | { tipo: "SIN_CAMBIO" }
  | { tipo: "MOVER"; delta: number }
  | { tipo: "INVALIDO"; error: string };

/**
 * Traduce un CONTEO ("en el estante hay 7") al delta que hay que aplicar.
 *
 * La base es `stockVisto`: el número que el operario TENÍA A LA VISTA cuando
 * contó, no una lectura nueva del servidor. Eso es lo que convierte "contá 7"
 * en "dejá 7" y no en "restá 3 sobre lo que haya ahora".
 *
 * El detalle importa porque el delta viaja solo hasta el UPDATE: si la base
 * fuese una lectura fresca del servidor, dos conteos concurrentes de 7 sobre un
 * stock de 10 calcularían -3 cada uno, el segundo se aplicaría sobre el 7 que
 * dejó el primero y el depósito quedaría en 4 — con un kardex encadenado y
 * coherente, o sea con el error invisible para siempre. Con el número visto como
 * base, el llamador puede exigir ESE valor en el UPDATE (ver `stockEsperado` en
 * `moverStockFisico`) y el segundo conteo aborta en vez de restar de nuevo.
 */
export function resolverConteoStock(
  stockVisto: number,
  unidadesContadas: number,
): ResultadoConteo {
  if (!Number.isInteger(unidadesContadas) || unidadesContadas < 0) {
    return {
      tipo: "INVALIDO",
      error: "El stock contado tiene que ser un número entero de cero para arriba.",
    };
  }
  if (unidadesContadas > MAX_UNIDADES) {
    return { tipo: "INVALIDO", error: "La cantidad es demasiado alta." };
  }
  if (!Number.isInteger(stockVisto) || stockVisto < 0) {
    return {
      tipo: "INVALIDO",
      error: "No se pudo leer el stock que tenías en pantalla. Recargá y volvé a contar.",
    };
  }

  const delta = unidadesContadas - stockVisto;
  return delta === 0 ? { tipo: "SIN_CAMBIO" } : { tipo: "MOVER", delta };
}

/**
 * ¿Se puede mover el stock físico en `delta` unidades?
 *
 * Dos cosas que nunca pueden pasar:
 *   1. stock negativo — el depósito no debe unidades;
 *   2. stock por debajo de lo RESERVADO — habría pedidos con mercadería
 *      prometida que ya no existe, y el cliente se entera recién al no
 *      recibirla.
 *
 * El delta tiene que ser un entero distinto de cero: los productos se cuentan
 * de a uno (a diferencia de `MaterialUsadoOT`, que admite "12,5 metros") y un
 * delta 0 escribiría un movimiento que no mueve nada, ensuciando el kardex.
 */
export function validarAjusteStock(producto: StockProducto, delta: number): ResultadoValidacion {
  if (!Number.isInteger(delta)) {
    return { ok: false, error: "La cantidad tiene que ser un número entero de unidades." };
  }
  if (delta === 0) {
    return { ok: false, error: "El ajuste no cambia nada: la cantidad no puede ser cero." };
  }

  const nuevoStock = producto.stock + delta;

  if (nuevoStock < 0) {
    return {
      ok: false,
      error: `No se puede sacar ${Math.abs(delta)} unidad(es): en el depósito hay ${producto.stock}.`,
    };
  }
  if (nuevoStock < producto.stock_reservado) {
    return {
      ok: false,
      error: `Quedarían ${nuevoStock} unidades y hay ${producto.stock_reservado} reservadas por pedidos sin pagar. Cancelá esos pedidos antes de bajar el stock.`,
    };
  }

  return { ok: true };
}

/**
 * ¿Se puede convertir una RESERVA en salida física? Es lo que pasa cuando se
 * acredita el pago de un pedido: bajan a la vez `stock` y `stock_reservado`.
 *
 * Es una operación distinta de `validarAjusteStock` y por eso tiene su propia
 * función: acá el stock baja pero el invariante `stock_reservado <= stock` no
 * se rompe (los dos bajan lo mismo), y en cambio aparece uno nuevo — no se
 * puede vender más de lo que este pedido tenía apartado. Si `stock_reservado`
 * no alcanza, alguien liberó la reserva en el medio (el barrido de vencidas, una
 * cancelación) y acreditar igual sacaría del depósito mercadería que ya está
 * ofrecida a otro cliente.
 */
export function validarSalidaReservada(
  producto: StockProducto,
  cantidad: number,
): ResultadoValidacion {
  if (!Number.isInteger(cantidad) || cantidad <= 0) {
    return { ok: false, error: "La cantidad a entregar tiene que ser un entero mayor a cero." };
  }
  if (producto.stock_reservado < cantidad) {
    return {
      ok: false,
      error: `La reserva de este producto ya no existe: hay ${producto.stock_reservado} unidad(es) apartadas y el pedido necesita ${cantidad}.`,
    };
  }
  if (producto.stock < cantidad) {
    return {
      ok: false,
      error: `No hay stock físico suficiente: quedan ${producto.stock} unidad(es) y el pedido necesita ${cantidad}.`,
    };
  }
  return { ok: true };
}

/**
 * ¿Se puede DEVOLVER mercadería al depósito? Es el camino inverso de la venta:
 * un pedido ya pagado que se cancela vuelve a sumar unidades al stock físico
 * sin tocar lo reservado (esa reserva se consumió al acreditar).
 *
 * Sólo valida la forma de la cantidad: sumar al depósito nunca rompe un
 * invariante (`stock` sube, `stock_reservado` queda igual, la resta crece).
 */
export function validarDevolucion(cantidad: number): ResultadoValidacion {
  if (!Number.isInteger(cantidad) || cantidad <= 0) {
    return { ok: false, error: "La cantidad a devolver tiene que ser un entero mayor a cero." };
  }
  if (cantidad > MAX_UNIDADES) {
    return { ok: false, error: "La cantidad es demasiado alta." };
  }
  return { ok: true };
}

// ── Composición de kits ─────────────────────────────────────────────────────

/** Unidades de un componente dentro de un kit. Más que esto es un error de tipeo. */
export const MAX_CANTIDAD_COMPONENTE = 999;

/** Lo que hace falta saber del kit y del candidato a componente para decidir. */
export interface DatosComposicionKit {
  kit: {
    id: string;
    /** Existencias propias del kit. Tienen que ser 0 para que pueda ser virtual. */
    stock: number;
    stock_reservado: number;
    /** ¿Este producto ya es parte de otros kits? */
    integraKits: number;
    /**
     * Insumo de OT que descuenta de este producto, si tiene uno vinculado. Un
     * kit no puede tenerlo (ver la regla 5).
     */
    materialVinculado: string | null;
  };
  componente: {
    id: string;
    /** ¿El candidato a componente es a su vez un kit virtual? */
    tieneComponentes: boolean;
  };
  cantidad: number;
}

/**
 * ¿Se puede agregar (o cambiar de cantidad) este componente en este kit?
 *
 * Las cuatro reglas y por qué existen:
 *
 *  1. UN KIT NO ES COMPONENTE DE SÍ MISMO. Sería una receta que se necesita a
 *     sí misma para armarse: `disponibleDeKit` no terminaría nunca.
 *  2. UN KIT CON COMPONENTES NO TIENE STOCK PROPIO. Es la regla central del
 *     modelo (ver la cabecera): con las dos cosas a la vez, las mismas cámaras
 *     se cuentan dos veces. Si el producto tiene existencias, primero hay que
 *     sacarlas del depósito con un ajuste (que deja su movimiento de kardex) y
 *     recién ahí convertirlo en kit.
 *  3. LOS COMPONENTES SON PRODUCTOS FÍSICOS. Un kit dentro de otro kit
 *     obligaría a expandir en cascada al reservar y abriría la puerta a ciclos
 *     (A lleva B, B lleva A). Un solo nivel cubre el caso real —un combo de
 *     SKU sueltos— sin ninguna de las dos complicaciones.
 *  4. UN PRODUCTO QUE YA INTEGRA OTROS KITS NO SE CONVIERTE EN KIT. Es la
 *     regla 3 mirada desde el otro lado: dejarlo pasar armaría el anidamiento
 *     por la puerta de atrás.
 *  5. UN PRODUCTO VINCULADO A UN INSUMO DE OT NO SE CONVIERTE EN KIT. Es la
 *     regla 3 de `validarVinculoMaterial` mirada desde el otro lado, y sin ella
 *     se esquiva invirtiendo el orden: primero vincular, después cargarle la
 *     receta. El resultado sería un vínculo MUERTO —cerrar la OT llegaría a
 *     `moverStockEnTx`, que rechaza todo movimiento sobre un kit— y cada visita
 *     dejaría un faltante irresoluble de un SKU que en el estante está bien.
 */
export function validarComponenteKit({
  kit,
  componente,
  cantidad,
}: DatosComposicionKit): ResultadoValidacion {
  if (kit.id === componente.id) {
    return { ok: false, error: "Un kit no puede llevarse a sí mismo como componente." };
  }
  if (!Number.isInteger(cantidad) || cantidad <= 0) {
    return { ok: false, error: "La cantidad tiene que ser un número entero mayor a cero." };
  }
  if (cantidad > MAX_CANTIDAD_COMPONENTE) {
    return {
      ok: false,
      error: `Un kit no puede llevar más de ${MAX_CANTIDAD_COMPONENTE} unidades del mismo componente.`,
    };
  }
  if (kit.stock > 0 || kit.stock_reservado > 0) {
    return {
      ok: false,
      error: `Este producto tiene ${kit.stock} unidad(es) propias en el depósito. Un kit se arma con sus componentes y no tiene stock propio: descargá esas unidades con un ajuste antes de cargarle la receta.`,
    };
  }
  if (componente.tieneComponentes) {
    return {
      ok: false,
      error: "Ese producto ya es un kit. Los componentes tienen que ser productos con stock propio: cargá sus partes sueltas.",
    };
  }
  if (kit.integraKits > 0) {
    return {
      ok: false,
      error: "Este producto es componente de otro kit, así que no puede ser un kit a su vez. Sacalo de esa receta primero.",
    };
  }
  if (kit.materialVinculado) {
    return {
      ok: false,
      error: `Este producto está vinculado al insumo "${kit.materialVinculado}": cerrar una OT que lo use descuenta de su stock, y un kit no tiene stock propio para descontar. Desvinculalo desde “Insumos de OT” antes de cargarle una receta.`,
    };
  }
  return { ok: true };
}

// ── Puente con el catálogo de insumos de OT ─────────────────────────────────

/** Lo que hace falta saber de los dos lados del vínculo Producto ↔ Material. */
export interface DatosVinculoMaterial {
  producto: {
    id: string;
    /** Material al que este producto ya está vinculado, si tiene alguno. */
    materialIdActual: string | null;
    /** Un kit virtual no tiene existencias que descontar. */
    esVirtual: boolean;
  };
  material: {
    id: string;
    unidad: string;
    /** Producto que ya reclama este material, si hay otro. */
    productoIdActual: string | null;
  };
  /** `unidadAdmiteDecimales` de src/lib/ot-materiales.ts. */
  unidadAdmiteDecimales: boolean;
}

/**
 * ¿Se puede vincular este material de OT con este producto de la tienda?
 *
 * El vínculo existe para una sola cosa: que cerrar una orden descuente del
 * depósito lo que el técnico usó. De ahí salen las tres reglas.
 *
 *  1. ES 1:1 (`Producto.material_id @unique`). Si dos productos apuntaran al
 *     mismo insumo, el cierre de la OT no sabría de cuál descontar.
 *  2. LAS UNIDADES TIENEN QUE SER COHERENTES. Un producto se vende y se cuenta
 *     por unidades ENTERAS (`Producto.stock` es `Int`); un material en "metros"
 *     admite decimales ("usé 12,5 m de cable"). Descontar 12,5 de un entero es
 *     imposible sin inventar la diferencia, así que un material medido en
 *     metros NO se vincula. El cable se sigue cargando en la OT por su costo de
 *     referencia, simplemente no mueve inventario.
 *  3. UN KIT VIRTUAL NO SE VINCULA. No tiene existencias propias que descontar,
 *     y descontar sus componentes al cerrar una OT convertiría "usé un kit" en
 *     una venta encubierta sin pedido.
 */
export function validarVinculoMaterial({
  producto,
  material,
  unidadAdmiteDecimales,
}: DatosVinculoMaterial): ResultadoValidacion {
  if (producto.esVirtual) {
    return {
      ok: false,
      error: "Ese producto es un kit armado con componentes: no tiene stock propio para descontar. Vinculá el material con uno de sus componentes.",
    };
  }
  if (producto.materialIdActual && producto.materialIdActual !== material.id) {
    return {
      ok: false,
      error: "Ese producto ya está vinculado a otro insumo. Desvinculalo primero.",
    };
  }
  if (material.productoIdActual && material.productoIdActual !== producto.id) {
    return {
      ok: false,
      error: "Este insumo ya está vinculado a otro producto. El vínculo es uno a uno.",
    };
  }
  if (unidadAdmiteDecimales) {
    return {
      ok: false,
      error: `Un insumo medido en "${material.unidad}" admite cantidades con decimales y los productos se cuentan por unidades enteras. Sólo se pueden vincular insumos que se cuenten de a uno: si querés medirlo así, elegí "Sin vincular".`,
    };
  }
  return { ok: true };
}
