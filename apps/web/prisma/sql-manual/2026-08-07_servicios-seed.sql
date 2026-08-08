-- ─────────────────────────────────────────────────────────────────────────────
-- Seed del catálogo de servicios + migración del historial de tarifas
--
-- Va SEPARADO de 2026-08-07_servicios-catalogo.sql a propósito: ese archivo
-- agrega el valor 'APP_SMARTPANICS' al enum "CategoriaCuenta" y un valor de
-- enum recién agregado NO se puede usar en la misma transacción (el runner
-- ejecuta cada archivo como una transacción implícita). Correr PRIMERO el de
-- estructura, después éste.
--
-- Idempotente: los servicios entran con ON CONFLICT (codigo) DO NOTHING y los
-- precios con ON CONFLICT (servicio_id, vigente_desde) DO NOTHING. Correrlo dos
-- veces no duplica nada ni pisa ediciones hechas a mano después.
--
-- NO toca la tabla `cuentas`: pasar las ~194 cuentas del modelo viejo
-- (`costo_mensual`) al catálogo es un PR aparte. Mientras `cuenta_servicios`
-- esté vacía, el importe de cada cuenta lo sigue calculando el camino legacy.
--
-- ⚠ OJO CON LA FECHA DEL PRECIO — leer antes de aplicar ⚠
-- `tarifaEstandarVigente` (src/lib/servicios/catalogo.ts) resuelve la tarifa
-- estándar entre DOS fuentes —el escalón de ABONO_BASE de acá y la última
-- `tarifas_historico`— y gana la que empezó a regir MÁS TARDE. O sea: desde el
-- día en que rija el escalón de ABONO_BASE, las cuentas con `costo_mensual`
-- NULL pasan a pagar ESE monto en vez de la tarifa estándar de hoy. Es un
-- cambio de precio real, no un detalle técnico.
-- Por eso el escalón inicial arranca el 2026-09-01 (primer día del ciclo
-- siguiente): aplicar este seed hoy NO cambia ningún importe ya generado y el
-- abono nuevo entra en el cierre mensual del 1/9. Cambiá `PRECIO_DESDE` abajo
-- si querés otra fecha; ponerle una pasada no reescribe pagos ya creados, pero
-- sí afecta a los borradores de factura que se generen para ese período.
--
-- El panel de /admin/configuracion NO se muere con este seed: cada vez que se
-- edita la tarifa se escribe la fila de `tarifas_historico` Y el escalón de hoy
-- de ABONO_BASE (ver `actualizarTarifa` en src/lib/actions/configuracion.ts),
-- y como manda el escalón más reciente, una edición posterior a este seed
-- vuelve a mover el importe del cierre siguiente. Lo que sí conviene saber: una
-- edición hecha ANTES del 1/9 queda pisada por el escalón del 1/9 de acá abajo,
-- que es una suba PROGRAMADA.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1) Catálogo ──────────────────────────────────────────────────────────────
-- `contratable_online`: los productos SmartPanics se comercializan desde el
-- portal; el abono base no, porque requiere instalación y OT.
-- `permite_cantidad`: sólo los módulos que se venden por unidad (porterías,
-- vehículos de la flota).

INSERT INTO "servicios" (
  "id", "codigo", "nombre", "descripcion", "tipo", "ambito",
  "grupo_exclusivo", "requiere_codigo", "facturable", "contratable_online",
  "permite_cantidad", "metadata", "orden", "activo", "created_at", "updated_at"
)
SELECT
  gen_random_uuid(), v.codigo, v.nombre, v.descripcion, v.tipo::"TipoServicio", v.ambito::"AmbitoServicio",
  v.grupo_exclusivo, v.requiere_codigo, v.facturable, v.contratable_online,
  v.permite_cantidad, v.metadata, v.orden, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
  (
    'ABONO_BASE',
    'Abono base',
    'Servicio y mantenimiento de la instalación: alarmas, cámaras, GPS y domótica. Se cobra por cuenta (una por instalación).',
    'ABONO_BASE', 'CUENTA', NULL, NULL, true, false, false,
    '{"incluye":["Monitoreo 24/7","Mantenimiento de alarmas","Cámaras","GPS","Domótica"],"ambito":"una instalación"}',
    10
  ),
  (
    'SP_BASE',
    'SmartPanics base',
    'App SmartPanics para un grupo de hasta 4 dispositivos, con Emergencia, SOS y En camino. Se contrata una vez por titular y cubre todas sus cuentas.',
    'APP_MODULO', 'TITULAR', 'SMARTPANICS', NULL, true, true, false,
    '{"dispositivos":4,"funciones":["Emergencia","SOS","En camino"]}',
    20
  ),
  (
    'SP_FULL',
    'SmartPanics full',
    'App SmartPanics para hasta 8 dispositivos, con vista de cámaras, geocercas, historial de track GPS, módulos configurables e integración de comandos con el panel de alarma y la domótica.',
    'APP_MODULO', 'TITULAR', 'SMARTPANICS', NULL, true, true, false,
    '{"dispositivos":8,"funciones":["Emergencia","SOS","En camino","Vista de cámaras","Geocercas","Historial de track GPS","Módulos configurables","Comandos de panel de alarma y domótica"]}',
    30
  ),
  (
    'SP_EXP_15',
    'Expansión a 15 dispositivos',
    'Amplía el grupo de SmartPanics full a 15 dispositivos. Requiere tener SmartPanics full vigente.',
    'ADDON', 'TITULAR', NULL, 'SP_FULL', true, true, false,
    '{"dispositivos":15,"requiere":"SP_FULL"}',
    40
  ),
  (
    'SP_ACCESOS',
    'Control de accesos',
    'Módulo configurable para eventos, porterías y hoteles: registro de ingresos y egresos y cesión de guardia. Lo opera SoftGuard. Precio a cotizar.',
    'APP_MODULO', 'TITULAR', NULL, NULL, true, true, true,
    '{"a_cotizar":true,"operado_por":"SoftGuard","casos":["Eventos","Porterías","Hoteles"],"funciones":["Registro de ingresos y egresos","Cesión de guardia"]}',
    50
  ),
  (
    'SP_FLOTA',
    'Tracking de flota',
    'Módulo configurable de seguimiento de flota. Lo opera SoftGuard. Precio a cotizar.',
    'APP_MODULO', 'TITULAR', NULL, NULL, true, true, true,
    '{"a_cotizar":true,"operado_por":"SoftGuard","funciones":["Tracking de flota","Historial de recorridos"]}',
    60
  )
) AS v(
  codigo, nombre, descripcion, tipo, ambito, grupo_exclusivo, requiere_codigo,
  facturable, contratable_online, permite_cantidad, metadata, orden
)
ON CONFLICT ("codigo") DO NOTHING;

-- ── 2) Precios de lista iniciales ────────────────────────────────────────────
-- SP_ACCESOS y SP_FLOTA NO llevan precio: son "a cotizar" y el monto se guarda
-- en cuenta_servicios.precio_pactado cuando se cierra cada acuerdo.

WITH parametros AS (
  SELECT DATE '2026-09-01' AS precio_desde -- ver la advertencia del encabezado
)
INSERT INTO "servicio_precios" ("id", "servicio_id", "monto", "vigente_desde", "creado_por", "created_at")
SELECT gen_random_uuid(), s."id", v.monto, p.precio_desde, 'system', CURRENT_TIMESTAMP
FROM (VALUES
  ('ABONO_BASE', 20000.00),
  ('SP_BASE',    10000.00),
  ('SP_FULL',    25000.00),
  ('SP_EXP_15',   4500.00)
) AS v(codigo, monto)
JOIN "servicios" s ON s."codigo" = v.codigo
CROSS JOIN parametros p
ON CONFLICT ("servicio_id", "vigente_desde") DO NOTHING;

-- ── 3) Migración del historial de tarifas → precios de ABONO_BASE ────────────
-- La tarifa estándar histórica ERA el abono base, así que su historial pasa a
-- ser el historial de precios de ABONO_BASE. Sirve para reconstruir cuánto
-- valía el abono en cualquier mes pasado sin depender de `tarifas_historico`.
--
-- Copiar el historial con fechas PASADAS no desconecta el panel de tarifas
-- porque la regla es "manda el escalón más reciente", no "manda el catálogo":
-- lo copiado empata con lo que ya decía `tarifas_historico` (mismo monto,
-- misma fecha) y cualquier edición futura del admin le gana por fecha.
--
-- `tarifas_historico.vigente_desde` es TIMESTAMP y `servicio_precios` guarda
-- DATE: el DISTINCT ON se queda con la tarifa MÁS NUEVA de cada día para que
-- dos cambios el mismo día no choquen contra el unique. El ON CONFLICT DO
-- NOTHING protege además el escalón del punto 2 (si cayera en la misma fecha,
-- gana el del catálogo nuevo).

INSERT INTO "servicio_precios" ("id", "servicio_id", "monto", "vigente_desde", "creado_por", "created_at")
SELECT gen_random_uuid(), s."id", t.monto, t.dia, t.creado_por, t.created_at
FROM (
  SELECT DISTINCT ON (th."vigente_desde"::date)
    th."vigente_desde"::date AS dia,
    th."monto"               AS monto,
    th."creado_por"          AS creado_por,
    th."created_at"          AS created_at
  FROM "tarifas_historico" th
  ORDER BY th."vigente_desde"::date, th."vigente_desde" DESC, th."created_at" DESC
) t
JOIN "servicios" s ON s."codigo" = 'ABONO_BASE'
ON CONFLICT ("servicio_id", "vigente_desde") DO NOTHING;
