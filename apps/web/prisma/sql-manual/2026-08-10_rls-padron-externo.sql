-- ═══════════════════════════════════════════════════════════════════════════════
-- RLS — Padrón externo: importaciones, filas crudas y vínculos
--
-- QUÉ HAY EN ESTAS TABLAS, DICHO SIN EUFEMISMOS: el LIBRO DE DEUDAS COMPLETO de
-- la empresa. `filas_externas` tiene, cliente por cliente, cuánto debe, de qué
-- mes y desde cuándo lo arrastra; `importaciones_externas` el total adeudado de
-- cada corrida; `vinculos_externos` las notas internas de por qué a tal contacto
-- se lo dio por descartado. Un titular no tiene nada que hacer ahí, NI SIQUIERA
-- LEYENDO: vería la mora de sus vecinos. Por eso las tres quedan cerradas a
-- `anon` y a `authenticated`, con una única policy de SELECT para ADMIN.
--
-- Recordatorio de alcance (ver src/lib/auth/session.ts): las RLS NO son la
-- frontera de autorización de esta app. Prisma se conecta con el rol del pooler
-- y el cliente admin de Supabase usa service_role: los dos las ignoran. La
-- frontera real son los guards del código (`accionAdmin`, `requireCapacidad`).
-- Estas policies protegen el acceso DIRECTO desde el browser con la anon key,
-- que es pública y viaja en el bundle.
--
-- SIN POLICY DE ESCRITURA, a propósito. Lo único que escribe estas tablas es
-- `scripts/auditar-padron.ts --aplicar`, que va por Prisma (rol dueño, ignora la
-- RLS), y en la Fase 2 lo hará una Server Action por el mismo camino. Mismo
-- criterio que `movimientos_stock` en 2026-08-08_rls-tienda.sql: un `FOR ALL`
-- por PostgREST le daría a un usuario logueado DELETE sobre el histórico que
-- existe justamente para auditarlo.
--
-- Por qué hay REVOKE además de policies: en Supabase las tablas nuevas heredan
-- del default ACL de `postgres` permisos completos para `anon` y
-- `authenticated`, así que PostgREST las publica y la RLS queda como único
-- filtro. Los dos mecanismos van juntos.
--
-- Mismo patrón idempotente que 2026-08-08_rls-tienda.sql: ENABLE +
-- DROP POLICY IF EXISTS + CREATE POLICY, así el archivo se puede volver a correr
-- sin error.
--
-- Correr DESPUÉS de 2026-08-10_padron-externo.sql (las tablas tienen que existir).
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-10_rls-padron-externo.sql
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── 1. Habilitar RLS ─────────────────────────────────────────────────────────

ALTER TABLE importaciones_externas ENABLE ROW LEVEL SECURITY;
ALTER TABLE filas_externas         ENABLE ROW LEVEL SECURITY;
ALTER TABLE vinculos_externos      ENABLE ROW LEVEL SECURITY;

-- ── 2. Limpiar policies anteriores (idempotente) ─────────────────────────────

DROP POLICY IF EXISTS "admin_ver_importacion_externa" ON importaciones_externas;
DROP POLICY IF EXISTS "admin_ver_fila_externa"        ON filas_externas;
DROP POLICY IF EXISTS "admin_ver_vinculo_externo"     ON vinculos_externos;

-- ── 3. Cerrar el acceso por PostgREST ────────────────────────────────────────
-- `anon` pierde todo y no recupera nada: no hay ninguna lectura de estas tablas
-- que tenga sentido sin sesión. `authenticated` conserva sólo el SELECT, y la
-- policy de abajo lo acota a los ADMIN.

REVOKE ALL ON importaciones_externas FROM anon, authenticated;
REVOKE ALL ON filas_externas         FROM anon, authenticated;
REVOKE ALL ON vinculos_externos      FROM anon, authenticated;

GRANT SELECT ON importaciones_externas TO authenticated;
GRANT SELECT ON filas_externas         TO authenticated;
GRANT SELECT ON vinculos_externos      TO authenticated;

-- ── 4. Una sola policy por tabla: SELECT para ADMIN ──────────────────────────
-- Al no existir ninguna otra policy, la RLS le niega TODO al resto (las policies
-- son permisivas, y lo que no se permite se deniega). El staff no-ADMIN tampoco
-- entra: el libro de deudas es información de dueño, no de operación diaria —
-- ni el monitoreo ni el técnico necesitan saber cuánto debe cada cliente.

CREATE POLICY "admin_ver_importacion_externa" ON importaciones_externas FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

CREATE POLICY "admin_ver_fila_externa" ON filas_externas FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

CREATE POLICY "admin_ver_vinculo_externo" ON vinculos_externos FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));
