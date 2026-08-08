# SQL manual — cambios de schema contra Supabase

Este proyecto **no** usa `prisma migrate` contra la base real: hay drift preexistente
documentado (ver `2026-06-24_drift-aditivos.sql`) y datos productivos que no se quieren
tocar. El flujo vigente es:

1. Editar `prisma/schema.prisma` (fuente de verdad del estado deseado) y correr
   `npx prisma generate`.
2. Escribir un archivo nuevo acá: `AAAA-MM-DD_nombre.sql`, **aditivo e idempotente**.
3. Aplicarlo con el runner (o pegarlo en el SQL Editor de Supabase):

   ```bash
   npm run db:sql -- prisma/sql-manual/AAAA-MM-DD_nombre.sql
   # equivalente: npx tsx --env-file=.env.local scripts/aplicar-sql.ts <archivo> [...]
   ```

4. Verificar que no quedó drift nuevo:

   ```bash
   npx prisma db pull --print > /tmp/schema-remoto.prisma
   # comparar a ojo o con diff contra prisma/schema.prisma
   ```

## Convenciones de idempotencia

- `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`.
- Enums nuevos: `DO $$ BEGIN CREATE TYPE ...; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
- Valores nuevos en enums existentes: `ALTER TYPE ... ADD VALUE IF NOT EXISTS '...'`.
  Ojo: el valor nuevo no puede **usarse** (INSERT/UPDATE) en el mismo archivo — el runner
  ejecuta cada archivo como una sola transacción implícita. Separar el uso en otro archivo.
- FKs: bloque `DO $$` chequeando `pg_constraint` (ver `2026-07-02_fases-plan-maestro.sql`).
- Seeds: `INSERT ... ON CONFLICT ... DO NOTHING`.
- Nunca `DROP` de columnas/tablas con datos.
- RLS: `ENABLE ROW LEVEL SECURITY` + `DROP POLICY IF EXISTS` antes de cada `CREATE POLICY`.

## Notas

- El runner usa `DATABASE_URL_UNPOOLED` (conexión directa, no Supavisor) con fallback a
  `DATABASE_URL`.
- Los buckets de Storage no se crean por código en este proyecto: se crean a mano en el
  Dashboard (ver nota en `2026-07-02_ticket-feedback.sql`).
