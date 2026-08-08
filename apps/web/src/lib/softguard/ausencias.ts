/**
 * Recorrido inverso del sync de cuentas: qué cuentas del portal DEJÓ de listar
 * la central.
 *
 * `syncCuentasWebApi` recorre lo que la central devuelve y actualiza el espejo.
 * Las cuentas del portal que SoftGuard ya no lista nunca se tocaban: su
 * proyección `sg_*` envejecía y nadie se enteraba. Y esa ausencia es la señal
 * más fuerte de que una cuenta está realmente de baja — mucho más fuerte que
 * `sg_situacion` o que la falta de eventos.
 *
 * Este módulo decide, SIN IO, qué refs pasan a "ausente" y cuáles vuelven.
 * `sync.ts` lo alimenta y persiste (`Cuenta.sg_ausente_desde`).
 *
 * ── Lo que este módulo NO hace ────────────────────────────────────────────────
 * NO decide bajas. `Cuenta.estado` no se toca ni acá ni en el sync: dar de baja
 * es SIEMPRE decisión humana. Esto produce una señal fechada para que el
 * informe de brecha diga "hace N días que la central no la lista" y un humano
 * mire. Confundir señal con decisión sería dar de baja clientes por un timeout
 * de la API.
 *
 * SIN `import "server-only"`: es lógica pura y los CLIs (crons bajo tsx) tienen
 * que poder importar la cadena que lo incluye.
 */

/** Prefijo de las refs que vienen del padrón de SoftGuard ("ESI-0175"). */
const PREFIJO_PADRON = "ESI-";

/**
 * Cobertura mínima de la respuesta para creerle a una ausencia.
 *
 * `fetchCuentasDealer` hace UN request (`page=1&start=0&limit=1000`) y NO
 * pagina: se queda con `rows` y descarta el `total` que informa la grilla ExtJS.
 * Si la central corta la lista (paginación, timeout parcial, permisos que se
 * caen a mitad de sesión), la respuesta llega igual con HTTP 200 y JSON válido:
 * un recorrido inverso ingenuo leería eso como "se dieron de baja 80 cuentas de
 * golpe" y ensuciaría el padrón entero.
 *
 * 0.9 sobre las 184 cuentas ESI- sincronizadas que hoy tiene el portal tolera
 * hasta 18 desapariciones simultáneas entre dos corridas del cron (cada 5
 * minutos). Dieciocho bajas reales en cinco minutos no existen en este negocio
 * (el ritmo real es de unas pocas por mes), así que por encima de ese salto la
 * explicación probable es la API, no el cliente. El umbral es deliberadamente
 * conservador: el costo de NO marcar es enterarse en la próxima corrida; el de
 * marcar de más es un informe que propone bajas falsas.
 *
 * Ojo si el padrón crece: la guarda es un PORCENTAJE, así que la tolerancia
 * absoluta escala con el padrón (a 400 cuentas serían 40 marcas de una). Si eso
 * empieza a incomodar, el arreglo es un tope absoluto además del ratio, no
 * subir el porcentaje.
 *
 * Ojo con el denominador: se mide sobre las cuentas que el portal cree VIVAS en
 * la central (`sg_ausente_desde === null`). Las ya marcadas se esperan
 * ausentes; incluirlas iría envenenando el ratio hasta abortar el recorrido
 * inverso para siempre.
 */
export const COBERTURA_MINIMA = 0.9;

export interface CuentaParaAusencia {
  softguard_ref: string;
  /** null = nunca se sincronizó → no puede "desaparecer" de la central. */
  sg_synced_at: Date | null;
  /** null = la central la sigue listando. */
  sg_ausente_desde: Date | null;
}

export interface DecisionAusencias {
  /** Refs a marcar con `sg_ausente_desde = ahora`. */
  marcar: string[];
  /** Refs que reaparecieron → `sg_ausente_desde = null`. */
  limpiar: string[];
  /** Presente cuando NO se evaluaron ausencias nuevas (y por qué). */
  motivoAborto?: string;
}

/**
 * ¿La ref pertenece al padrón de SoftGuard?
 *
 * Mismo criterio que `PREFIJO_REF` en `src/lib/padron/matcheo.ts`: las cuentas
 * que vienen de la central se identifican con "ESI-<número>". Las refs
 * sintéticas del portal (`MAN-*` de un alta manual, `TST-*`, `DEMO-*`, `SG-*`
 * tipeadas a mano) NUNCA estuvieron en SoftGuard, así que decir que "la central
 * dejó de listarlas" sería mentira.
 */
export function esRefDelPadron(softguard_ref: string): boolean {
  return softguard_ref.startsWith(PREFIJO_PADRON);
}

/**
 * Decide qué cuentas pasan a ausentes y cuáles vuelven, comparando el padrón
 * del portal contra las refs que trajo la central en ESTA respuesta.
 *
 * `cuentasDelPortal` ya viene filtrado por el llamador: sin BAJA_DEFINITIVA
 * (una cuenta que ya se dio de baja no necesita que le avisen que no está).
 *
 * `ahora` viaja en el contrato aunque la decisión no dependa del reloj: la
 * fecha la estampa el llamador sobre las refs de `marcar`, y tenerla acá deja
 * explícito de qué corrida es la marca.
 */
export function decidirAusencias(args: {
  refsEnRespuesta: Set<string>;
  cuentasDelPortal: CuentaParaAusencia[];
  ahora: Date;
}): DecisionAusencias {
  const { refsEnRespuesta, cuentasDelPortal } = args;

  // Reaparecer es un hecho POSITIVO: la cuenta está en la respuesta, no hay
  // nada que inferir. Por eso se limpia siempre, incluso si abortamos el resto
  // — una respuesta corta puede estar incompleta, pero lo que trajo, lo trajo.
  // Dejar una marca vieja puesta le haría decir al informe "hace 47 días que no
  // aparece" sobre una cuenta que la central acaba de listar.
  const limpiar = cuentasDelPortal
    .filter((c) => c.sg_ausente_desde !== null && refsEnRespuesta.has(c.softguard_ref))
    .map((c) => c.softguard_ref);

  // Guarda (b): solo cuentas que la central alguna vez tuvo.
  const candidatas = cuentasDelPortal.filter(
    (c) => esRefDelPadron(c.softguard_ref) && c.sg_synced_at !== null,
  );

  // Guarda (a): respuesta sospechosamente chica → no marcamos nada.
  const esperadas = candidatas.filter((c) => c.sg_ausente_desde === null);
  if (esperadas.length > 0) {
    const presentes = esperadas.filter((c) => refsEnRespuesta.has(c.softguard_ref)).length;
    const cobertura = presentes / esperadas.length;
    if (cobertura < COBERTURA_MINIMA) {
      return {
        marcar: [],
        limpiar,
        motivoAborto:
          `respuesta sospechosamente chica: la central listó ${presentes} de ${esperadas.length} ` +
          `cuentas vivas (${(cobertura * 100).toFixed(1)}% < ${(COBERTURA_MINIMA * 100).toFixed(0)}%) — ` +
          `probable problema de la API, no bajas masivas`,
      };
    }
  }

  // Ya marcadas: se dejan como están. La fecha ORIGINAL es el dato que importa
  // ("hace 47 días"); re-estamparla en cada corrida la resetearía a "hace 0".
  const marcar = candidatas
    .filter((c) => c.sg_ausente_desde === null && !refsEnRespuesta.has(c.softguard_ref))
    .map((c) => c.softguard_ref);

  return { marcar, limpiar };
}
