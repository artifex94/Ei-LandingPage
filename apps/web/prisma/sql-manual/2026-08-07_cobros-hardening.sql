-- ─────────────────────────────────────────────────────────────────────────────
-- Alta ADITIVA — Hardening de cobros (PR tesorería)
--
-- Contexto: igual que en 2026-07-02_fases-plan-maestro.sql, `npx prisma db
-- push` no se puede correr a secas contra la DB de Supabase porque el schema
-- tiene drift preexistente y no relacionado (ver
-- prisma/sql-manual/2026-06-24_drift-aditivos.sql) que dispararía
-- --accept-data-loss y arrastraría esos drops ajenos. Este script aplica SOLO
-- lo aditivo de este cambio.
--
-- Es seguro: solo ADD COLUMN (nullable) + índice + backfill + seed opcional,
-- nada existente se toca ni se borra. Idempotente (se puede correr más de una
-- vez sin error).
--
-- Cómo correrlo: Supabase → SQL Editor → pegar y ejecutar. (O psql con la
-- connection string del proyecto.) Correr ANTES de deployar este cambio: el
-- código nuevo escribe/lee `pagos.procesando_desde` (webhooks, portal y
-- barrido diario) y fallaría si la columna no existe.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1) Columna procesando_desde: desde cuándo un pago está PROCESANDO (aviso de
--    transferencia, intención de Talo o discrepancia de monto de webhook).
ALTER TABLE "pagos"
  ADD COLUMN IF NOT EXISTS "procesando_desde" TIMESTAMP(3);

-- 2) Índice para el barrido diario (busca PROCESANDO con procesando_desde viejo).
CREATE INDEX IF NOT EXISTS "pagos_estado_procesando_desde_idx"
  ON "pagos"("estado", "procesando_desde");

-- 3) Backfill: los PROCESANDO existentes toman su updated_at como inicio del
--    período de verificación (proxy razonable — avisarTransferencia era la
--    última escritura sobre esas filas).
UPDATE "pagos"
SET "procesando_desde" = "updated_at"
WHERE "estado" = 'PROCESANDO' AND "procesando_desde" IS NULL;

-- 4) Seed opcional del parámetro de negocio DIAS_VENCE_AVISO_TRANSFERENCIA.
--    Si no existe la fila, rige el fallback hardcodeado (5) — este seed solo
--    hace visible/editable el valor en /admin/configuracion desde el día 1.
INSERT INTO "parametros_negocio" ("clave", "valor", "tipo", "categoria", "descripcion", "updated_at")
VALUES (
  'DIAS_VENCE_AVISO_TRANSFERENCIA',
  '5',
  'INT',
  'cobranza',
  'Días que un aviso de transferencia puede quedar en verificación (PROCESANDO) antes de que el barrido diario lo revierta.',
  NOW()
)
ON CONFLICT ("clave") DO NOTHING;
