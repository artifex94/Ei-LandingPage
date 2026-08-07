/**
 * Audiencias de tesorería — parametrización de las vistas compartidas.
 *
 * El módulo de tesorería vive en DOS árboles de rutas con audiencias reales y
 * distintas:
 *   - `/admin/*`   → solo rol ADMIN (gate duro en `app/admin/layout.tsx`).
 *   - `/cobros/*`  → ADMIN o empleado con `puede_facturar` (gate fino en
 *                    `app/cobros/layout.tsx`), sin acceso al resto del panel.
 *
 * Las dos audiencias comparten la MISMA vista (ver `PagosVista`,
 * `MorosidadVista`, `TesoreriaVista`, `ConciliacionVista`); lo único que cambia
 * es a dónde apuntan los links internos. Este módulo es la única fuente de esos
 * hrefs: nada de rutas hardcodeadas dentro de las vistas.
 *
 * Los links a fichas de administración (`/admin/clientes/[id]`,
 * `/admin/cuentas/[id]`) NO se resuelven acá: no dependen de la ruta por la que
 * se entró sino de la SESIÓN REAL (un ADMIN que entra por /cobros sí puede
 * abrirlas; un empleado con `puede_facturar` no). Eso se decide en cada vista
 * con `getSesionReal()`.
 */

export type AudienciaTesoreria = "ADMIN" | "COBROS";

export interface ConfigAudiencia {
  /** Raíz del área, para construir links o comparar rutas. */
  basePath: string;
  pagosHref: string;
  morosidadHref: string;
  tesoreriaHref: string;
  conciliacionHref: string;
  /** Facturación existe solo en el panel admin; en /cobros es `null`. */
  facturacionHref: string | null;
  /**
   * Guía contextual flotante (`TutorialContextual`). Hoy en `true` para las dos
   * audiencias: el agente de cobranza es justamente quien más la necesita, y
   * dejarla afuera era el hueco de /cobros. El flag queda como interruptor si
   * alguna audiencia futura necesita apagarla.
   */
  mostrarTutorial: boolean;
  /**
   * El área monta una barra de navegación inferior fija en mobile (`AreaNav
   * mobile`), así que todo elemento flotante anclado abajo tiene que subir para
   * no quedar tapado. El panel admin usa sidebar/drawer, sin barra inferior.
   */
  navInferiorMobile: boolean;
}

export const CONFIG_AUDIENCIA: Record<AudienciaTesoreria, ConfigAudiencia> = {
  ADMIN: {
    basePath: "/admin",
    pagosHref: "/admin/pagos",
    morosidadHref: "/admin/morosidad",
    tesoreriaHref: "/admin/tesoreria",
    conciliacionHref: "/admin/conciliacion",
    facturacionHref: "/admin/facturacion",
    mostrarTutorial: true,
    navInferiorMobile: false,
  },
  COBROS: {
    basePath: "/cobros",
    pagosHref: "/cobros/pagos",
    // El home del área de cobros ES la morosidad (no hay /cobros/morosidad).
    morosidadHref: "/cobros",
    tesoreriaHref: "/cobros/tesoreria",
    conciliacionHref: "/cobros/conciliacion",
    facturacionHref: null,
    mostrarTutorial: true,
    navInferiorMobile: true,
  },
};

/** Atajo de lectura para las vistas: `const cfg = configDe(audiencia)`. */
export function configDe(audiencia: AudienciaTesoreria): ConfigAudiencia {
  return CONFIG_AUDIENCIA[audiencia];
}
