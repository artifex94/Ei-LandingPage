-- ─────────────────────────────────────────────────────────────────────────────
-- Alta ADITIVA — Kits con componentes (PR 7)
--
-- Contexto: hasta ahora un "kit" era un `Producto` con stock propio, armado y
-- contado a mano en el estante. Este archivo crea la RECETA: qué productos lo
-- componen y en qué cantidad. Un producto con filas en `producto_componentes`
-- pasa a ser VIRTUAL — no tiene existencias propias, su disponibilidad es
-- `min(floor(disponible(componente) / cantidad))` y venderlo descuenta los
-- componentes (ver src/lib/stock.ts).
--
-- Por qué son excluyentes: con stock propio Y componentes a la vez, las mismas
-- cinco cámaras se cuentan dos veces —como stock de cámara y como stock de
-- kit— y el depósito promete diez. La app lo valida
-- (`validarComponenteKit`) y acá abajo hay un trigger que lo sostiene también
-- para lo que entre por SQL a mano.
--
-- Es seguro: solo CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS /
-- ADD CONSTRAINT bajo guarda contra pg_constraint / CREATE OR REPLACE FUNCTION
-- + DROP TRIGGER IF EXISTS. NADA existente se toca ni se borra.
--
-- Impacto funcional al aplicarlo: CERO. La tabla nace vacía y sin filas ningún
-- producto es virtual: la vitrina, el depósito, la reserva y el cierre de OT se
-- comportan exactamente como hoy.
--
-- ⚠ ORDEN DE DESPLIEGUE — este archivo va ANTES del deploy del build que lo
-- acompaña, por el mismo motivo que 2026-08-08_tienda.sql:
-- `contarPendientesAdmin` (src/lib/admin-counts.ts) ahora consulta
-- `producto_componentes` dentro del SELECT consolidado que arma los badges del
-- layout admin (excluye a los kits del contador de stock bajo). Si el build
-- sale a producción sin esta tabla, ese SELECT falla al parsear y se cae TODO
-- /admin, no solo el badge.
--
-- Orden de aplicación:
--   1. 2026-08-09_kits.sql  (este)
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-09_kits.sql
-- (o Supabase → SQL Editor → pegar y ejecutar).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1) producto_componentes — la receta del kit ──────────────────────────────
-- `cantidad` es INTEGER: los productos se cuentan de a uno (a diferencia de
-- `materiales_usados_ot.cantidad`, que es DECIMAL porque admite "12,5 metros").
--
-- `created_at` acompaña a la fila para poder reconstruir cuándo se armó la
-- receta; la auditoría fina de quién la tocó vive en `audit_log`
-- (KIT_COMPONENTE_AGREGADO / _ACTUALIZADO / _QUITADO).

CREATE TABLE IF NOT EXISTS "producto_componentes" (
  "id"            TEXT NOT NULL,
  "kit_id"        TEXT NOT NULL,
  "componente_id" TEXT NOT NULL,
  "cantidad"      INTEGER NOT NULL,
  "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "producto_componentes_pkey" PRIMARY KEY ("id")
);

-- Un componente entra UNA vez por kit: "2 sensores" es una fila con cantidad 2,
-- no dos filas de 1. Sin esto, `expandirParaStock` (src/lib/stock.ts) igual
-- sumaría bien, pero la pantalla mostraría el mismo producto dos veces y editar
-- una de las dos filas dejaría la receta diciendo dos cosas.
CREATE UNIQUE INDEX IF NOT EXISTS "producto_componentes_kit_id_componente_id_key"
  ON "producto_componentes"("kit_id", "componente_id");

-- Lectura por kit: es la que hace `cargarRecetasDeKits` en cada reserva, venta,
-- liberación y devolución.
CREATE INDEX IF NOT EXISTS "producto_componentes_kit_id_idx"
  ON "producto_componentes"("kit_id");

-- Lectura por componente: "¿este producto integra algún kit?" — lo pregunta la
-- validación antes de convertirlo en kit y el listado del admin.
CREATE INDEX IF NOT EXISTS "producto_componentes_componente_id_idx"
  ON "producto_componentes"("componente_id");

-- ── 2) Invariantes de la receta ──────────────────────────────────────────────

-- Un kit no puede llevarse a sí mismo: sería una receta que se necesita a sí
-- misma para armarse y el cálculo de disponibilidad no terminaría nunca.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'producto_componentes_no_autorreferencia') THEN
    ALTER TABLE "producto_componentes"
      ADD CONSTRAINT "producto_componentes_no_autorreferencia"
      CHECK ("kit_id" <> "componente_id");
  END IF;
END$$;

-- Cero unidades de un componente no significa nada, y negativo menos. La app lo
-- valida (`validarComponenteKit`) y `disponibleDeKit` es fail-closed ante un
-- valor así —devuelve 0 en vez de dividir por cero y ofrecer el kit infinito—,
-- pero el piso va acá.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'producto_componentes_cantidad_positiva') THEN
    ALTER TABLE "producto_componentes"
      ADD CONSTRAINT "producto_componentes_cantidad_positiva" CHECK ("cantidad" > 0);
  END IF;
END$$;

-- ON DELETE CASCADE: borrado el kit, su receta no tiene sentido sola.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'producto_componentes_kit_id_fkey') THEN
    ALTER TABLE "producto_componentes"
      ADD CONSTRAINT "producto_componentes_kit_id_fkey"
      FOREIGN KEY ("kit_id") REFERENCES "productos"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

-- ON DELETE RESTRICT: un producto que integra un kit NO se borra sin sacarlo
-- antes de la receta. Borrarlo en cascada dejaría el kit ofreciéndose con una
-- parte menos y nadie se enteraría. Mismo criterio que
-- `pedido_items_producto_id_fkey`.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'producto_componentes_componente_id_fkey') THEN
    ALTER TABLE "producto_componentes"
      ADD CONSTRAINT "producto_componentes_componente_id_fkey"
      FOREIGN KEY ("componente_id") REFERENCES "productos"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 3) Trigger: kit virtual sin stock propio, y sin anidamiento ──────────────
-- Las dos reglas que un CHECK no puede expresar, porque miran OTRAS filas:
--
--   a) un kit con componentes no tiene stock propio (mira `productos`);
--   b) un componente no puede ser a su vez un kit (mira `producto_componentes`),
--      lo que además hace imposible cualquier ciclo A→B→A.
--
-- `validarComponenteKit` (src/lib/stock.ts) ya las valida, pero eso sólo
-- protege a quien pasa por la app: un SQL a mano, un script de importación o
-- dos escrituras concurrentes que le ganan la carrera al read-then-write llegan
-- igual al estado inválido. Mismo patrón que
-- `cuenta_servicios_valida_ambito` en 2026-08-07_servicios-catalogo.sql.
--
-- OJO con (a): la regla se chequea también del lado de `productos` (ver el
-- trigger de más abajo), porque si no alcanzaría con cargar la receta primero y
-- el stock después.
CREATE OR REPLACE FUNCTION "producto_componentes_valida"() RETURNS trigger AS $$
DECLARE
  v_stock          INTEGER;
  v_reservado      INTEGER;
  v_nombre         TEXT;
  v_comp_es_kit    BOOLEAN;
  v_kit_es_parte   BOOLEAN;
BEGIN
  -- (a) El kit no puede tener existencias propias.
  SELECT p."stock", p."stock_reservado", p."nombre"
    INTO v_stock, v_reservado, v_nombre
    FROM "productos" p
   WHERE p."id" = NEW."kit_id";

  IF COALESCE(v_stock, 0) > 0 OR COALESCE(v_reservado, 0) > 0 THEN
    RAISE EXCEPTION
      'El producto "%" tiene stock propio (% en depósito, % reservadas): un kit se arma con sus componentes y no puede tener existencias propias.',
      v_nombre, v_stock, v_reservado
      USING ERRCODE = 'check_violation';
  END IF;

  -- (b) El componente no puede ser un kit.
  SELECT EXISTS (
    SELECT 1 FROM "producto_componentes" pc WHERE pc."kit_id" = NEW."componente_id"
  ) INTO v_comp_es_kit;

  IF v_comp_es_kit THEN
    RAISE EXCEPTION
      'El componente ya es un kit: los componentes tienen que ser productos con stock propio (sin anidamiento no hay ciclos posibles).'
      USING ERRCODE = 'check_violation';
  END IF;

  -- (b bis) …y el kit no puede ser componente de otro. Es la misma regla vista
  -- desde el otro lado: sin esto, el anidamiento entra por la puerta de atrás.
  SELECT EXISTS (
    SELECT 1 FROM "producto_componentes" pc WHERE pc."componente_id" = NEW."kit_id"
  ) INTO v_kit_es_parte;

  IF v_kit_es_parte THEN
    RAISE EXCEPTION
      'El producto "%" es componente de otro kit, así que no puede ser un kit a su vez.', v_nombre
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "producto_componentes_valida_trg" ON "producto_componentes";
CREATE TRIGGER "producto_componentes_valida_trg"
  BEFORE INSERT OR UPDATE ON "producto_componentes"
  FOR EACH ROW EXECUTE FUNCTION "producto_componentes_valida"();

-- El otro lado del mismo invariante: no se le puede meter stock a un producto
-- que YA tiene receta. Sin esto, el orden "primero la receta, después el stock"
-- esquivaría el trigger de arriba y dejaría el doble conteo que todo esto
-- existe para impedir.
--
-- La app ya lo rechaza en `moverStockEnTx` (src/lib/stock-tx.ts), que es el
-- único camino por el que el stock físico se escribe desde el código. Esto
-- cubre el SQL a mano y los scripts.
--
-- Sólo mira los UPDATE que SUBEN algún contador: bajarlo a 0 tiene que seguir
-- siendo posible (es justamente lo que hay que hacer para convertir un producto
-- con existencias en kit).
CREATE OR REPLACE FUNCTION "productos_kit_sin_stock_propio"() RETURNS trigger AS $$
BEGIN
  IF NEW."stock" <= 0 AND NEW."stock_reservado" <= 0 THEN
    RETURN NEW;
  END IF;

  -- `OLD` sólo se toca DENTRO del IF de TG_OP, nunca en la misma expresión
  -- booleana: en un INSERT el registro OLD no está asignado y leerle un campo
  -- puede abortar la sentencia ("record old is not assigned yet"). El AND de SQL
  -- no garantiza evaluación en cortocircuito, así que el guard tiene que ser un
  -- IF anidado y no un operando más. Este trigger corre en el INSERT de TODO
  -- producto con stock inicial: si falla acá, no se puede dar de alta mercadería.
  IF TG_OP = 'UPDATE' THEN
    IF NEW."stock" <= OLD."stock"
       AND NEW."stock_reservado" <= OLD."stock_reservado" THEN
      RETURN NEW;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM "producto_componentes" pc WHERE pc."kit_id" = NEW."id") THEN
    RAISE EXCEPTION
      'El producto "%" es un kit armado con componentes: no puede tener stock propio. Movéles el stock a las partes.',
      NEW."nombre"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "productos_kit_sin_stock_propio_trg" ON "productos";
CREATE TRIGGER "productos_kit_sin_stock_propio_trg"
  BEFORE INSERT OR UPDATE OF "stock", "stock_reservado" ON "productos"
  FOR EACH ROW EXECUTE FUNCTION "productos_kit_sin_stock_propio"();

-- ═══════════════════════════════════════════════════════════════════════════════
-- RLS — producto_componentes
--
-- Mismo criterio que `productos` en 2026-08-08_rls-tienda.sql: la receta se lee
-- junto al catálogo (el cliente ve qué trae el kit en la ficha del producto) y
-- la escribe sólo ADMIN.
--
-- Recordatorio de alcance: las RLS NO son la frontera de autorización de esta
-- app. Prisma se conecta con el rol del pooler y lo ignora; la frontera real
-- son los guards del código (`accionAdmin`). Esto protege el acceso DIRECTO
-- desde el browser con la anon key, que es pública.
--
-- Por qué GRANT/REVOKE además de policies: en Supabase las tablas nuevas
-- heredan del default ACL permisos completos para `anon` y `authenticated`, así
-- que PostgREST las publica y la RLS queda como único filtro. Acá TODAS las
-- columnas son públicas para el cliente autenticado (id, kit, componente y
-- cantidad: es exactamente lo que dice la ficha del kit), así que no hace falta
-- un GRANT por columna como en `productos` — pero sí el REVOKE, para sacarle la
-- escritura que el default le regaló.
-- ═══════════════════════════════════════════════════════════════════════════════

ALTER TABLE producto_componentes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "todos_ver_componente"     ON producto_componentes;
DROP POLICY IF EXISTS "admin_escribir_componente" ON producto_componentes;

REVOKE ALL ON producto_componentes FROM anon, authenticated;
GRANT SELECT (id, kit_id, componente_id, cantidad, created_at)
  ON producto_componentes TO authenticated;

-- El cliente ve la receta COMPLETA, incluidos los kits discontinuados: qué se
-- ofrece lo decide la app (`activo` y `disponible`), no la RLS. Filtrar acá
-- escondería filas que la pantalla del admin necesita.
CREATE POLICY "todos_ver_componente" ON producto_componentes FOR SELECT TO authenticated
USING (true);

-- Escritura: SOLO ADMIN, como segunda reja (el REVOKE ya le sacó
-- INSERT/UPDATE/DELETE a `authenticated`; si un GRANT futuro se los devuelve,
-- esta policy sigue de pie). Es la misma decisión comercial que el precio de
-- venta: qué trae un kit define qué se le cobra al cliente y cuánto sale del
-- depósito, así que no alcanza con `puede_instalar`.
CREATE POLICY "admin_escribir_componente" ON producto_componentes FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));

-- ═══════════════════════════════════════════════════════════════════════════════
-- RLS — materiales_catalogo
--
-- Esta tabla existe desde la Fase 9 (2026-07-02_fases-plan-maestro.sql) y nunca
-- tuvo RLS porque tampoco tenía UI: se cargaba por seed. Ahora tiene ABM en
-- /admin/productos, así que corresponde cerrarla con el mismo criterio que el
-- resto.
--
-- El técnico LEE el catálogo (lo elige al cerrar una OT desde el navegador) y
-- sólo ADMIN lo escribe. `costo_referencia` NO sale en el GRANT: es lo que le
-- cuesta a la empresa reponer el insumo, o sea su margen, y el mismo archivo de
-- la tienda ya lo esconde en `productos` — dejarlo abierto acá sería tapar una
-- puerta y abrir la de al lado.
-- ═══════════════════════════════════════════════════════════════════════════════

ALTER TABLE materiales_catalogo ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "todos_ver_material"      ON materiales_catalogo;
DROP POLICY IF EXISTS "admin_escribir_material" ON materiales_catalogo;

REVOKE ALL ON materiales_catalogo FROM anon, authenticated;
GRANT SELECT (id, nombre, unidad, activo) ON materiales_catalogo TO authenticated;

CREATE POLICY "todos_ver_material" ON materiales_catalogo FOR SELECT TO authenticated
USING (true);

CREATE POLICY "admin_escribir_material" ON materiales_catalogo FOR ALL TO authenticated
USING (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'))
WITH CHECK (EXISTS (SELECT 1 FROM perfiles p WHERE p.id = auth.uid()::text AND p.rol = 'ADMIN'));
