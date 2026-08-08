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
 * `fetchCuentasDealer` pagina y avisa cuando no pudo juntar todo lo que la
 * central declara (`respuestaTruncada`, la guarda (a) de acá abajo). Pero eso
 * cubre solo lo que la grilla SE DECLARA a sí misma: una respuesta corta con
 * un `total` que coincide (timeout parcial que devuelve menos y lo informa
 * como si fuera todo, permisos que se caen a mitad de sesión y recortan la
 * visibilidad) llega igual con HTTP 200 y JSON válido. Un recorrido inverso
 * ingenuo leería eso como "se dieron de baja 80 cuentas de golpe" y ensuciaría
 * el padrón entero. Por eso además de creerle al flag se mide la cobertura.
 *
 * ── Qué mide el denominador (y por qué NO son "todas las vivas") ─────────────
 * Se mide contra las cuentas que la central listó en la ÚLTIMA corrida
 * (`sg_synced_at` == el máximo del padrón), no contra todas las que el portal
 * cree vivas. La diferencia no es cosmética: es un DELTA entre dos corridas,
 * no un backlog acumulado.
 *
 * Medir contra "todas las vivas" se autobloquea: si el portal arranca con 19
 * cuentas que la central hace rato no lista (justo la deriva que este feature
 * existe para descubrir), la cobertura da 165/184 = 89.7% < 90% → no se marca
 * nada → `sg_ausente_desde` sigue null en las 184 → el denominador nunca baja
 * → la corrida siguiente calcula el mismo 89.7%. Deadlock permanente y en
 * silencio. Con el denominador por corrida, esas 19 no están en el
 * denominador (la central no las listó la corrida pasada tampoco), la
 * cobertura da 165/165 y el backlog se marca, que es exactamente para lo que
 * se escribió esto.
 *
 * 0.9 tolera que entre dos corridas del cron (cada 5 minutos) desaparezca
 * hasta el 10% de lo que la central venía listando. Esa magnitud de bajas
 * reales en cinco minutos no existe en este negocio (el ritmo real es de unas
 * pocas por mes), así que por encima de ese salto la explicación probable es
 * la API, no el cliente.
 *
 * Ojo si el padrón crece: la guarda es un PORCENTAJE, así que la tolerancia
 * absoluta escala con el padrón (a 400 cuentas serían 40 marcas de una). Si eso
 * empieza a incomodar, el arreglo es un tope absoluto además del ratio, no
 * subir el porcentaje.
 */
export const COBERTURA_MINIMA = 0.9;

/**
 * Horas de ausencia CONTINUA antes de estampar la marca (histéresis).
 *
 * Sin esto alcanzaba UNA respuesta para escribir `sg_ausente_desde` y su
 * `AuditLog`: la central omite una cuenta por un timeout parcial, porque
 * alguien la estaba editando en el CRM o por un cambio momentáneo de
 * Situación, y queda un evento de auditoría permanente. La marca en la DB se
 * autocura cuando la cuenta reaparece (`limpiar`), pero el rastro de auditoría
 * no: quien abra la cuenta para decidir la baja lee "la central dejó de
 * listarla 52 veces" sobre una cuenta que estuvo listada de forma continua
 * salvo 52 parpadeos de 5 minutos.
 *
 * 24 h es el mismo criterio que ya declara el schema ("un hueco de un día no
 * es lo mismo que una baja real"): con el cron cada 5 minutos son ~288
 * corridas consecutivas sin que la central la liste. Atrasa la señal un día
 * sobre algo que se lee en días, y a cambio ningún problema transitorio de la
 * API llega a escribir auditoría.
 */
export const HORAS_CORROBORACION = 24;
const MS_CORROBORACION = HORAS_CORROBORACION * 3_600_000;

export interface CuentaParaAusencia {
  softguard_ref: string;
  /**
   * Última corrida en la que la central listó ESTA cuenta.
   * null = nunca se sincronizó → no puede "desaparecer" de la central.
   */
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

/** Parte "ESI-0175" en línea + número. Sin guión = ref sin línea ("0175"). */
function partirRef(ref: string): { linea: string; numero: string } {
  const i = ref.indexOf("-");
  if (i < 0) return { linea: "", numero: ref };
  return { linea: ref.slice(0, i), numero: ref.slice(i + 1) };
}

/** "0175" y "175" son la misma cuenta para la central: se comparan sin padding. */
function normalizarNumero(numero: string): string {
  return numero.trim().toUpperCase().replace(/^0+(?=.)/, "");
}

/**
 * ¿La respuesta de la central contiene ESTA cuenta? (comparación tolerante)
 *
 * La ref del portal se arma con `refCuenta(cue_clinea, cue_ncuenta)`, y ninguno
 * de los dos campos está garantizado: `cue_clinea` es opcional en la grilla
 * (una fila con la línea en blanco produce "0175" en vez de "ESI-0175") y el
 * número viaja con padding de espacios que puede o no traer ceros a la
 * izquierda ("ESI-175" por "ESI-0175"). Comparar solo por igualdad exacta
 * convierte esas dos rarezas de formato en "la central dejó de listar la
 * cuenta": una cuenta VIVA queda marcada como ausente, y como son una o dos
 * filas pasan MUY por debajo de la guarda de cobertura, que no las ve.
 *
 * Por eso una cuenta se considera presente si la respuesta trae:
 *   - su ref exacta, o
 *   - la misma línea con el mismo número sin padding ("ESI-175" ≡ "ESI-0175"), o
 *   - una fila SIN línea con ese número ("0175" ≡ "ESI-0175").
 *
 * La comparación por número se limita a la MISMA línea (o a las filas sin
 * línea): otras líneas de la central (`_SG-0175`) son cuentas distintas y no
 * deben tapar una ausencia real. Ante la duda, se prefiere NO marcar.
 */
function indexarRespuesta(refs: Set<string>): (ref: string) => boolean {
  const numerosPorLinea = new Map<string, Set<string>>();
  for (const ref of refs) {
    const { linea, numero } = partirRef(ref);
    const clave = linea.toUpperCase();
    let numeros = numerosPorLinea.get(clave);
    if (!numeros) {
      numeros = new Set<string>();
      numerosPorLinea.set(clave, numeros);
    }
    numeros.add(normalizarNumero(numero));
  }

  return (ref: string) => {
    if (refs.has(ref)) return true;
    const { linea, numero } = partirRef(ref);
    const n = normalizarNumero(numero);
    return (
      numerosPorLinea.get(linea.toUpperCase())?.has(n) === true ||
      numerosPorLinea.get("")?.has(n) === true
    );
  };
}

/**
 * Decide qué cuentas pasan a ausentes y cuáles vuelven, comparando el padrón
 * del portal contra las refs que trajo la central en ESTA respuesta.
 *
 * `cuentasDelPortal` ya viene filtrado por el llamador: sin BAJA_DEFINITIVA
 * (una cuenta que ya se dio de baja no necesita que le avisen que no está).
 *
 * `ahora` viaja en el contrato porque la corroboración se mide contra el reloj
 * (`HORAS_CORROBORACION`) y porque la fecha la estampa el llamador sobre las
 * refs de `marcar`: tenerla acá deja explícito de qué corrida es la marca.
 */
export function decidirAusencias(args: {
  refsEnRespuesta: Set<string>;
  cuentasDelPortal: CuentaParaAusencia[];
  ahora: Date;
  /**
   * La central entregó menos cuentas de las que declara tener (lo que el ACL
   * expone como `completo: false`: la grilla corta, ignora la paginación o la
   * lista se agota en el tope de páginas). Es la evidencia DIRECTA de que la
   * respuesta vino cortada — no una heurística — así que aborta sin discusión.
   */
  respuestaTruncada?: boolean;
}): DecisionAusencias {
  const { refsEnRespuesta, cuentasDelPortal, ahora, respuestaTruncada = false } = args;
  const estaEnLaRespuesta = indexarRespuesta(refsEnRespuesta);

  // Reaparecer es un hecho POSITIVO: la cuenta está en la respuesta, no hay
  // nada que inferir. Por eso se limpia siempre, incluso si abortamos el resto
  // — una respuesta corta puede estar incompleta, pero lo que trajo, lo trajo.
  // Dejar una marca vieja puesta le haría decir al informe "hace 47 días que no
  // aparece" sobre una cuenta que la central acaba de listar.
  const limpiar = cuentasDelPortal
    .filter((c) => c.sg_ausente_desde !== null && estaEnLaRespuesta(c.softguard_ref))
    .map((c) => c.softguard_ref);

  // Guarda (a): la respuesta se declara incompleta a sí misma. Hecho duro, no
  // heurística: inferir bajas del silencio de una lista que sabemos cortada es
  // exactamente el error que la guarda de porcentaje intenta adivinar.
  if (respuestaTruncada) {
    return {
      marcar: [],
      limpiar,
      motivoAborto:
        "respuesta truncada: la central entregó menos cuentas de las que informa tener — " +
        "no se infieren bajas hasta tener el padrón completo",
    };
  }

  // Guarda (b): solo cuentas que la central alguna vez tuvo.
  const candidatas = cuentasDelPortal.filter(
    (c) => esRefDelPadron(c.softguard_ref) && c.sg_synced_at !== null,
  );

  // Corrida anterior del sync: `sg_synced_at` se estampa con un único `ahora`
  // sobre TODO lo que la central devolvió, así que su máximo es el timestamp de
  // la última corrida y sirve de línea de base sin guardar estado aparte.
  const ultimoSync = candidatas.reduce(
    (max, c) => Math.max(max, c.sg_synced_at!.getTime()),
    0,
  );

  // Guarda (c): caída brusca respecto de la corrida anterior → no marcamos nada.
  const vistasUltimaCorrida = candidatas.filter(
    (c) => c.sg_ausente_desde === null && c.sg_synced_at!.getTime() >= ultimoSync,
  );
  if (vistasUltimaCorrida.length > 0) {
    const presentes = vistasUltimaCorrida.filter((c) => estaEnLaRespuesta(c.softguard_ref)).length;
    const cobertura = presentes / vistasUltimaCorrida.length;
    if (cobertura < COBERTURA_MINIMA) {
      return {
        marcar: [],
        limpiar,
        motivoAborto:
          `respuesta sospechosamente chica: la central listó ${presentes} de ${vistasUltimaCorrida.length} ` +
          `cuentas que sí listaba en la corrida anterior ` +
          `(${(cobertura * 100).toFixed(1)}% < ${(COBERTURA_MINIMA * 100).toFixed(0)}%) — ` +
          `probable problema de la API, no bajas masivas`,
      };
    }
  }

  // Ya marcadas: se dejan como están. La fecha ORIGINAL es el dato que importa
  // ("hace 47 días"); re-estamparla en cada corrida la resetearía a "hace 0".
  //
  // Guarda (d): la ausencia tiene que estar CORROBORADA. Dos condiciones, y las
  // dos miran `sg_synced_at` (la última corrida en la que la central sí la
  // listó), que ya es la memoria por cuenta del sync:
  //   - `< ultimoSync`: faltó también en la corrida anterior. Es relativo a
  //     propósito — si el cron estuvo caído tres días, TODAS las cuentas tienen
  //     `sg_synced_at` viejo y ninguna ausencia estrenada en la primera corrida
  //     de vuelta se toma por buena.
  //   - `>= HORAS_CORROBORACION`: además, hace un día que no aparece.
  const marcar = candidatas
    .filter(
      (c) =>
        c.sg_ausente_desde === null &&
        !estaEnLaRespuesta(c.softguard_ref) &&
        c.sg_synced_at!.getTime() < ultimoSync &&
        ahora.getTime() - c.sg_synced_at!.getTime() >= MS_CORROBORACION,
    )
    .map((c) => c.softguard_ref);

  return { marcar, limpiar };
}
