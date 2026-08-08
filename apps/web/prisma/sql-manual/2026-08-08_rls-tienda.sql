-- ═══════════════════════════════════════════════════════════════════════════════
-- RLS — Tienda: productos, stock y pedidos (PR 5)
--
-- Mismo patrón que 2026-08-07_rls-servicios.sql: ENABLE + DROP POLICY IF EXISTS
-- + CREATE POLICY, así el archivo se puede volver a correr sin error.
--
-- Correr DESPUÉS de 2026-08-08_tienda.sql (las tablas tienen que existir).
--
-- Recordatorio de alcance (ver src/lib/auth/session.ts): las RLS NO son la
-- frontera de autorización de esta app. Prisma se conecta con el rol del pooler
-- y el cliente admin de Supabase usa service_role: los dos las ignoran. La
-- frontera real son los guards del código (`accionAdmin`, `requireCapacidad`).
-- Estas policies protegen el acceso DIRECTO desde el browser con la anon key —
-- que es exactamente por donde entraría alguien a leer el catálogo desde la
-- tienda, o a espiar los pedidos de otro cliente.
--
-- Reglas:
--   - productos: los lee cualquier usuario autenticado (es la vitrina) PERO sin
--     `costo_referencia`, que es el costo de reposición; escritura solo ADMIN.
--   - pedidos / pedido_items: el cliente SOLO LEE los suyos; el staff, todo. El
--     checkout escribe por Server Action, nunca desde el browser.
--   - movimientos_stock: solo staff. El kardex expone costos, proveedores y
--     faltantes — el cliente no tiene nada que hacer ahí, ni siquiera leyendo.
--
-- Por qué hay GRANT/REVOKE además de policies: en Supabase las tablas nuevas
-- heredan del default ACL de `postgres` permisos completos para `anon` y
-- `authenticated`, así que PostgREST las publica y la RLS queda como único
-- filtro. La RLS filtra FILAS, no COLUMNAS: para que el cliente no lea el costo
-- hace falta un GRANT por columna. Los dos mecanismos van juntos.
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-08_rls-tienda.sql
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── 1. Habilitar RLS ─────────────────────────────────────────────────────────

ALTER TABLE productos         ENABLE ROW LEVEL SECURITY;
ALTER TABLE movimientos_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE pedidos           ENABLE ROW LEVEL SECURITY;
ALTER TABLE pedido_items      ENABLE ROW LEVEL SECURITY;

-- ── 2. Limpiar policies anteriores (idempotente) ─────────────────────────────

DROP POLICY IF EXISTS "todos_ver_producto"        ON productos;
DROP POLICY IF EXISTS "staff_escribir_producto"   ON productos;
DROP POLICY IF EXISTS "admin_escribir_producto"   ON productos;

DROP POLICY IF EXISTS "staff_all_movimiento"      ON movimientos_stock;
DROP POLICY IF EXISTS "staff_ver_movimiento"      ON movimientos_stock;
DROP POLICY IF EXISTS "admin_escribir_movimiento" ON movimientos_stock;

DROP POLICY IF EXISTS "staff_all_pedido"          ON pedidos;
DROP POLICY IF EXISTS "cliente_ver_pedido"        ON pedidos;
DROP POLICY IF EXISTS "cliente_crear_pedido"      ON pedidos;

DROP POLICY IF EXISTS "staff_all_pedido_item"     ON pedido_items;
DROP POLICY IF EXISTS "cliente_ver_pedido_item"   ON pedido_items;
DROP POLICY IF EXISTS "cliente_crear_pedido_item" ON pedido_items;

-- ═══════════════════════════════════════════════════════════════════════════════
-- PRODUCTOS — vitrina (lectura sin costo, escritura solo ADMIN)
-- ═══════════════════════════════════════════════════════════════════════════════

-- Columnas: `costo_referencia` es lo que cuesta REPONER el producto, o sea el
-- margen de la empresa a la vista de cualquier titular logueado con un
-- `GET /rest/v1/productos?select=sku,precio_venta,costo_referencia` y la anon
-- key, que es pública. El mismo archivo cierra `movimientos_stock` porque "el
-- kardex expone costos"; dejarlo abierto acá sería tapar una puerta y abrir la
-- de al lado. La RLS no puede filtrar columnas: hace falta el GRANT por columna.
-- `material_id` tampoco sale: es plomería interna con el catálogo de insumos.
REVOKE ALL ON productos FROM anon, authenticated;
GRANT SELECT (
  id, sku, nombre, descripcion, categoria, precio_venta,
  stock, stock_reservado, stock_minimo, requiere_instalacion,
  imagen_url, activo, created_at, updated_at
) ON productos TO authenticated;

-- El cliente ve el catálogo COMPLETO, incluidos los discontinuados y los que se
-- quedaron sin stock: qué se ofrece lo decide la app (`activo` y `disponible`),
-- no la RLS. Filtrarlo acá escondería filas que la pantalla del admin necesita.
CREATE POLICY "todos_ver_producto" ON productos FOR SELECT TO authenticated
USING (true);

-- Escritura: SOLO ADMIN, y sólo como segunda reja (el REVOKE de arriba ya le
-- sacó el INSERT/UPDATE/DELETE a `authenticated`; si un GRANT futuro se los
-- devuelve, esta policy sigue de pie).
--
-- Antes esta policy era `FOR ALL` para ADMIN **o** empleado con
-- `puede_instalar`, calcada de `requireCapacidad("puede_instalar")`. Estaba mal
-- calcada: la capacidad habilita DOS ACCIONES (ingreso y ajuste), que pasan por
-- `moverStockFisico` y dejan su movimiento de kardex. La policy, en cambio,
-- habilitaba la FILA ENTERA por PostgREST: un `PATCH {"stock": 999}` deja el
-- producto contradiciendo a su propio kardex —el invariante que el modelo
-- declara imposible desde la app— y un `PATCH {"precio_venta": 1}` le da al
-- técnico justo la decisión comercial que el código le niega con `accionAdmin`.
-- El depósito escribe por Prisma (rol dueño, ignora la RLS), así que el staff no
-- pierde nada: le alcanza con el SELECT de `todos_ver_producto`.
CREATE POLICY "admin_escribir_producto" ON productos FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

-- ═══════════════════════════════════════════════════════════════════════════════
-- MOVIMIENTOS_STOCK — kardex del depósito (solo staff, sin acceso de cliente)
-- ═══════════════════════════════════════════════════════════════════════════════
-- Sin policy para el cliente: al no existir ninguna que lo alcance, la RLS le
-- niega TODO (las policies son permisivas, y lo que no se permite se deniega).
--
-- El staff LEE el kardex; escribirlo es exclusivo de `moverStockFisico`, que va
-- por Prisma. Misma corrección que en `productos`: un `FOR ALL` acá le daba al
-- técnico DELETE por PostgREST sobre el histórico que existe justamente para
-- auditarlo.
REVOKE ALL ON movimientos_stock FROM anon, authenticated;
GRANT SELECT ON movimientos_stock TO authenticated;

CREATE POLICY "staff_ver_movimiento" ON movimientos_stock FOR SELECT TO authenticated
USING (
  EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN')
  OR EXISTS (
    SELECT 1 FROM empleados e
    WHERE e.perfil_id = auth.uid()::text AND e.puede_instalar = true
  )
);

CREATE POLICY "admin_escribir_movimiento" ON movimientos_stock FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

-- ═══════════════════════════════════════════════════════════════════════════════
-- PEDIDOS — el cliente LEE los suyos; escribe el servidor
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- El cliente NO inserta. Antes había una policy `cliente_crear_pedido` con
-- `WITH CHECK (perfil_id = auth.uid())` y un comentario que decía elegir INSERT
-- y no UPDATE "porque con UPDATE podría marcarse un pedido como PAGADO desde el
-- browser". No protegía nada: un INSERT fija esas mismas columnas de arranque,
-- así que el pedido podía NACER en PAGADO. Con la anon key (pública) y su propio
-- JWT, un titular podía mandar
--   POST /rest/v1/pedidos {perfil_id: <el suyo>, estado: 'PAGADO', total: 0.01,
--                          pagado_en: '…'}
-- y después renglones a precio 0: un pedido cobrado que nunca se pagó, sin
-- reserva de stock ni movimiento de kardex, listo para que el admin lo prepare.
-- Ninguna columna estaba acotada (`estado`, `total`, `pagado_en`, `ref_externa`,
-- `precio_unit`) y no hay CHECK que ate `total` a la suma de los renglones.
--
-- El permiso además no hacía falta: el checkout es una Server Action con Prisma
-- (rol dueño, ignora la RLS) y ningún código del repo escribe en estas tablas
-- con supabase-js desde el browser. Es el mismo criterio que
-- `cliente_ver_cuenta_servicio` en 2026-08-07_rls-servicios.sql: el cliente lee,
-- el servidor escribe.
--
-- Sin policy de INSERT y con RLS activa, PostgREST rechaza el alta aunque el
-- default ACL de Supabase le haya dado el privilegio.

CREATE POLICY "staff_all_pedido" ON pedidos FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

CREATE POLICY "cliente_ver_pedido" ON pedidos FOR SELECT TO authenticated
USING (perfil_id = auth.uid()::text);

-- ═══════════════════════════════════════════════════════════════════════════════
-- PEDIDO_ITEMS — renglones (siguen la visibilidad de su pedido)
-- ═══════════════════════════════════════════════════════════════════════════════
-- Sin INSERT de cliente, por lo mismo que arriba: `precio_unit` y `subtotal` los
-- fija el servidor con el precio de lista del momento.

CREATE POLICY "staff_all_pedido_item" ON pedido_items FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

CREATE POLICY "cliente_ver_pedido_item" ON pedido_items FOR SELECT TO authenticated
USING (pedido_id IN (SELECT id FROM pedidos WHERE perfil_id = auth.uid()::text));
