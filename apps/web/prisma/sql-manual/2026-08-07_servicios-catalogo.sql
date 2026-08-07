-- ─────────────────────────────────────────────────────────────────────────────
-- Alta ADITIVA — Catálogo de servicios y precio compuesto (PR 3)
--
-- Contexto: hasta acá el abono de una cuenta era un único número
-- (`cuentas.costo_mensual`, null = tarifa estándar de `tarifas_historico`). El
-- modelo comercial nuevo suma addons sobre ese abono (SmartPanics base/full,
-- expansión de dispositivos, módulos operados por SoftGuard) y eso necesita
-- tablas propias.
--
-- Es seguro: solo CREATE TYPE / CREATE TABLE / ADD COLUMN nullable / ADD VALUE
-- de enum. NADA existente se toca ni se borra, y `cuentas` no se modifica: la
-- migración de las cuentas al catálogo va en un PR posterior.
--
-- Impacto funcional al aplicarlo: CERO. Las tablas quedan vacías y, sin filas
-- en `cuenta_servicios`, `conceptosDeCuenta` (src/lib/tarifario.ts) sigue
-- devolviendo el concepto de siempre. El seed del catálogo va en el archivo
-- SEPARADO 2026-08-07_servicios-seed.sql — un valor de enum recién agregado no
-- se puede USAR en la misma transacción, y el runner ejecuta cada archivo como
-- una sola transacción implícita.
--
-- Orden de aplicación:
--   1. 2026-08-07_servicios-catalogo.sql   (este)
--   2. 2026-08-07_servicios-seed.sql
--   3. 2026-08-07_rls-servicios.sql
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-07_servicios-catalogo.sql
-- (o Supabase → SQL Editor → pegar y ejecutar).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1) Enums nuevos ──────────────────────────────────────────────────────────

DO $$
BEGIN
  CREATE TYPE "TipoServicio" AS ENUM ('ABONO_BASE', 'ADDON', 'APP_MODULO');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

DO $$
BEGIN
  CREATE TYPE "AmbitoServicio" AS ENUM ('CUENTA', 'TITULAR');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

DO $$
BEGIN
  CREATE TYPE "EstadoContratacion" AS ENUM ('SOLICITADA', 'ACTIVA', 'CANCELADA');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

DO $$
BEGIN
  CREATE TYPE "OrigenContratacion" AS ENUM ('ADMIN', 'PORTAL', 'MIGRACION');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

-- Clientes "solo app": contratan SmartPanics sin instalación física y después
-- compran el panel de alarma. `BEFORE 'OTRO'` mantiene el orden del enum igual
-- al de schema.prisma para que `prisma db pull` no muestre drift.
ALTER TYPE "CategoriaCuenta" ADD VALUE IF NOT EXISTS 'APP_SMARTPANICS' BEFORE 'OTRO';

-- ── 2) servicios — catálogo comercial ────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "servicios" (
  "id"                 TEXT NOT NULL,
  "codigo"             TEXT NOT NULL,
  "nombre"             TEXT NOT NULL,
  "descripcion"        TEXT,
  "tipo"               "TipoServicio" NOT NULL,
  "ambito"             "AmbitoServicio" NOT NULL DEFAULT 'CUENTA',
  "grupo_exclusivo"    TEXT,
  "requiere_codigo"    TEXT,
  "facturable"         BOOLEAN NOT NULL DEFAULT true,
  "contratable_online" BOOLEAN NOT NULL DEFAULT false,
  "permite_cantidad"   BOOLEAN NOT NULL DEFAULT false,
  "metadata"           TEXT,
  "orden"              INTEGER NOT NULL DEFAULT 0,
  "activo"             BOOLEAN NOT NULL DEFAULT true,
  "created_at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMP(3) NOT NULL,

  CONSTRAINT "servicios_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "servicios_codigo_key" ON "servicios"("codigo");
CREATE INDEX IF NOT EXISTS "servicios_activo_tipo_idx" ON "servicios"("activo", "tipo");

-- ── 3) servicio_precios — historial de precios de lista ──────────────────────
-- Espejo de `tarifas_historico` pero por servicio. Un servicio SIN filas acá es
-- "a cotizar" (SP_ACCESOS, SP_FLOTA): el precio se acuerda caso por caso y se
-- guarda en cuenta_servicios.precio_pactado.

CREATE TABLE IF NOT EXISTS "servicio_precios" (
  "id"            TEXT NOT NULL,
  "servicio_id"   TEXT NOT NULL,
  "monto"         DECIMAL(10,2) NOT NULL,
  "vigente_desde" DATE NOT NULL,
  "creado_por"    TEXT NOT NULL,
  "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "servicio_precios_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "servicio_precios_servicio_id_vigente_desde_key"
  ON "servicio_precios"("servicio_id", "vigente_desde");
CREATE INDEX IF NOT EXISTS "servicio_precios_servicio_id_vigente_desde_idx"
  ON "servicio_precios"("servicio_id", "vigente_desde");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'servicio_precios_servicio_id_fkey') THEN
    ALTER TABLE "servicio_precios"
      ADD CONSTRAINT "servicio_precios_servicio_id_fkey"
      FOREIGN KEY ("servicio_id") REFERENCES "servicios"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 4) cuenta_servicios — contrataciones ─────────────────────────────────────
-- `cuenta_id` es la cuenta PORTADORA: la instalación donde se COBRA el
-- concepto. Para servicios de ámbito CUENTA es la cuenta que lo usa; para los
-- de ámbito TITULAR (SmartPanics) es cualquiera de las cuentas del cliente,
-- porque la app es una sola para todas sus instalaciones.

CREATE TABLE IF NOT EXISTS "cuenta_servicios" (
  "id"             TEXT NOT NULL,
  "cuenta_id"      TEXT NOT NULL,
  "servicio_id"    TEXT NOT NULL,
  "cantidad"       INTEGER NOT NULL DEFAULT 1,
  "precio_pactado" DECIMAL(10,2),
  "estado"         "EstadoContratacion" NOT NULL DEFAULT 'ACTIVA',
  "origen"         "OrigenContratacion" NOT NULL DEFAULT 'ADMIN',
  "vigente_desde"  DATE NOT NULL,
  "vigente_hasta"  DATE,
  "solicitado_por" TEXT,
  "confirmado_por" TEXT,
  "notas"          TEXT,
  "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMP(3) NOT NULL,

  CONSTRAINT "cuenta_servicios_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "cuenta_servicios_cuenta_id_vigente_hasta_idx"
  ON "cuenta_servicios"("cuenta_id", "vigente_hasta");
CREATE INDEX IF NOT EXISTS "cuenta_servicios_servicio_id_idx"
  ON "cuenta_servicios"("servicio_id");
CREATE INDEX IF NOT EXISTS "cuenta_servicios_estado_idx"
  ON "cuenta_servicios"("estado");

-- Índice único PARCIAL: un mismo servicio no puede estar vigente dos veces en
-- la misma cuenta. No es representable en schema.prisma (necesita WHERE), igual
-- que pasa con candidatos_suspension — ver el comentario del modelo
-- CuentaServicio. El chequeo de aplicación vive en `validarContratacion`
-- (src/lib/tarifario.ts); este índice es la red de seguridad.
CREATE UNIQUE INDEX IF NOT EXISTS "cuenta_servicios_vigente_key"
  ON "cuenta_servicios" ("cuenta_id", "servicio_id")
  WHERE "vigente_hasta" IS NULL AND "estado" <> 'CANCELADA';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cuenta_servicios_cuenta_id_fkey') THEN
    ALTER TABLE "cuenta_servicios"
      ADD CONSTRAINT "cuenta_servicios_cuenta_id_fkey"
      FOREIGN KEY ("cuenta_id") REFERENCES "cuentas"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cuenta_servicios_servicio_id_fkey') THEN
    ALTER TABLE "cuenta_servicios"
      ADD CONSTRAINT "cuenta_servicios_servicio_id_fkey"
      FOREIGN KEY ("servicio_id") REFERENCES "servicios"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 5) pago_items — desglose del importe de un pago ──────────────────────────
-- Snapshot: descripción y precio se congelan al crear el pago. La suma de los
-- subtotales de un pago es igual a `pagos.importe`.

CREATE TABLE IF NOT EXISTS "pago_items" (
  "id"          TEXT NOT NULL,
  "pago_id"     TEXT NOT NULL,
  "servicio_id" TEXT,
  "descripcion" TEXT NOT NULL,
  "cantidad"    INTEGER NOT NULL DEFAULT 1,
  "precio_unit" DECIMAL(10,2) NOT NULL,
  "subtotal"    DECIMAL(10,2) NOT NULL,

  CONSTRAINT "pago_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "pago_items_pago_id_idx" ON "pago_items"("pago_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pago_items_pago_id_fkey') THEN
    ALTER TABLE "pago_items"
      ADD CONSTRAINT "pago_items_pago_id_fkey"
      FOREIGN KEY ("pago_id") REFERENCES "pagos"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pago_items_servicio_id_fkey') THEN
    ALTER TABLE "pago_items"
      ADD CONSTRAINT "pago_items_servicio_id_fkey"
      FOREIGN KEY ("servicio_id") REFERENCES "servicios"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 6) factura_items — trazabilidad hacia el catálogo ────────────────────────
-- Columnas planas sin FK (igual que `cuenta_id`): el ítem de factura es un
-- snapshot fiscal y nunca se re-resuelve contra el catálogo. `servicio_id`
-- queda en null en los ítems del abono legacy; `pedido_id` lo empieza a usar un
-- PR posterior.

ALTER TABLE "factura_items" ADD COLUMN IF NOT EXISTS "servicio_id" TEXT;
ALTER TABLE "factura_items" ADD COLUMN IF NOT EXISTS "pedido_id"   TEXT;
