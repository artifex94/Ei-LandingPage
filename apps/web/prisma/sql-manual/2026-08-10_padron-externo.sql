-- ─────────────────────────────────────────────────────────────────────────────
-- Alta ADITIVA — Padrón externo: memoria de la auditoría Treinta ↔ portal
--
-- Contexto: Treinta es la plataforma donde la empresa factura. Cruzar su export
-- de deudas contra el padrón del portal es un trabajo MANUAL: el matcher de
-- `src/lib/padron/` resuelve solo lo inequívoco (41 vínculos de confianza alta y
-- 26 confirmados por cantidad de cuentas) y deja 32 contactos ambiguos más 5 sin
-- ningún candidato para que los decida un humano, ficha por ficha.
--
-- Hoy ese trabajo se TIRA en cada corrida: el mes que viene el matcher vuelve a
-- ofrecer los mismos candidatos y hay que volver a descartarlos. Estas tres
-- tablas existen para que la decisión sobreviva al próximo export.
--
-- Es seguro: solo CREATE TYPE bajo EXCEPTION, CREATE TABLE IF NOT EXISTS,
-- CREATE INDEX IF NOT EXISTS y ADD CONSTRAINT bajo guarda contra pg_constraint.
-- NADA existente se toca ni se borra. La única tabla preexistente que aparece es
-- `perfiles`, y solo como destino de una FK.
--
-- Impacto funcional al aplicarlo: CERO. Las tres tablas nacen VACÍAS y ninguna
-- pantalla las muestra — la UI de decisiones llega en la Fase 2. La única cosa
-- que las escribe es `scripts/auditar-padron.ts --aplicar`, que se corre a mano.
--
-- ⚠ ORDEN DE DESPLIEGUE — este archivo va ANTES de correr el script Y ANTES de
-- desplegar la app. Sin las tablas, `cargarDecisiones` consulta
-- `vinculos_externos` y la corrida muere (con o sin `--aplicar`), y
-- `eliminarCliente` cuenta los vínculos VINCULADO del perfil antes de borrarlo,
-- así que también fallaría. Ese conteo existe para no comerse el error crudo del
-- CHECK de más abajo; ver el comentario de la FK de `vinculos_externos`.
--
-- Orden de aplicación:
--   1. 2026-08-10_padron-externo.sql       (este)
--   2. 2026-08-10_rls-padron-externo.sql
--
-- Cómo correrlo: npm run db:sql -- prisma/sql-manual/2026-08-10_padron-externo.sql
-- (o Supabase → SQL Editor → pegar y ejecutar).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1) Enums nuevos ──────────────────────────────────────────────────────────

DO $$
BEGIN
  CREATE TYPE "PlataformaExterna" AS ENUM ('TREINTA');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

-- El estado que más cuesta ganar es DESCARTADO: es memoria NEGATIVA — alguien
-- miró los candidatos y dijo "ninguno". Sin persistirlo, el matcher vuelve a
-- ofrecer los mismos y el humano vuelve a descartarlos, para siempre.
DO $$
BEGIN
  CREATE TYPE "EstadoVinculoExterno" AS ENUM ('PENDIENTE', 'VINCULADO', 'DESCARTADO', 'SIN_CLIENTE', 'IGNORADO');
EXCEPTION WHEN duplicate_object THEN NULL;
END$$;

-- ── 2) importaciones_externas — snapshot de cada corrida ─────────────────────
-- La identidad es (archivo_hash, periodo). El SHA-256 del CONTENIDO —y no el
-- nombre, que Treinta genera distinto en cada descarga— es lo que hace
-- idempotente al `--aplicar`: correr dos veces el mismo export sobre el mismo
-- período actualiza esta fila en vez de crear una segunda importación con las
-- mismas ~157 filas.
--
-- EL PERÍODO ENTRA EN LA IDENTIDAD porque `filas_abono`, `contactos`, `cuentas`
-- e `importe_total` son agregados DEL PERÍODO auditado y un mismo archivo trae
-- varios meses (el export real trae 6, y el script expone `--periodo=` justo
-- para auditarlos). Con el hash solo como llave, auditar julio pisaba el
-- snapshot de agosto en silencio y el script lo informaba como una re-corrida
-- inocua del mismo archivo.

CREATE TABLE IF NOT EXISTS "importaciones_externas" (
  "id"             TEXT NOT NULL,
  "plataforma"     "PlataformaExterna" NOT NULL DEFAULT 'TREINTA',
  "archivo_nombre" TEXT NOT NULL,
  "archivo_hash"   TEXT NOT NULL,
  "periodo"        TEXT NOT NULL,
  "generado_el"    TIMESTAMP(3),
  "filas_total"    INTEGER NOT NULL,
  "filas_abono"    INTEGER NOT NULL,
  "contactos"      INTEGER NOT NULL,
  "cuentas"        INTEGER NOT NULL,
  "importe_total"  DECIMAL(12,2) NOT NULL,
  "importado_por"  TEXT NOT NULL,
  "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "importaciones_externas_pkey" PRIMARY KEY ("id")
);

-- Guarda por si este archivo se hubiera aplicado en su versión anterior, donde
-- `periodo` era nullable y la identidad era sólo el hash. En una base limpia no
-- hace nada; con la tabla vieja la lleva a la forma actual. Si alguien cargó a
-- mano una fila sin período, el ALTER falla y hay que completarlo: no se puede
-- inventar a qué mes pertenecen esos agregados.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'importaciones_externas' AND column_name = 'periodo' AND is_nullable = 'YES'
  ) THEN
    ALTER TABLE "importaciones_externas" ALTER COLUMN "periodo" SET NOT NULL;
  END IF;
END$$;

DROP INDEX IF EXISTS "importaciones_externas_archivo_hash_key";

CREATE UNIQUE INDEX IF NOT EXISTS "importaciones_externas_archivo_hash_periodo_key"
  ON "importaciones_externas"("archivo_hash", "periodo");

-- ── 3) filas_externas — las líneas CRUDAS del export ─────────────────────────
-- Guardarlas cuesta poco (~157 filas por corrida) y compra tres cosas que sin
-- ellas no se pueden hacer: diferenciar el próximo export contra éste, contestar
-- "¿por qué decís que tiene 3 cuentas?" mostrando las 3 filas, y re-correr el
-- matcheo sin volver a pedir el archivo.
--
-- `fila` es el número de línea en la planilla (1-based, como lo muestra Excel):
-- es la trazabilidad hasta el archivo original.
--
-- `contacto_externo` guarda el nombre con trim y espacios internos colapsados,
-- igual que `vinculos_externos.contacto_externo`: las dos columnas tienen que
-- poder juntarse por igualdad. En el export real conviven "Cudini Marcelo" y
-- "Cudini Marcelo " (con espacio final), que son la misma persona.

CREATE TABLE IF NOT EXISTS "filas_externas" (
  "id"               TEXT NOT NULL,
  "importacion_id"   TEXT NOT NULL,
  "fila"             INTEGER NOT NULL,
  "fecha"            DATE NOT NULL,
  "vendedor"         TEXT,
  "descripcion"      TEXT NOT NULL,
  "contacto_externo" TEXT NOT NULL,
  "producto"         TEXT NOT NULL,
  "es_abono"         BOOLEAN NOT NULL DEFAULT false,
  "cantidad"         INTEGER NOT NULL,
  "precio_unit"      DECIMAL(10,2) NOT NULL,
  "total"            DECIMAL(12,2) NOT NULL,

  CONSTRAINT "filas_externas_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "filas_externas_importacion_id_idx"
  ON "filas_externas"("importacion_id");
CREATE INDEX IF NOT EXISTS "filas_externas_contacto_externo_idx"
  ON "filas_externas"("contacto_externo");

-- ON DELETE CASCADE: una fila cruda no tiene sentido sin su importación — es su
-- detalle, no un asiento histórico independiente. Además el `--aplicar` borra y
-- reescribe las filas de la importación que re-importa, y este CASCADE es la red
-- por si alguna vez se borra la cabecera a mano.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'filas_externas_importacion_id_fkey') THEN
    ALTER TABLE "filas_externas"
      ADD CONSTRAINT "filas_externas_importacion_id_fkey"
      FOREIGN KEY ("importacion_id") REFERENCES "importaciones_externas"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END$$;

-- ── 4) vinculos_externos — la decisión humana ────────────────────────────────
-- POR QUÉ EL UNIQUE VA SOBRE EL NOMBRE CRUDO Y NO SOBRE EL NORMALIZADO
-- `contacto_norm` colapsa el orden de las palabras (token-sort), así que
-- "Juan Perez" y "Perez Juan" normalizan IGUAL. Si la identidad fuera el
-- normalizado, importar un export donde conviven los dos contactos fusionaría
-- dos clientes distintos en una sola fila y la decisión tomada sobre uno se
-- aplicaría al otro — en silencio, sin nada que lo delate. Con el crudo como
-- identidad esa colisión se MUESTRA como dos filas y el informe la expone. El
-- normalizado queda como llave de BÚSQUEDA (detectar que un contacto ya decidido
-- volvió con otra grafía), nunca de identidad.

CREATE TABLE IF NOT EXISTS "vinculos_externos" (
  "id"               TEXT NOT NULL,
  "plataforma"       "PlataformaExterna" NOT NULL DEFAULT 'TREINTA',
  "contacto_externo" TEXT NOT NULL,
  "contacto_norm"    TEXT NOT NULL,
  "perfil_id"        TEXT,
  "estado"           "EstadoVinculoExterno" NOT NULL DEFAULT 'PENDIENTE',
  "confianza"        TEXT,
  "senal"            TEXT,
  "notas"            TEXT,
  "decidido_por"     TEXT,
  "decidido_en"      TIMESTAMP(3),
  "created_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"       TIMESTAMP(3) NOT NULL,

  CONSTRAINT "vinculos_externos_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "vinculos_externos_plataforma_contacto_externo_key"
  ON "vinculos_externos"("plataforma", "contacto_externo");
CREATE INDEX IF NOT EXISTS "vinculos_externos_plataforma_contacto_norm_idx"
  ON "vinculos_externos"("plataforma", "contacto_norm");
CREATE INDEX IF NOT EXISTS "vinculos_externos_perfil_id_idx"
  ON "vinculos_externos"("perfil_id");
CREATE INDEX IF NOT EXISTS "vinculos_externos_estado_idx"
  ON "vinculos_externos"("estado");

-- ON DELETE SET NULL y no CASCADE: borrar un perfil NO puede llevarse la
-- decisión. El vínculo queda huérfano —con su contacto, su estado y sus notas—
-- y el informe lo muestra como "VINCULADO cuyo titular ya no está en el padrón
-- vivo", que es trabajo humano por rescatar. Con CASCADE, borrar un perfil por
-- error borraría en silencio la única constancia de que ese contacto de Treinta
-- ya había sido resuelto.
--
-- Del lado de la app, `eliminarCliente` (src/app/admin/clientes/actions.ts)
-- cuenta los VINCULADO del perfil y lo frena con un mensaje entendible ANTES de
-- llegar al DELETE. Sin esa guarda el usuario ve la página de error genérica de
-- Next: el error del CHECK no dice ni qué contacto ni qué hacer.
--
-- ⚠ CÓMO CONVIVE ESTE `SET NULL` CON EL CHECK DE MÁS ABAJO — leer antes de
-- extrañarse. El CHECK exige que un VINCULADO tenga titular, así que el
-- `SET NULL` sobre una fila VINCULADA violaría el CHECK y Postgres ABORTA el
-- DELETE del perfil: en la práctica un titular con un vínculo confirmado se
-- comporta como RESTRICT y hay que resolver el vínculo antes de borrarlo. Es la
-- resolución deliberada del choque entre las dos reglas, y cae del lado seguro:
-- ninguna decisión se pierde y nadie borra en silencio a un cliente que el libro
-- de deudas todavía referencia. El `SET NULL` sigue haciendo su trabajo en las
-- filas PENDIENTE —una propuesta del matcher no vale un bloqueo—, que quedan con
-- el titular en null y siguen ahí.
--
-- El huerfanaje que el informe reporta a diario NO viene de perfiles borrados
-- (eso casi no pasa) sino del caso frecuente: el perfil existe pero se cayó del
-- padrón vivo porque todas sus cuentas quedaron en BAJA_DEFINITIVA o dejó de ser
-- CLIENTE. Ahí la FK no interviene y la fila queda apuntando a un perfil que el
-- script ya no encuentra.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vinculos_externos_perfil_id_fkey') THEN
    ALTER TABLE "vinculos_externos"
      ADD CONSTRAINT "vinculos_externos_perfil_id_fkey"
      FOREIGN KEY ("perfil_id") REFERENCES "perfiles"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END$$;

-- Coherencia entre `estado` y `perfil_id`. La app ya la respeta, pero estas
-- tablas se van a tocar a mano desde el SQL Editor mientras se depura el padrón,
-- y un estado incoherente no se nota: un VINCULADO sin titular se comporta como
-- un DESCARTADO —vacía los candidatos— y el contacto DESAPARECE de la revisión
-- humana justo cuando más falta hace mirarlo.
--
--   VINCULADO exige titular: "este contacto ES este cliente" sin decir cuál no
--   es una decisión, es un dato roto.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vinculos_externos_vinculado_exige_perfil') THEN
    ALTER TABLE "vinculos_externos"
      ADD CONSTRAINT "vinculos_externos_vinculado_exige_perfil"
      CHECK ("estado" <> 'VINCULADO' OR "perfil_id" IS NOT NULL);
  END IF;
END$$;

--   DESCARTADO / SIN_CLIENTE / IGNORADO exigen que NO haya titular: los tres
--   significan "ningún cliente del portal", y dejar un perfil colgando ahí es
--   exactamente la ambigüedad que estas tablas vienen a eliminar.
--
--   PENDIENTE queda libre a propósito: ahí el `perfil_id` es el titular que el
--   matcher PROPUSO, todavía sin confirmar.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vinculos_externos_sin_cliente_sin_perfil') THEN
    ALTER TABLE "vinculos_externos"
      ADD CONSTRAINT "vinculos_externos_sin_cliente_sin_perfil"
      CHECK ("estado" NOT IN ('DESCARTADO', 'SIN_CLIENTE', 'IGNORADO') OR "perfil_id" IS NULL);
  END IF;
END$$;
