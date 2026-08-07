-- ═══════════════════════════════════════════════════════════════════════════════
-- RLS — Catálogo de servicios y contrataciones (PR 3)
--
-- Mismo patrón que infra/database/rls-fase3.sql: ENABLE + DROP POLICY IF EXISTS
-- + CREATE POLICY, así el archivo se puede volver a correr sin error.
--
-- Correr DESPUÉS de 2026-08-07_servicios-catalogo.sql (las tablas tienen que
-- existir). Reglas:
--   - servicios / servicio_precios: los lee cualquier usuario autenticado (es
--     el catálogo comercial que se muestra en el portal); los escribe solo ADMIN.
--   - cuenta_servicios: el cliente ve las contrataciones de SUS cuentas.
--   - pago_items: el cliente ve el detalle de SUS pagos (pago → cuenta → perfil).
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-07_rls-servicios.sql
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── 1. Habilitar RLS ─────────────────────────────────────────────────────────

ALTER TABLE servicios        ENABLE ROW LEVEL SECURITY;
ALTER TABLE servicio_precios ENABLE ROW LEVEL SECURITY;
ALTER TABLE cuenta_servicios ENABLE ROW LEVEL SECURITY;
ALTER TABLE pago_items       ENABLE ROW LEVEL SECURITY;

-- ── 2. Limpiar policies anteriores (idempotente) ─────────────────────────────

DROP POLICY IF EXISTS "todos_ver_servicio"            ON servicios;
DROP POLICY IF EXISTS "admin_escribir_servicio"       ON servicios;

DROP POLICY IF EXISTS "todos_ver_servicio_precio"     ON servicio_precios;
DROP POLICY IF EXISTS "admin_escribir_servicio_precio" ON servicio_precios;

DROP POLICY IF EXISTS "admin_all_cuenta_servicio"     ON cuenta_servicios;
DROP POLICY IF EXISTS "cliente_ver_cuenta_servicio"   ON cuenta_servicios;

DROP POLICY IF EXISTS "admin_all_pago_item"           ON pago_items;
DROP POLICY IF EXISTS "cliente_ver_pago_item"         ON pago_items;

-- ═══════════════════════════════════════════════════════════════════════════════
-- SERVICIOS — catálogo comercial (lectura pública para autenticados)
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE POLICY "todos_ver_servicio" ON servicios FOR SELECT TO authenticated
USING (true);

CREATE POLICY "admin_escribir_servicio" ON servicios FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'));

-- ═══════════════════════════════════════════════════════════════════════════════
-- SERVICIO_PRECIOS — historial de precios de lista
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE POLICY "todos_ver_servicio_precio" ON servicio_precios FOR SELECT TO authenticated
USING (true);

CREATE POLICY "admin_escribir_servicio_precio" ON servicio_precios FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'));

-- ═══════════════════════════════════════════════════════════════════════════════
-- CUENTA_SERVICIOS — contrataciones
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE POLICY "admin_all_cuenta_servicio" ON cuenta_servicios FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'));

-- Cliente: ve lo contratado en sus propias cuentas (solo lectura; las altas del
-- portal pasan por Server Actions, no por escritura directa desde el browser).
CREATE POLICY "cliente_ver_cuenta_servicio" ON cuenta_servicios FOR SELECT TO authenticated
USING (cuenta_id IN (SELECT id FROM cuentas WHERE perfil_id = auth.uid()::text));

-- ═══════════════════════════════════════════════════════════════════════════════
-- PAGO_ITEMS — desglose del importe de cada pago
-- ═══════════════════════════════════════════════════════════════════════════════

CREATE POLICY "admin_all_pago_item" ON pago_items FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()::text AND rol = 'ADMIN'));

-- Cliente: ve el detalle de sus pagos (pago → cuenta → perfil).
CREATE POLICY "cliente_ver_pago_item" ON pago_items FOR SELECT TO authenticated
USING (
  pago_id IN (
    SELECT p.id
    FROM pagos p
    JOIN cuentas c ON c.id = p.cuenta_id
    WHERE c.perfil_id = auth.uid()::text
  )
);
