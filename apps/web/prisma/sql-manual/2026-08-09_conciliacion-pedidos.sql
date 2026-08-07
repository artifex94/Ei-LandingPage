-- ─────────────────────────────────────────────────────────────────────────────
-- Alta ADITIVA — Conciliación bancaria de PEDIDOS de la tienda (PR 6)
--
-- Contexto: el cliente que compra en la tienda puede pagar por transferencia
-- igual que una cuota, y avisa con el mismo código "EI-XXXXXXXXXXXX". Hasta
-- ahora `movimientos_bancarios` solo sabía apuntar a un `pagos.id`: un crédito
-- que correspondía a una venta se podía ver en la pantalla pero no conciliar.
--
-- Es seguro: una sola columna nullable, su índice y su FK, todo bajo guarda.
-- NADA existente se toca ni se borra.
--
-- Impacto funcional al aplicarlo: CERO. La columna nace en NULL para todas las
-- filas y el matcheo de cuotas sigue exactamente igual.
--
-- ⚠ ORDEN DE DESPLIEGUE — este archivo va ANTES del deploy del build que lo
-- acompaña: `conciliarMovimientos` escribe `pedido_id` y la vista de
-- conciliación lo lee.
--
-- Requiere aplicado antes: 2026-08-08_tienda.sql (crea `pedidos`).
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-09_conciliacion-pedidos.sql
-- (o Supabase → SQL Editor → pegar y ejecutar).
-- ─────────────────────────────────────────────────────────────────────────────

-- Un movimiento bancario concilia contra UNA cuota (`pago_id`) o contra UNA
-- venta (`pedido_id`), nunca contra las dos: son dos cobros distintos y el
-- importe de la transferencia es uno solo. La app lo garantiza escribiendo una
-- sola de las dos columnas por movimiento; el CHECK de abajo es la red.
ALTER TABLE "movimientos_bancarios" ADD COLUMN IF NOT EXISTS "pedido_id" TEXT;

CREATE INDEX IF NOT EXISTS "movimientos_bancarios_pedido_id_idx"
  ON "movimientos_bancarios"("pedido_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'movimientos_bancarios_pedido_id_fkey') THEN
    ALTER TABLE "movimientos_bancarios"
      ADD CONSTRAINT "movimientos_bancarios_pedido_id_fkey"
      FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'movimientos_bancarios_un_solo_cobro') THEN
    ALTER TABLE "movimientos_bancarios"
      ADD CONSTRAINT "movimientos_bancarios_un_solo_cobro"
      CHECK ("pago_id" IS NULL OR "pedido_id" IS NULL);
  END IF;
END$$;
