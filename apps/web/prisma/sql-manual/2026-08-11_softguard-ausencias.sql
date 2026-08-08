-- ─────────────────────────────────────────────────────────────────────────────
-- Alta ADITIVA — SoftGuard: recorrido inverso del sync (cuentas ausentes)
--
-- Contexto: `syncCuentasWebApi` (src/lib/softguard/sync.ts) solo recorría las
-- cuentas que la central DEVUELVE. Las cuentas del portal que SoftGuard dejó de
-- listar nunca se tocaban: su proyección `sg_*` envejecía y nadie se enteraba.
-- Y esa ausencia es la señal más fuerte de que una cuenta está realmente de
-- baja — la auditoría del padrón la declaraba inutilizable justamente porque el
-- portal no la registraba.
--
-- Esta columna guarda DESDE CUÁNDO la central dejó de listar la cuenta. Es un
-- timestamp y no un booleano a propósito: el informe de brecha necesita decir
-- "hace 47 días que no aparece", y un hueco de un día no es una baja.
-- El sync la estampa la primera vez que la cuenta falta en una respuesta
-- confiable y la limpia apenas la cuenta vuelve a aparecer.
--
-- Es una SEÑAL, no una decisión: el sync NUNCA cambia `cuentas.estado` por
-- esto. Dar de baja sigue siendo decisión humana.
--
-- Es seguro: solo ADD COLUMN IF NOT EXISTS (nullable, sin default) y
-- CREATE INDEX IF NOT EXISTS. Nada existente se toca ni se borra, ninguna fila
-- se reescribe (una columna nullable sin default no reescribe la tabla en
-- PostgreSQL) y el índice sobre ~194 filas se crea instantáneamente.
-- Idempotente: se puede correr más de una vez sin error.
--
-- Impacto funcional al aplicarlo: CERO. La columna nace en NULL para todas las
-- filas, que es exactamente "la central la sigue listando". Nada cambia hasta
-- que corra el cron con el build nuevo.
--
-- ⚠ ORDEN DE DESPLIEGUE — este archivo va ANTES del deploy del build que lo
-- acompaña, y el margen NO es opcional: sin la columna se rompe MUCHO más que
-- la pantalla nueva. Prisma pide todos los campos escalares de `Cuenta` en
-- cualquier query que devuelva cuentas enteras o que incluya la relación
-- `cuenta`, así que apenas el schema declara `sg_ausente_desde` TODAS esas
-- queries fallan con "column does not exist" — no solo las que la usan.
--
-- Verificado corriendo `npm run build` contra la base sin la columna: fallaron
-- `prisma.cuenta.findMany`, `prisma.cuenta.count` y también
-- `prisma.pago.findMany` (que ni menciona el campo, pero trae la cuenta).
-- Se cae el panel de cuentas y la vista de pagos, no una pantalla suelta.
--
-- El cron POST /api/cron/softguard también la lee y escribe.
--
-- Cómo correrlo: Supabase → SQL Editor → pegar y ejecutar.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1) Columna — Cuenta.sg_ausente_desde (DateTime? → TIMESTAMP(3) nullable)
--
-- Va pegada al resto de la proyección sg_* de `cuentas` (sg_situacion,
-- sg_synced_at, …), que es de solo lectura y la llena el cron desde
-- CuentaByDealer.

ALTER TABLE "cuentas"
  ADD COLUMN IF NOT EXISTS "sg_ausente_desde" TIMESTAMP(3);

-- 2) Índice — @@index([sg_ausente_desde]) del schema
--
-- El informe de brecha y el panel de /admin/sync-softguard filtran por
-- IS NOT NULL y ordenan por antigüedad de la ausencia (la más vieja primero,
-- que es la que más se parece a una baja real).
--
-- Índice común y no parcial A PROPÓSITO: tiene que ser byte a byte el que
-- genera Prisma desde `@@index([sg_ausente_desde])`, con el mismo nombre
-- (`cuentas_sg_ausente_desde_idx`). Un índice parcial (WHERE ... IS NOT NULL)
-- sería más chico, pero le aparecería como drift al próximo `prisma db push`.

CREATE INDEX IF NOT EXISTS "cuentas_sg_ausente_desde_idx"
  ON "cuentas"("sg_ausente_desde");

-- ── Verificación (opcional, solo lectura) ────────────────────────────────────
-- SELECT column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns
--  WHERE table_name = 'cuentas' AND column_name = 'sg_ausente_desde';
--
-- SELECT indexname, indexdef FROM pg_indexes
--  WHERE tablename = 'cuentas' AND indexname = 'cuentas_sg_ausente_desde_idx';
