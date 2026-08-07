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
--   - productos: los lee cualquier usuario autenticado (es la vitrina); los
--     escribe solo el staff (ADMIN o empleado con `puede_instalar`, que es
--     quien maneja el depósito).
--   - pedidos / pedido_items: el cliente ve e inserta LOS SUYOS; el staff todo.
--   - movimientos_stock: solo staff. El kardex expone costos, proveedores y
--     faltantes — el cliente no tiene nada que hacer ahí, ni siquiera leyendo.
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

DROP POLICY IF EXISTS "staff_all_movimiento"      ON movimientos_stock;

DROP POLICY IF EXISTS "staff_all_pedido"          ON pedidos;
DROP POLICY IF EXISTS "cliente_ver_pedido"        ON pedidos;
DROP POLICY IF EXISTS "cliente_crear_pedido"      ON pedidos;

DROP POLICY IF EXISTS "staff_all_pedido_item"     ON pedido_items;
DROP POLICY IF EXISTS "cliente_ver_pedido_item"   ON pedido_items;
DROP POLICY IF EXISTS "cliente_crear_pedido_item" ON pedido_items;

-- ═══════════════════════════════════════════════════════════════════════════════
-- PRODUCTOS — vitrina (lectura para autenticados, escritura solo staff)
-- ═══════════════════════════════════════════════════════════════════════════════

-- El cliente ve el catálogo COMPLETO, incluidos los discontinuados y los que se
-- quedaron sin stock: qué se ofrece lo decide la app (`activo` y `disponible`),
-- no la RLS. Filtrarlo acá escondería filas que la pantalla del admin necesita.
CREATE POLICY "todos_ver_producto" ON productos FOR SELECT TO authenticated
USING (true);

-- Escritura: ADMIN, o empleado con `puede_instalar` (el técnico que maneja el
-- depósito). Es el mismo criterio que `requireCapacidad("puede_instalar")` en
-- src/lib/actions/productos.ts.
CREATE POLICY "staff_escribir_producto" ON productos FOR ALL TO authenticated
USING (
  EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN')
  OR EXISTS (
    SELECT 1 FROM empleados e
    WHERE e.perfil_id = auth.uid()::text AND e.puede_instalar = true
  )
)
WITH CHECK (
  EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN')
  OR EXISTS (
    SELECT 1 FROM empleados e
    WHERE e.perfil_id = auth.uid()::text AND e.puede_instalar = true
  )
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- MOVIMIENTOS_STOCK — kardex del depósito (solo staff, sin acceso de cliente)
-- ═══════════════════════════════════════════════════════════════════════════════
-- Sin policy para el cliente: al no existir ninguna que lo alcance, la RLS le
-- niega TODO (las policies son permisivas, y lo que no se permite se deniega).

CREATE POLICY "staff_all_movimiento" ON movimientos_stock FOR ALL TO authenticated
USING (
  EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN')
  OR EXISTS (
    SELECT 1 FROM empleados e
    WHERE e.perfil_id = auth.uid()::text AND e.puede_instalar = true
  )
)
WITH CHECK (
  EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN')
  OR EXISTS (
    SELECT 1 FROM empleados e
    WHERE e.perfil_id = auth.uid()::text AND e.puede_instalar = true
  )
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- PEDIDOS — el cliente ve e inserta los suyos; el staff, todo
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE POLICY "staff_all_pedido" ON pedidos FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

CREATE POLICY "cliente_ver_pedido" ON pedidos FOR SELECT TO authenticated
USING (perfil_id = auth.uid()::text);

-- INSERT y no UPDATE a propósito: el cliente puede crear SU pedido, pero el
-- estado, el total y el vencimiento de la reserva los mueve el servidor. Con
-- UPDATE podría marcarse un pedido como PAGADO desde el browser.
CREATE POLICY "cliente_crear_pedido" ON pedidos FOR INSERT TO authenticated
WITH CHECK (perfil_id = auth.uid()::text);

-- ═══════════════════════════════════════════════════════════════════════════════
-- PEDIDO_ITEMS — renglones (siguen la visibilidad de su pedido)
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE POLICY "staff_all_pedido_item" ON pedido_items FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

CREATE POLICY "cliente_ver_pedido_item" ON pedido_items FOR SELECT TO authenticated
USING (pedido_id IN (SELECT id FROM pedidos WHERE perfil_id = auth.uid()::text));

CREATE POLICY "cliente_crear_pedido_item" ON pedido_items FOR INSERT TO authenticated
WITH CHECK (pedido_id IN (SELECT id FROM pedidos WHERE perfil_id = auth.uid()::text));
