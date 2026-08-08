# Integración SoftGuard ↔ Portal EI

Documentación operativa para conectar el portal Next.js a SoftGuard.

> **⚠ PIPELINE SQL RETIRADO (2026-06-11).** El acceso directo a SQL Server (TCP 1433,
> vistas `vw_ei_*`, dependencia `mssql`, modo mock) se eliminó del código: el puerto está
> filtrado en el MikroTik y el ACL de la API web lo reemplazó por completo (los tres jobs
> del cron corren por `:8080`). Las secciones marcadas **[RETIRADO]** más abajo quedan solo
> como referencia histórica por si algún día se abre el 1433 — el código vive en la
> historia de git (commits previos a esta fecha: `client.ts`, `queries.ts`, `schema.ts`,
> `scripts/seed-vista-cuentas.sql`, `scripts/seed-sensores-softguard.ts`).

---

## Estado de conectividad — diagnóstico 2026-06-10

Se probó la conexión real al servidor de SoftGuard (`566204623fa9.sn.mynetname.net`, DDNS MikroTik → `200.117.55.15`):

| Prueba | Resultado |
|---|---|
| DNS / ICMP | ✅ resuelve y responde (~32 ms) |
| **TCP 1433 (SQL Server)** | ❌ **ETIMEOUT — filtrado en el MikroTik** |
| TCP 8080 | ✅ abierto → **suite web de SoftGuard** (login OAuth + reCAPTCHA) |
| TCP 443 | ✅ abierto (Microsoft-HTTPAPI) |
| UDP 1434 (SQL Browser) | ❌ sin respuesta |

**Conclusión:** la API web (:8080) es **el camino activo**. La suite web expone una API
REST autenticada; el login (`/OAuthLogin.ashx`) no tiene reCAPTCHA enforced server-side,
así que se automatiza con usuario/clave → cookie `OAuth_Token`. El acceso SQL directo
quedó descartado y su código fue retirado (ver nota al inicio).

---

## Camino activo: API web (:8080) — anti-corruption layer

`src/lib/softguard/api/` es el **anti-corruption layer (ACL)** sobre la suite web: el portal
nunca habla el dialecto de SoftGuard directamente. Organización (espeja los módulos del
Desktop de la suite); los consumidores importan SIEMPRE de `@/lib/softguard/api` (el shim
`web-api.ts` fue retirado junto con el pipeline SQL):

| Archivo | Módulo de la suite | Expone |
|---|---|---|
| `api/core.ts` | — (transporte) | config, login `OAuth_Token`, `restGet` con retry de sesión, `restGetTodo` (paginación real de las grillas ExtJS), normalización (`s`/`num`/`fecha`/`refCuenta`) |
| `api/monitoreo.ts` | MultiMonitor Web / Monitoreo Web Remoto | `fetchEventosHistoricoMM`, `fetchEventosPendientes`, `fetchEventosPendientesCount`, `fetchCodigosAlarma` |
| `api/crm.ts` | CRM (SgWebCrm) | `fetchCuentasDealer` (cuentas + estado del panel), `fetchCuentasCount` |
| `api/sertec.ts` | Servicio Técnico | `fetchOrdenesServicio` (cabecera st + criterio de cierre), `fetchOrdenesServicioCount` |
| `api/sistema.ts` | Desktop | `pingWebApi`, `fetchModulosDesktop` |

Variables en `.env.local`:

```env
SOFTGUARD_API_BASE=http://<host>:8080
SOFTGUARD_API_USER=<usuario de la suite web>
SOFTGUARD_API_PASS=<clave>
SOFTGUARD_API_CLIENT_ID=<GUID del campo oculto ClientId del login>
```

**Flujo de login:** `GET /` (cookie sesión) → `POST /OAuthLogin.ashx` (302 con `Code`) →
`GET /OAuthCallback.ashx?...&Code=` (Set-Cookie `OAuth_Token`). Todas las llamadas REST van con
esa cookie + header `X-Requested-With: XMLHttpRequest`. La cookie se cachea ~25 min en el
proceso; ante HTTP de error o respuesta no-JSON, `restGet` invalida y reintenta UNA vez con
login fresco (auto-recuperación de mantenimientos/microcortes de la central).

**Paginación (`restGetTodo`) y el contrato `completo`:** las grillas responden
`{success, total, rows}`, donde `total` es cuántas filas HAY y `rows` la página pedida. Una
lista cortada llega con **HTTP 200 y JSON válido**, así que el retry de `restGet` no la ve.
`restGetTodo` pide páginas sucesivas (`page`/`start`/`limit`) hasta juntar `total`, con tres
guardas: tope de **20 páginas** (un `total` corrupto o un endpoint que ignore `start` no puede
volverse un loop contra la central), corte por **falta de progreso** (página vacía, o página
que repite filas ya vistas = el endpoint ignora la paginación) y manejo explícito de un
`total` ausente, negativo o menor que las filas ya traídas (se descarta como objetivo y el
`total` devuelto se corrige a las filas reales).

**El offset se aplica sobre un blanco móvil.** Paginar por `start` solo es correcto si la
lista es la misma entre request y request, y la cola de alarmas NO lo es: los operadores la
vacían desde la suite mientras el portal la recorre (y las grillas se sirven sin un `sort`
que garantice orden total, así que tampoco hay que darlo por estable). Si el conjunto se
achica, `start` cae más adelante de lo que corresponde y hay filas que nunca se piden —
con un contador que igual cierra, porque `total` también bajó. Dos señales delatan el
movimiento y **las dos fuerzan `completo: false`** aunque las cuentas den: `total` que
DECRECE entre páginas, y una página que trae filas ya vistas en páginas anteriores.
`ListaPaginada.motivo` dice cuál fue (`conjunto-movido`, `sin-progreso`, `entrego-menos`,
`tope-paginas`) y viaja al log del cron y a la sonda.

Ojo con el dedup: la comparación es **por multiconjunto y contra las páginas anteriores**,
nunca dentro de la misma página. `/Rest/Search/Telefonos` no proyecta clave primaria, así
que un contacto cargado dos veces en la central son dos filas idénticas campo por campo y
las dos son reales; descartar una dejaría la lista de llamados en `completo: false` para
siempre (y con ella la pantalla de contactos del portal, que no muestra listas parciales).

Todos los fetchers de lista devuelven `RespuestaSoftguard<T> = { datos, total, completo }`.
**`completo: false` significa que la lista vino incompleta** y cada llamador tiene que
decidir qué hacer con eso — nunca tratarla como entera:

| Llamador | Qué hace con `completo: false` |
|---|---|
| `syncCuentasWebApi` | no infiere bajas (guarda (a) de `ausencias.ts`) y lo reporta en `listaIncompleta` |
| `syncEventosWebApi` | `console.error` (alarmas sin importar) + `listaIncompleta` en el resumen del cron, que **/admin/sync-softguard muestra en ámbar** (`listasIncompletasDeResumen`) |
| `syncEstadoOTWebApi` | no cierra OTs que no vio; lo reporta en `listaIncompleta` (mismo cartel) |
| `/api/admin/eventos-live` | `pendientesIncompletos: true` → el multimonitor avisa que puede haber eventos sin atender pintados como atendidos |
| `/api/admin/softguard-status` | la sonda queda en ámbar con "LISTA INCOMPLETA" |
| `/api/admin/contactos-cuenta` | responde `degradado: true` (faltan contactos a quien avisar) |
| Portal → contactos de aviso | no muestra la lista (evita un reorden parcial pedido por el cliente) |
| `EstadoSerTecCard` | no afirma "la orden no existe en la central" |
| Dashboard (KPI urgencias) | no drena la cola: usa `fetchEventosPendientesCount()` (el `total` del encabezado) |

Los `*Count` (`fetchCuentasCount`, `fetchOrdenesServicioCount`, `fetchEventosPendientesCount`)
siguen con `restGet` y `limit: 1` a propósito: solo leen el `total` del encabezado, y traer
la grilla entera para contarla sería martillar la central de gusto. Los usan el KPI de
urgencias del dashboard y la sonda "Cola de eventos pendientes" de
`/api/admin/softguard-status`.

**Quién drena la cola entera y quién no.** `fetchEventosPendientes(catalogo, tamanioPagina,
maxPaginas)` la drena por default, pero el gasto contra la central depende de cada llamador:

| Llamador | Cadencia | Cuánto pide |
|---|---|---|
| `syncEventosWebApi` (cron) | cada 5 min | la cola ENTERA (páginas de 500) — es el único que la importa |
| `/api/admin/eventos-live` | poll de 10 s, por pestaña abierta | **1 request** (`PENDIENTES_POR_POLL = 200`); lo que no entra sale como `pendientesIncompletos` |
| `/api/admin/softguard-status` | a demanda | ninguno: cuenta con `fetchEventosPendientesCount()` |

El cron además corre con **guarda de solapamiento** (`src/lib/cron-lock.ts`): el proveedor
dispara cada 5 minutos aunque la corrida anterior siga viva, y dos corridas encabalgadas
upsertean los mismos `EventoAlarma` peleándose el pool de Prisma. La segunda se saltea
(`{ ok: false, saltada: true }`) y la marca vence a los 15 min, así que una corrida colgada
no puede dejar el cron apagado.

**Requisitos del usuario web** (si algo devuelve 0 filas, revisar acá): línea de receptora
asignada, rango de cuentas y los módulos habilitados ("Monitoreo Web Remoto" destrabó la
visibilidad de cuentas y eventos).

**Endpoints REST validados con datos reales (2026-06-10):**

| Endpoint | Para qué | Notas |
|---|---|---|
| `GET /rest/token/IsValid` | salud de sesión | `{Status:1}` si ok |
| `GET /Rest/Search/DesktopModules` | catálogo de módulos + disponibilidad | 26 módulos, `udm_key_reference` |
| `GET /rest/search/codigosalarmas` | catálogo de códigos | 2045 filas, `cod_ccodigo`→descripción/prioridad/tipo |
| `GET /Rest/Search/ReporteHistoricoMM` | **últimos eventos recibidos** (grilla real del multimonitor) | `cod_nMultiMonitor=1`, sort `r.rec_tfechahora DESC`; trae `cod_cdescripcion` legible |
| `GET /Rest/search/EventosPendientes` | cola de alarmas **sin atender** | se vacía al procesarlas; cruzada con el histórico da el estado procesado/pendiente |
| `GET /Rest/Search/CuentaByDealer` | **cuentas con estado del panel** | sin filtros → todas (203); campos `sta_*`: fallo TST, último test, fallo AC, último evento |
| `GET /Rest/search/EventoTimeLineFull` | histórico por cuenta | requiere filtro de cuenta |
| `GET /Rest/search/ServTec` | **órdenes de servicio técnico** | modelo `stc_*`; la UI filtra activas con `stc_nestado:inint=1,2,5,6`; cerrada = estado fuera del set + `stc_dfecha_cierre` |

**Gotchas de los datos:** los campos del histórico y de pendientes difieren en mayúsculas
(`rec_iPrioridad`/`rec_isoFechaHora` vs `rec_iprioridad`/`rec_isofechahora`); strings con
padding de espacios; fechas en formato US o ISO; sentinel `1/1/1900` = "sin dato";
`softguard_ref` del portal se compone `linea-cuenta` ("ESI-0175"). **Logins concurrentes
del mismo usuario pueden pisar el handshake OAuth** (visto al correr sg-capture en paralelo
con la app): si el login falla "sin OAuth_Token", esperar a que termine la otra sesión.

**Sincronización:** `syncCuentasWebApi()` proyecta las cuentas del CRM en los campos `sg_*`
de `Cuenta` (estado de comunicación del panel) y marca las que la central dejó de listar
(`sg_ausente_desde`, ver "Recorrido inverso" más abajo), `syncEventosWebApi()` hace upsert de
pendientes en `EventoAlarma` y `syncEstadoOTWebApi()` cierra en el portal las OTs cuya orden
de SerTec está cerrada (estado fuera de 1,2,5,6 + fecha de cierre). El cron
`/api/cron/softguard` usa estas fuentes automáticamente cuando el SQL directo está en mock
(firewall) y la API web está configurada — **los tres jobs corren hoy por la API web**.

### Módulos de la suite (inventario 2026-06-10)

Los 26 módulos del Desktop reportan `disponible=1`. Estado de integración en el portal:

| Módulo (key) | Funcionalidad | Estado en el ACL |
|---|---|---|
| MultiMonitorWeb / Monitoreo Web Remoto (`WebRemoto`) | eventos en vivo, cola de pendientes | ✅ integrado (`api/monitoreo.ts`) |
| CRM (`WebCRM`) | cuentas, estado del panel, catálogos (tipos, geografía, plantillas SMS, listas de emergencia) | ✅ grilla integrada (`api/crm.ts`); detalle de cuenta (contactos/zonas/usuarios) sin explorar |
| Desktop (`Desktop`) | sesión, módulos, mensajería interna | ✅ parcial (`api/sistema.ts`) |
| SerTec (`SerTec`) | servicio técnico (OTs de la central) | ✅ integrado (`api/sertec.ts`); `syncEstadoOTWebApi()` reemplaza al SQL. OJO: el ícono del Desktop se llama "Servicio Técnico" (no "SerTec") |
| Administrador (`Administrator`) | configuración de la central | sin explorar (probable escritura — fuera de alcance) |
| Video, SmartPanics, TrackGuard, MapGuardWeb, VigiControl, Control de Acceso, etc. | video, pánico móvil, GPS, mapas, accesos | sin explorar |

**Receta para integrar un módulo nuevo:**

1. Capturar su tráfico real: `node --env-file=.env.local scripts/sg-capture.mjs "<Módulo>"`
2. Sondar el shape con datos reales (`scripts/sg-probe-eventos.mjs` como plantilla)
3. Crear `api/<modulo>.ts`: tipos `Raw*` (campos reales) + salida normalizada + fetchers via `restGetTodo`,
   que devuelven `RespuestaSoftguard<T>` (`{ datos, total, completo }`)
4. Exportar en `api/index.ts`; consumir desde endpoints `/api/admin/*` (autorización ADMIN)
5. **SOLO LECTURA** contra SoftGuard hasta decisión explícita del producto

---

## [RETIRADO] Arquitectura general — pipeline SQL directo

```
┌─────────────────────────────────────────────────────────────────┐
│  Servidor de SoftGuard (LAN / VPN)                               │
│                                                                  │
│   SQL Server (_Datos)                                            │
│   ┌──────────────────────────────────────────────────────────┐  │
│   │  dbo.vw_ei_cuentas_resumen   (m_cuentas + XtraInfo)     │  │
│   │  dbo.vw_ei_eventos_recientes (EventosTimeLine -30d)     │  │
│   │  dbo.vw_ei_ot_estado         (m_st_cabecera)            │  │
│   └──────────────────────────────────────────────────────────┘  │
│                │ SELECT-only, usuario EI_PORTAL_RO               │
└────────────────┼────────────────────────────────────────────────┘
                 │ TCP 1433 (VPN/LAN)
┌────────────────▼────────────────────────────────────────────────┐
│  Portal Next.js (Hostinger / Vercel)                             │
│                                                                  │
│  src/lib/softguard/                                              │
│  ├── client.ts   — pool mssql, withSoftguardConnection()        │
│  ├── schema.ts   — tipos TS de las vistas                       │
│  ├── queries.ts  — getCuentaCount(), getCuentaBySoftguardRef()…  │
│  └── sync.ts     — syncCuentas(), syncEventos(), syncEstadoOT() │
│                                                                  │
│  /api/sync-softguard/ping  → test de conectividad (admin only)  │
│  /admin/sync-softguard     → panel de estado en la UI admin     │
└─────────────────────────────────────────────────────────────────┘
```

SoftGuard es **fuente de verdad operativa** (cuentas, eventos, OTs). El portal lee y nunca escribe salvo flujos explícitamente habilitados en `src/lib/softguard/writes.ts`.

---

## [RETIRADO] Prerrequisitos en el servidor SQL Server

Estos pasos los ejecuta un sysadmin del servidor (Ramiro u operador de SoftGuard):

### 1. Crear el login y usuario read-only

```sql
-- Login a nivel servidor
CREATE LOGIN EI_PORTAL_RO WITH PASSWORD = '<contraseña_fuerte>';

-- Usuario en la base de datos _Datos
USE [_Datos];
CREATE USER EI_PORTAL_RO FOR LOGIN EI_PORTAL_RO;

-- Solo lectura — sin ALTER, INSERT, UPDATE, DELETE
ALTER ROLE db_datareader ADD MEMBER EI_PORTAL_RO;
```

### 2. Crear las vistas

Ejecutar el archivo `scripts/seed-vista-cuentas.sql` en SQL Server Management Studio conectado a `[_Datos]` con un usuario que tenga permisos `CREATE VIEW`. El script es idempotente (`CREATE OR ALTER VIEW`).

### 3. Verificar permisos

Al final del script se ejecutan consultas de verificación:
```sql
SELECT TOP 5 * FROM dbo.vw_ei_cuentas_resumen  ORDER BY iid;
SELECT COUNT(*) FROM dbo.vw_ei_eventos_recientes;
SELECT COUNT(*) FROM dbo.vw_ei_ot_estado;
```

### 4. Habilitar conectividad

El servidor SQL debe aceptar conexiones TCP en el puerto 1433 (o el configurado en `SOFTGUARD_DB_PORT`) desde la IP del servidor del portal. Opciones:

- **VPN**: conectar el servidor de producción a la misma VPN que el servidor SoftGuard.
- **Regla de firewall**: permitir TCP 1433 solo desde la IP fija del portal.

---

## [RETIRADO] Variables de entorno del pipeline SQL

Las variables `SOFTGUARD_DB_HOST/PORT/USER/PASS/NAME` y `SOFTGUARD_MOCK` ya no se leen
en ningún lado: se pueden borrar de `.env.local` y de los secretos de producción. Las
variables vigentes son las del ACL (`SOFTGUARD_API_BASE/USER/PASS/CLIENT_ID/TIMEOUT_MS`),
documentadas en §"Camino activo" y visibles en `/admin/sync-softguard`.

---

## Rotación de credenciales

El usuario de la suite web que usa el portal debe rotar su clave periódicamente:

1. En la suite web de SoftGuard: cambiar la clave del usuario del portal.
2. Actualizar `SOFTGUARD_API_PASS` en producción y reiniciar el servidor Next.js.
3. Verificar en `/admin/sync-softguard` que las sondas de módulos responden OK.

---

## Jobs de sincronización

| Función | Frecuencia | Tabla destino |
|---|---|---|
| `syncCuentasWebApi()` | cada corrida del cron | `cuentas` (dirección + proyección `sg_*` del panel + ausencias) |
| `syncEventosWebApi()` | cada corrida del cron | `eventos_alarma` (upsert por unique key) |
| `syncEstadoOTWebApi()` | cada corrida del cron | `ordenes_trabajo` (cierre por criterio SerTec) |

Los tres corren en secuencia en `POST /api/cron/softguard` (Bearer `CRON_SECRET`,
recomendado cada 5 min). Todos son idempotentes: si falla a mitad, la próxima ejecución
completa el trabajo sin duplicar registros.

### Recorrido inverso: cuentas que la central dejó de listar

`syncCuentasWebApi()` no solo recorre lo que la central devuelve; también mira qué cuentas
del portal **faltaron** en la respuesta y les estampa `Cuenta.sg_ausente_desde`. Que
SoftGuard ya no liste una cuenta es la señal más fuerte de que está de baja. Es timestamp y
no booleano porque lo que importa es la antigüedad ("hace 47 días"), y se limpia apenas la
cuenta reaparece.

La decisión vive pura en `src/lib/softguard/ausencias.ts`, con estas guardas:

1. **Respuesta truncada** → no marca nada y devuelve el motivo. `fetchCuentasDealer` pagina
   (`restGetTodo`), pero si aun así no pudo juntar lo que la grilla declara (`total`), la
   lista vino cortada con HTTP 200 y JSON válido. Es un hecho, no una sospecha, así que
   aborta sin discusión (`completo: false` → `respuestaTruncada`).
2. **Respuesta sospechosamente chica** → no marca nada y devuelve el motivo. Se exige que la
   central liste al menos el 90 % de las cuentas que **listaba en la corrida anterior**
   (`sg_synced_at` == el máximo del padrón). El denominador es un DELTA entre corridas a
   propósito: medirlo contra "todas las cuentas vivas" se autobloquea para siempre apenas el
   backlog inicial supera el 10 % (nunca marca → el denominador nunca baja → mismo
   porcentaje en la corrida siguiente).
3. **Ausencia corroborada** (histéresis). No alcanza con faltar una vez: la cuenta tiene que
   haber faltado también en la corrida anterior **y** hace más de `HORAS_CORROBORACION`
   (24 h). Un hueco transitorio de la central (timeout parcial, la cuenta editándose en el
   CRM) no llega a escribir marca ni auditoría.
4. **Comparación tolerante de refs.** Una fila con `cue_clinea` en blanco produce `"0175"` en
   vez de `"ESI-0175"`, y un número sin padding produce `"ESI-175"`: se cuentan como
   presentes igual (misma línea sin ceros a la izquierda, o fila sin línea con ese número).
   Otras líneas de la central (`_SG-0175`) **no** tapan una ausencia real.
5. **Solo refs del padrón** (`ESI-*`) **y ya sincronizadas alguna vez**. Una cuenta `MAN-*`,
   `TST-*`, `DEMO-*` o `SG-*` nunca estuvo en SoftGuard: no puede "desaparecer".
6. **Nunca cambia `Cuenta.estado`.** Es una señal para que un humano decida, no una baja.

Marcar una cuenta como ausente escribe la marca y su `AuditLog`
(`SG_CUENTA_AUSENTE_EN_CENTRAL`, `admin_id: "system"`) en una misma `$transaction`: la
cuenta nunca queda marcada sin el registro que explica de qué corrida salió.

Los contadores `ausentesNuevas` / `reaparecidas` y el motivo de aborto salen en el log del
cron y en el resumen de `CronRun`. En `/admin/sync-softguard` la sección "Cuentas que la
central dejó de listar" se renderiza **siempre**: si la última corrida abortó, muestra el
motivo (leído del resumen con `motivoAbortoAusenciasDeResumen`) para que "apagado" y
"funcionando sin ausencias" no se vean igual.

---

## Modo degradado

Si la central no está disponible (mantenimiento/microcorte), `restGet` invalida la cookie
de sesión y reintenta UNA vez con login fresco; si tampoco responde, lanza error y cada
consumidor degrada: el cron loguea y devuelve contadores en cero, y el multimonitor del
dashboard cae a los datos ya sincronizados en la DB con badge "SIN CONEXIÓN" (botón ↻ de
reconexión manual, `?relogin=1`). El portal sigue funcionando con sus propios datos.

---

## URL Launcher (operadores en DSS)

Para que los operadores del centro de monitoreo puedan ver el perfil comercial del cliente desde la pantalla de atención de SoftGuard:

1. En DSS: Administrador → Sistema → Configuración → Links Externos.
2. Agregar URL: `https://instalacionescob.ar/embed/cuenta/{softguard_ref}`.
3. La ruta `/embed/cuenta/[softguard_ref]` (Fase 4) verifica el token HMAC firmado con `SOFTGUARD_EMBED_SECRET` y muestra el perfil sin la navegación del portal.

---

## Diagrama de flujo de datos

```
SoftGuard DSS
     │ (evento de alarma recibido)
     ▼
API web :8080 (EventosPendientes / ReporteHistoricoMM)
     │ syncEventosWebApi() vía cron + lectura en vivo (/api/admin/eventos-live)
     ▼
EventoAlarma (PostgreSQL portal)
     │ query Prisma
     ▼
/portal/eventos  →  cliente ve sus eventos
/admin/eventos   →  admin ve todos los eventos
```

```
Cliente en portal
     │ solicita cambio de contacto (SolicitudCambioInfo)
     ▼
Admin aprueba en /admin/solicitudes-cambio
     │ (en Fase 4: lib/softguard/writes.ts → SolicitudesModificacion SoftGuard)
     ▼
Operador en DSS aplica el cambio en la cuenta
```
