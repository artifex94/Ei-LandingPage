-- ─────────────────────────────────────────────────────────────────────────────
-- Alta ADITIVA — Tienda: catálogo vendible, stock y pedidos (PR 5)
--
-- Contexto: la empresa quiere vender sensores, cámaras y kits desde el portal
-- del cliente, con control de stock automático (un producto se ofrece solo si
-- hay unidades libres). Este archivo crea la mitad de atrás: los SKU, el kardex
-- del depósito y los pedidos. El checkout y la generación de la OT llegan en un
-- PR posterior — las tablas de pedidos quedan creadas y vacías.
--
-- Es seguro: solo CREATE TYPE / CREATE TABLE IF NOT EXISTS / CREATE INDEX IF
-- NOT EXISTS / ADD CONSTRAINT bajo guarda contra pg_constraint. NADA existente
-- se toca ni se borra.
--
-- Impacto funcional al aplicarlo: CERO. Sin filas en `productos` la tienda no
-- ofrece nada, el badge de stock del menú admin cuenta 0 y ningún otro módulo
-- lee estas tablas.
--
-- ⚠ ORDEN DE DESPLIEGUE — este archivo va ANTES del deploy del build que lo
-- acompaña. `contarPendientesAdmin` (src/lib/admin-counts.ts) consulta
-- `productos` dentro del SELECT consolidado que arma los badges del layout
-- admin; si el build sale a producción sin estas tablas, ese SELECT falla al
-- parsear y se cae TODO /admin, no solo el badge.
--
-- Orden de aplicación:
--   1. 2026-08-08_tienda.sql       (este)
--   2. 2026-08-08_rls-tienda.sql
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-08_tienda.sql
-- (o Supabase → SQL Editor → pegar y ejecutar).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1) Enums nuevos ──────────────────────────────────────────────────────────

DO $$
BEGIN
  CREATE TYPE "CategoriaProducto" AS ENUM ('SENSOR', 'CAMARA', 'KIT', 'ACCESORIO', 'DOMOTICA', 'GPS', 'OTRO');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

DO $$
BEGIN
  CREATE TYPE "TipoMovimientoStock" AS ENUM ('INGRESO', 'VENTA', 'AJUSTE', 'DEVOLUCION', 'CONSUMO_OT');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

DO $$
BEGIN
  CREATE TYPE "EstadoPedido" AS ENUM ('PENDIENTE_PAGO', 'PAGADO', 'EN_PREPARACION', 'COMPLETADO', 'CANCELADO');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

-- ── 2) productos — SKU vendibles y stock ─────────────────────────────────────
-- `stock` es lo que hay FÍSICAMENTE en el depósito y `stock_reservado` lo
-- apartado por pedidos que todavía no se pagaron. Lo vendible es la resta.
-- Separado de `materiales_catalogo` a propósito: ése es consumo interno de OT
-- (costo de referencia, cantidades con decimales tipo "metros"), éste es un SKU
-- con precio de venta, stock entero y foto. `material_id` es el puente
-- opcional entre los dos, todavía sin lógica.

CREATE TABLE IF NOT EXISTS "productos" (
  "id"                   TEXT NOT NULL,
  "sku"                  TEXT NOT NULL,
  "nombre"               TEXT NOT NULL,
  "descripcion"          TEXT,
  "categoria"            "CategoriaProducto" NOT NULL,
  "precio_venta"         DECIMAL(10,2) NOT NULL,
  "costo_referencia"     DECIMAL(10,2),
  "stock"                INTEGER NOT NULL DEFAULT 0,
  "stock_reservado"      INTEGER NOT NULL DEFAULT 0,
  "stock_minimo"         INTEGER NOT NULL DEFAULT 0,
  "requiere_instalacion" BOOLEAN NOT NULL DEFAULT true,
  "imagen_url"           TEXT,
  "activo"               BOOLEAN NOT NULL DEFAULT true,
  "material_id"          TEXT,
  "created_at"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMP(3) NOT NULL,

  CONSTRAINT "productos_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "productos_sku_key" ON "productos"("sku");
CREATE UNIQUE INDEX IF NOT EXISTS "productos_material_id_key" ON "productos"("material_id");
CREATE INDEX IF NOT EXISTS "productos_activo_categoria_idx" ON "productos"("activo", "categoria");

-- Invariantes del stock. La app ya los valida (`validarAjusteStock` en
-- src/lib/stock.ts) y escribe con un UPDATE condicional, pero eso solo protege
-- a quien pasa por la app: un SQL a mano, un script de importación o dos
-- escrituras concurrentes que le ganan la carrera al read-then-write llegarían
-- igual al estado inválido. Estos CHECK son la última red.
--
--   stock >= 0            el depósito no debe unidades;
--   stock_reservado >= 0  no se puede "des-reservar" de más;
--   stock_reservado <= stock  no se puede prometer mercadería que no existe.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'productos_stock_no_negativo') THEN
    ALTER TABLE "productos" ADD CONSTRAINT "productos_stock_no_negativo" CHECK ("stock" >= 0);
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'productos_reservado_no_negativo') THEN
    ALTER TABLE "productos" ADD CONSTRAINT "productos_reservado_no_negativo" CHECK ("stock_reservado" >= 0);
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'productos_reservado_menor_igual_stock') THEN
    ALTER TABLE "productos"
      ADD CONSTRAINT "productos_reservado_menor_igual_stock" CHECK ("stock_reservado" <= "stock");
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'productos_material_id_fkey') THEN
    ALTER TABLE "productos"
      ADD CONSTRAINT "productos_material_id_fkey"
      FOREIGN KEY ("material_id") REFERENCES "materiales_catalogo"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 3) movimientos_stock — kardex del stock FÍSICO ───────────────────────────
-- Una fila por movimiento, con el stock ANTES y DESPUÉS, para poder auditar el
-- histórico sin recalcular nada. `cantidad` va CON SIGNO (+ entradas,
-- − salidas), así la suma de la columna reconstruye el stock actual.
--
-- Las RESERVAS no entran acá: viven en `productos.stock_reservado` y no son un
-- movimiento del depósito. Un pedido abandonado no deja rastro en el kardex.
--
-- `pedido_id` y `ot_id` son columnas PLANAS (sin FK), igual que
-- `factura_items.cuenta_id`: el movimiento es un asiento histórico y no se
-- re-resuelve. Además `pedido_id` tiene que sobrevivir al borrado del pedido —
-- una salida de mercadería ocurrió aunque el pedido ya no esté.

CREATE TABLE IF NOT EXISTS "movimientos_stock" (
  "id"             TEXT NOT NULL,
  "producto_id"    TEXT NOT NULL,
  "tipo"           "TipoMovimientoStock" NOT NULL,
  "cantidad"       INTEGER NOT NULL,
  "stock_antes"    INTEGER NOT NULL,
  "stock_despues"  INTEGER NOT NULL,
  "motivo"         TEXT,
  "pedido_id"      TEXT,
  "ot_id"          TEXT,
  "registrado_por" TEXT NOT NULL,
  "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "movimientos_stock_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "movimientos_stock_producto_id_created_at_idx"
  ON "movimientos_stock"("producto_id", "created_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'movimientos_stock_producto_id_fkey') THEN
    ALTER TABLE "movimientos_stock"
      ADD CONSTRAINT "movimientos_stock_producto_id_fkey"
      FOREIGN KEY ("producto_id") REFERENCES "productos"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 4) pedidos — compras del cliente en la tienda ────────────────────────────
-- Vacía hasta el PR del checkout. `numero` es el correlativo legible (mismo
-- patrón que `ordenes_trabajo.numero`); SERIAL crea la secuencia
-- `pedidos_numero_seq` y la cablea como DEFAULT.
--
-- `ref_externa` es UNIQUE para que el webhook de la pasarela sea idempotente
-- (mismo criterio que `pagos.ref_externa`), y `ot_id` es UNIQUE para que el
-- claim atómico pedido → OT tenga un único ganador.

CREATE TABLE IF NOT EXISTS "pedidos" (
  "id"                 TEXT NOT NULL,
  "numero"             SERIAL NOT NULL,
  "perfil_id"          TEXT NOT NULL,
  "cuenta_id"          TEXT,
  "estado"             "EstadoPedido" NOT NULL DEFAULT 'PENDIENTE_PAGO',
  "total"              DECIMAL(12,2) NOT NULL,
  "metodo"             "MetodoPago",
  "ref_externa"        TEXT,
  "pagado_en"          TIMESTAMP(3),
  "reserva_expira"     TIMESTAMP(3),
  "ot_id"              TEXT,
  "factura_id"         TEXT,
  "direccion_entrega"  TEXT,
  "notas_cliente"      TEXT,
  "notas_admin"        TEXT,
  "motivo_cancelacion" TEXT,
  "created_at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMP(3) NOT NULL,

  CONSTRAINT "pedidos_pkey" PRIMARY KEY ("id")
);

-- Red de seguridad de la secuencia: si la tabla ya existía de una corrida
-- anterior sin el SERIAL (o alguien la creó a mano), esto la deja igual que
-- como la declara schema.prisma en vez de fallar al primer INSERT sin `numero`.
CREATE SEQUENCE IF NOT EXISTS "pedidos_numero_seq" OWNED BY "pedidos"."numero";
ALTER TABLE "pedidos" ALTER COLUMN "numero" SET DEFAULT nextval('pedidos_numero_seq');
-- `is_called = false`: el próximo nextval devuelve EXACTAMENTE este valor. Con
-- la tabla vacía el primer pedido es el Nº 1; con filas ya cargadas, sigue
-- después del último. Con `true` se saltearía el 1 en una base nueva.
SELECT setval('pedidos_numero_seq', COALESCE((SELECT max("numero") FROM "pedidos"), 0) + 1, false);

CREATE UNIQUE INDEX IF NOT EXISTS "pedidos_numero_key" ON "pedidos"("numero");
CREATE UNIQUE INDEX IF NOT EXISTS "pedidos_ref_externa_key" ON "pedidos"("ref_externa");
CREATE UNIQUE INDEX IF NOT EXISTS "pedidos_ot_id_key" ON "pedidos"("ot_id");
CREATE INDEX IF NOT EXISTS "pedidos_perfil_id_idx" ON "pedidos"("perfil_id");
CREATE INDEX IF NOT EXISTS "pedidos_estado_idx" ON "pedidos"("estado");
-- Barrido de reservas vencidas: filtra por estado y ordena por vencimiento.
CREATE INDEX IF NOT EXISTS "pedidos_estado_reserva_expira_idx"
  ON "pedidos"("estado", "reserva_expira");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedidos_perfil_id_fkey') THEN
    ALTER TABLE "pedidos"
      ADD CONSTRAINT "pedidos_perfil_id_fkey"
      FOREIGN KEY ("perfil_id") REFERENCES "perfiles"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedidos_cuenta_id_fkey') THEN
    ALTER TABLE "pedidos"
      ADD CONSTRAINT "pedidos_cuenta_id_fkey"
      FOREIGN KEY ("cuenta_id") REFERENCES "cuentas"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedidos_ot_id_fkey') THEN
    ALTER TABLE "pedidos"
      ADD CONSTRAINT "pedidos_ot_id_fkey"
      FOREIGN KEY ("ot_id") REFERENCES "ordenes_trabajo"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedidos_factura_id_fkey') THEN
    ALTER TABLE "pedidos"
      ADD CONSTRAINT "pedidos_factura_id_fkey"
      FOREIGN KEY ("factura_id") REFERENCES "facturas"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 5) pedido_items — renglones del pedido ───────────────────────────────────
-- SNAPSHOT: `descripcion` y `precio_unit` se congelan al crear el pedido, así
-- un cambio de precio posterior no reescribe lo que el cliente aceptó pagar
-- (mismo criterio que `pago_items`). La suma de los subtotales es igual a
-- `pedidos.total`.

CREATE TABLE IF NOT EXISTS "pedido_items" (
  "id"          TEXT NOT NULL,
  "pedido_id"   TEXT NOT NULL,
  "producto_id" TEXT NOT NULL,
  "descripcion" TEXT NOT NULL,
  "cantidad"    INTEGER NOT NULL,
  "precio_unit" DECIMAL(10,2) NOT NULL,
  "subtotal"    DECIMAL(10,2) NOT NULL,

  CONSTRAINT "pedido_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "pedido_items_pedido_id_idx" ON "pedido_items"("pedido_id");

-- Un renglón de cero (o negativo) unidades reservaría y cobraría cosas
-- absurdas. Se valida en la app al armar el pedido; acá queda el piso.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedido_items_cantidad_positiva') THEN
    ALTER TABLE "pedido_items"
      ADD CONSTRAINT "pedido_items_cantidad_positiva" CHECK ("cantidad" > 0);
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedido_items_pedido_id_fkey') THEN
    ALTER TABLE "pedido_items"
      ADD CONSTRAINT "pedido_items_pedido_id_fkey"
      FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

-- ON DELETE RESTRICT: un producto con ventas históricas NO se borra. Para
-- sacarlo de la tienda está `activo = false`, que no toca el histórico.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedido_items_producto_id_fkey') THEN
    ALTER TABLE "pedido_items"
      ADD CONSTRAINT "pedido_items_producto_id_fkey"
      FOREIGN KEY ("producto_id") REFERENCES "productos"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END$$;
