/**
 * Cómo se le NOMBRAN a una persona las cosas de la auditoría del padrón.
 *
 * Todo lo que este módulo produce es texto que Rami va a leer en pantalla, y
 * por eso acá no entra una sola palabra del modelo de datos: nadie sabe qué es
 * un `contacto_norm`, una `SenalMatch` ni un `VinculoExterno`. El vocabulario
 * de la base sirve para programar; el de la pantalla tiene que servir para
 * decidir si un cliente es el mismo en los dos sistemas.
 *
 * TRIPLE CANAL (WCAG 2.2 AA, criterio 1.4.1): ningún estado se comunica sólo
 * con color. Cada nivel devuelve `etiqueta` (texto), `icono` (glifo gráfico) y
 * `variante` (color) — quien renderiza tiene que usar los tres. El `icono` es
 * una CLAVE, no un componente: este módulo es puro y no importa React, así que
 * la traducción a un ícono concreto la hace la vista.
 *
 * PURO Y SIN `server-only`: se importa desde componentes de cliente y desde
 * `scripts/auditar-padron.ts` bajo tsx.
 */

import type { BadgeVariant } from "@/components/ui/Badge";
import type { ClaseBrecha, FuerzaEvidencia } from "./brecha";
import type { ConfianzaFaltante, MotivoDudoso } from "./faltantes";
import type { CandidatoTitular, ConfianzaMatch, EstadoDecision, SenalMatch } from "./tipos";

/** Clave de ícono. La vista la mapea a un componente concreto. */
export type IconoEstado =
  | "resuelto"
  | "seguro"
  | "casi"
  | "revisar"
  | "flojo"
  | "sin-candidato"
  | "alta"
  | "fuera"
  | "evidencia-fuerte"
  | "evidencia-media"
  | "evidencia-debil";

export interface Distintivo {
  /** Qué dice el rótulo. Es el canal que funciona sin ver colores ni íconos. */
  etiqueta: string;
  /** Una línea explicando por qué el sistema dice eso. */
  glosa: string;
  icono: IconoEstado;
  variante: BadgeVariant;
}

/**
 * Qué tan confiable es la propuesta, en criollo.
 *
 * "ALTA" y "MEDIA_CONFIRMADA" comparten el verde a propósito: las dos se
 * preseleccionan y para el que decide son el mismo grupo ("esto lo podés
 * aceptar de una"). Lo que las distingue —cuánto se apoya la conclusión— va en
 * el ícono y en la glosa, que es donde la distinción se puede leer.
 */
const CONFIANZA: Record<ConfianzaMatch, Distintivo> = {
  DECIDIDA: {
    etiqueta: "Ya lo resolviste",
    glosa: "Lo decidió una persona: manda sobre cualquier parecido de nombre.",
    icono: "resuelto",
    variante: "info",
  },
  ALTA: {
    etiqueta: "Seguro",
    glosa: "El nombre trae el código de abonado, o es idéntico al del portal.",
    icono: "seguro",
    variante: "success",
  },
  MEDIA_CONFIRMADA: {
    etiqueta: "Casi seguro",
    glosa: "El nombre se parece mucho y además coincide la cantidad de cuentas.",
    icono: "casi",
    variante: "success",
  },
  MEDIA: {
    etiqueta: "Hay que mirarlo",
    glosa: "Hay candidatos parecidos, pero ninguno se confirma solo.",
    icono: "revisar",
    variante: "warning",
  },
  BAJA: {
    etiqueta: "Parecido flojo",
    glosa: "El parecido es débil: puede ser cualquiera de la lista, o ninguno.",
    icono: "flojo",
    variante: "danger",
  },
  SIN_CANDIDATO: {
    etiqueta: "Sin candidato",
    glosa: "No se parece a ningún cliente del portal.",
    icono: "sin-candidato",
    variante: "neutral",
  },
};

export function distintivoConfianza(confianza: ConfianzaMatch): Distintivo {
  return CONFIANZA[confianza];
}

/** En qué quedó la revisión humana, dicho para el que la lee, no para la base. */
const DECISION: Record<EstadoDecision, Distintivo> = {
  PENDIENTE: {
    etiqueta: "Sin decidir",
    glosa: "Es una propuesta del sistema: todavía no la confirmó nadie.",
    icono: "revisar",
    variante: "neutral",
  },
  VINCULADO: {
    etiqueta: "Es este cliente",
    glosa: "El contacto de Treinta y el titular del portal son la misma persona.",
    icono: "resuelto",
    variante: "success",
  },
  DESCARTADO: {
    etiqueta: "Ninguno de los candidatos",
    glosa: "Se revisó la lista y no era ninguno. No se vuelve a preguntar.",
    icono: "fuera",
    variante: "neutral",
  },
  SIN_CLIENTE: {
    etiqueta: "Falta darlo de alta",
    glosa: "Treinta le factura y en el portal no existe: es un alta pendiente.",
    icono: "alta",
    variante: "warning",
  },
  IGNORADO: {
    etiqueta: "No es cliente de abono",
    glosa: "Es una venta suelta, un proveedor o algo que no se monitorea.",
    icono: "fuera",
    variante: "neutral",
  },
};

export function distintivoDecision(estado: EstadoDecision): Distintivo {
  return DECISION[estado];
}

/**
 * En qué estado está una cuenta del portal, dicho para el que la lee.
 *
 * Hace falta acá porque la sección de diferencias LISTA las cuentas de un titular
 * cuando el portal tiene más de las que Treinta factura, y el estado es lo que
 * distingue las tres lecturas posibles: una cuenta suspendida hace pensar en
 * deuda, una en mantenimiento en un servicio parado, y una activa en una cuenta
 * que Treinta factura bajo otro contacto.
 */
const ESTADO_CUENTA: Record<string, Distintivo> = {
  ACTIVA: {
    etiqueta: "Activa",
    glosa: "Se le factura todos los meses.",
    icono: "seguro",
    variante: "success",
  },
  SUSPENDIDA_PAGO: {
    etiqueta: "Suspendida por falta de pago",
    glosa: "El servicio está cortado por deuda, pero la cuenta sigue existiendo.",
    icono: "flojo",
    variante: "warning",
  },
  EN_MANTENIMIENTO: {
    etiqueta: "En mantenimiento",
    glosa: "Está parada por un trabajo técnico.",
    icono: "revisar",
    variante: "info",
  },
  BAJA_DEFINITIVA: {
    etiqueta: "Dada de baja",
    glosa: "Ya no se monitorea ni se factura.",
    icono: "fuera",
    variante: "neutral",
  },
};

/** Estado desconocido: se muestra igual, pero sin inventarle un significado. */
const ESTADO_DESCONOCIDO: Distintivo = {
  etiqueta: "Estado sin traducir",
  glosa: "La cuenta está en un estado que esta pantalla todavía no sabe explicar.",
  icono: "revisar",
  variante: "neutral",
};

export function distintivoEstadoCuenta(estado: string): Distintivo {
  return ESTADO_CUENTA[estado] ?? ESTADO_DESCONOCIDO;
}

/**
 * Qué tan lista está la propuesta de alta de una cuenta faltante.
 *
 * Las tres dicen lo mismo en distinto grado: si el sistema ya sabe QUÉ cuenta
 * dar de alta. Nunca dicen "ya está": el alta la confirma una persona.
 */
const FALTANTE: Record<ConfianzaFaltante, Distintivo> = {
  ALTA: {
    etiqueta: "Cuenta identificada",
    glosa: "SoftGuard tiene justo las cuentas que faltan: hay que confirmar el alta.",
    icono: "alta",
    variante: "success",
  },
  MEDIA: {
    etiqueta: "Hay que elegir cuál",
    glosa: "SoftGuard tiene cuentas de este cliente, pero no la misma cantidad que falta.",
    icono: "revisar",
    variante: "warning",
  },
  BAJA: {
    etiqueta: "Confirmá de quién es",
    glosa: "La cantidad cuadra, pero el parecido no alcanza para dar de alta sin mirar SoftGuard.",
    icono: "flojo",
    variante: "danger",
  },
  SIN_CANDIDATA: {
    etiqueta: "Falta el código de abonado",
    glosa: "En el reporte de SoftGuard no hay ninguna cuenta sin importar de este cliente.",
    icono: "sin-candidato",
    variante: "neutral",
  },
};

export function distintivoFaltante(confianza: ConfianzaFaltante): Distintivo {
  return FALTANTE[confianza];
}

/**
 * Qué es exactamente lo que hace dudar de una candidata.
 *
 * La glosa del distintivo dice que hay que confirmar; esto dice QUÉ confirmar,
 * que es lo único que convierte el aviso en una acción. Las dos situaciones se
 * ven idénticas en pantalla —una cuenta, una faltante— y se resuelven distinto:
 * en una hay que leer el nombre completo en SoftGuard, en la otra hay que decidir
 * entre dos clientes del portal.
 */
const MOTIVO_DUDOSO: Record<MotivoDudoso, string> = {
  una_sola_palabra:
    "El parecido se apoya en UNA sola palabra del nombre, así que la cuenta puede ser de otro cliente que la comparte. Abrila en SoftGuard y fijate el nombre completo antes de confirmar.",
  cuenta_disputada:
    "Esa misma cuenta le calza igual de bien a otro cliente del portal, y el sistema no tiene con qué decidir cuál de los dos es. Confirmalo en SoftGuard antes de darla de alta.",
};

export function motivoFaltanteDudoso(motivo: MotivoDudoso): string {
  return MOTIVO_DUDOSO[motivo];
}

/**
 * Qué hacer cuando SoftGuard trae candidatas pero la cantidad no cuadra.
 *
 * Los dos lados del desajuste piden cosas distintas y hasta ahora la pantalla
 * sólo decía la mitad: con MÁS candidatas que faltantes hay que elegir, pero con
 * MENOS no hay nada que elegir —hay que dar de alta lo que hay y conseguir a
 * mano el código de lo que falta—. Decirle "elegí cuál" a alguien que tiene una
 * sola opción lo deja mirando una fila sin salida.
 */
export function explicacionCandidatas(candidatas: number, faltan: number): string {
  const base =
    `SoftGuard tiene ${cuentas(candidatas)} de este cliente sin importar ` +
    `y al portal le ${faltanCuentas(faltan)}`;
  if (candidatas > faltan) return `${base}: elegí cuál dar de alta.`;
  return `${base}: con eso no alcanza. Lo que quede hay que cargarlo a mano con el código que saques de SoftGuard.`;
}

/**
 * Las TRES lecturas posibles de que el portal tenga más cuentas que las que
 * Treinta factura en el mes. Ninguna se puede descartar desde esta pantalla.
 *
 * Van escritas y juntas a propósito: el número solo ("−2") empuja a la
 * conclusión más cara —"estamos cobrando de más, hay que dar de baja"— cuando la
 * explicación más probable es la primera, que no requiere tocar nada.
 */
export function lecturasCuentasDeMas(periodoLargo: string): { titulo: string; detalle: string }[] {
  return [
    {
      titulo: "Ya pagó esas cuentas",
      detalle: `La planilla de Treinta es de DEUDAS: lo que el cliente pagó de ${periodoLargo} no figura. Es la explicación más probable y no hay que hacer nada.`,
    },
    {
      titulo: "La cuenta está de baja y el portal no se enteró",
      detalle:
        "Se desconectó la instalación pero en el portal quedó viva. Ahí sí hay que darla de baja, desde la ficha de la cuenta.",
    },
    {
      titulo: "Treinta la factura bajo otro contacto",
      detalle:
        "El mismo cliente tiene dos fichas en Treinta y esta cuenta cuelga de la otra. Se resuelve vinculando ese contacto en la cola de decisiones.",
    },
  ];
}

// ── La brecha ────────────────────────────────────────────────────────────────

/**
 * Cuánto se apoya la sospecha sobre una cuenta.
 *
 * NINGUNA de las tres dice "esta cuenta está de baja": la más alta dice que
 * tres sistemas distintos apuntan para el mismo lado, que es lo máximo que se
 * puede afirmar con un export de deudas. Por eso las tres glosas terminan en
 * una llamada telefónica y ninguna en una acción del portal.
 */
const FUERZA: Record<FuerzaEvidencia, Distintivo> = {
  FUERTE: {
    etiqueta: "Tres señales",
    glosa: "Treinta no la factura, la central la tiene caída y hace meses que no paga. Llamalo primero a este.",
    icono: "evidencia-fuerte",
    variante: "danger",
  },
  MEDIA: {
    etiqueta: "Dos señales",
    glosa: "Dos sistemas distintos apuntan para el mismo lado. Vale la llamada.",
    icono: "evidencia-media",
    variante: "warning",
  },
  DEBIL: {
    etiqueta: "Una señal",
    glosa: "Lo único que hay es que no figura en la planilla de deudas, y eso lo explica un pago.",
    icono: "evidencia-debil",
    variante: "neutral",
  },
};

export function distintivoFuerza(fuerza: FuerzaEvidencia): Distintivo {
  return FUERZA[fuerza];
}

/** Cómo se llama cada señal en pantalla, en la columna que la muestra. */
export const NOMBRE_SENAL = {
  ausenteEnTreinta: "No la factura Treinta",
  softguardInactiva: "Caída en la central",
  sinPagosRecientes: "Sin pagos recientes",
} as const;

/**
 * Qué es cada uno de los tres grupos en los que se parte lo que el portal cobra.
 *
 * El orden importa y va de lo tranquilo a lo que preocupa: primero lo que
 * Treinta factura (nada que hacer), después lo que probablemente factura bajo
 * otro nombre (se resuelve en la cola), y recién al final lo que no tiene
 * ningún rastro. Al revés, la pantalla abre con la cifra más alarmante y el
 * contexto que la desinfla llega tarde.
 */
const GRUPO_BRECHA: Record<ClaseBrecha, { titulo: string; detalle: string }> = {
  FACTURADAS: {
    titulo: "Treinta las factura",
    detalle:
      "El cliente está identificado en los dos sistemas. Acá no hay nada que preguntar: lo que se cobra tiene su respaldo.",
  },
  RECLAMADAS: {
    titulo: "Treinta las factura bajo otro nombre",
    detalle:
      "Hay un contacto de Treinta que se parece a este cliente pero todavía nadie confirmó que sea el mismo. Se resuelve en la cola de decisiones, no por teléfono.",
  },
  SIN_RASTRO: {
    titulo: "Ningún rastro en Treinta",
    detalle:
      "Ningún contacto de la planilla se parece a este cliente. Acá está el techo de la brecha: puede ser que ya haya pagado, o que la cuenta esté de baja hace meses.",
  },
};

export function tituloGrupoBrecha(clase: ClaseBrecha): string {
  return GRUPO_BRECHA[clase].titulo;
}

export function detalleGrupoBrecha(clase: ClaseBrecha): string {
  return GRUPO_BRECHA[clase].detalle;
}

/**
 * Qué se puede afirmar de una cuenta que el portal NO cobra, dado lo que Treinta
 * le factura a su titular.
 *
 * ACÁ NO SE DICE "SE PIERDE SEGURO" SIN CONTAR LAS CUENTAS, y es la corrección
 * más importante de esta pantalla. Que el titular figure en Treinta prueba que
 * Treinta le factura AL CLIENTE, nunca que le facture ESA cuenta: la planilla
 * dice cuántas cuentas tiene, jamás cuáles (ver `armarBrecha`). Un cliente con 9
 * cuentas al que Treinta le factura 7 puede tener una suspendida y seguir
 * emitiendo 8 cuotas — no se pierde un peso, y la versión anterior de este texto
 * empujaba a re-emitirle la cuota a un cliente suspendido por deuda o a sacarle
 * una factura legítima de Treinta.
 *
 * Lo único que prueba una pérdida es la CANTIDAD: cuántas cuentas le factura
 * Treinta por encima de las que el portal le cobra.
 */
export function veredictoSubfacturacion(cuenta: {
  cuentasEnTreinta: number;
  cuentasCobradasDelTitular: number;
  treintaFacturaDeMas: number;
}): { titulo: string; detalle: string; alerta: boolean } {
  if (cuenta.treintaFacturaDeMas > 0) {
    return {
      alerta: true,
      titulo: `Treinta le factura ${cuentas(cuenta.treintaFacturaDeMas)} más de las que el portal le cobra`,
      detalle:
        `Le factura ${cuentas(cuenta.cuentasEnTreinta)} y el portal le cobra ${cuenta.cuentasCobradasDelTitular}. ` +
        "Ahí sí hay plata en juego: o se vuelve a cobrar, o se deja de facturar esa cantidad en Treinta.",
    };
  }

  if (cuenta.cuentasEnTreinta > 0) {
    return {
      alerta: false,
      titulo: "Treinta le factura al cliente, pero no necesariamente esta cuenta",
      detalle:
        `Le factura ${cuentas(cuenta.cuentasEnTreinta)} y el portal ya le cobra ${cuenta.cuentasCobradasDelTitular}: ` +
        "alcanza para cubrirlas. La planilla dice cuántas cuentas, nunca cuáles, así que de acá no sale que se " +
        "pierda plata. Confirmalo con el listado de contactos de Treinta.",
    };
  }

  return {
    alerta: false,
    titulo: "No figura en esta planilla",
    detalle:
      "Pero la planilla es de deudas: puede estar facturándose igual. Confirmalo con el listado de contactos " +
      "de Treinta.",
  };
}

/**
 * La antigüedad del pago NO se rotula acá: la escribe `detalleDePagos`
 * (`brecha.ts`).
 *
 * Es la misma razón por la que `detalleDeSoftguard` tampoco vive en este módulo:
 * la frase honesta interpola el período de la primera cuota emitida, que es un
 * dato de esa evaluación y no un rótulo fijo que se pueda tabular. La versión
 * tabulable que hubo acá —"Nunca registró un pago en el portal"— era cierta y a
 * la vez engañosa: repetida en 52 filas se lee como 52 clientes que dejaron de
 * pagar, cuando lo que pasa es que el portal recién empezó a emitir cuotas.
 */

/** Por qué el sistema propuso a este titular, sin nombres de variable. */
const SENAL: Record<SenalMatch, string> = {
  codigo_abonado: "trae el código de abonado en el nombre",
  nombre_exacto: "el nombre es idéntico",
  acronimo: "coinciden las siglas",
  tokens: "coinciden palabras del nombre",
  decision_previa: "ya lo decidiste para un contacto que se llama casi igual",
};

export function motivoDeSenal(senal: SenalMatch): string {
  return SENAL[senal];
}

/** Plural simple: "1 cuenta" / "3 cuentas". */
export function cuentas(n: number): string {
  return n === 1 ? "1 cuenta" : `${n} cuentas`;
}

/**
 * "falta 1 cuenta" / "faltan 3 cuentas": el verbo concuerda con el número.
 *
 * Existe para no dejar "le faltan 1 cuenta" en pantalla. Es una frase que se
 * arma sola en tres lugares distintos de la sección de diferencias, y escrita a
 * mano en cada uno alguno queda mal tarde o temprano.
 */
export function faltanCuentas(n: number): string {
  return `${n === 1 ? "falta" : "faltan"} ${cuentas(n)}`;
}

/**
 * Cómo se lee un candidato dentro del desplegable:
 * "Ballestena Conrado — 2 cuentas — el nombre es idéntico".
 *
 * Los tres datos son los que hacen falta para elegir sin abrir otra pantalla:
 * quién es, cuánto le factura el portal (que es lo que se compara contra
 * Treinta) y por qué el sistema lo trajo.
 */
export function etiquetaCandidato(candidato: CandidatoTitular): string {
  return `${candidato.nombre} — ${cuentas(candidato.cuentas_en_base)} — ${motivoDeSenal(candidato.senal)}`;
}

/** "+3" / "-2" / "0": el signo es parte del dato, no decoración. */
export function conSigno(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/**
 * Qué significa esa diferencia de cuentas, en una frase.
 *
 * El número solo ("+2") no se puede leer sin saber de qué lado está el más, y el
 * que lo lee es el dueño, no un técnico. Va escrito y no sólo en un `title` de
 * hover: la pantalla se usa desde el celular y desde la tablet, donde el hover no
 * existe, y es JUSTO la columna que sostiene la decisión de vincular o no.
 */
export function explicacionDiferencia(delta: number): string {
  if (delta === 0) return "Coinciden: Treinta le factura las mismas cuentas que tiene en el portal.";
  if (delta > 0) return `Treinta le factura ${cuentas(delta)} más de las que tiene en el portal.`;
  return `En el portal tiene ${cuentas(-delta)} más de las que Treinta le factura.`;
}

/** "$20.000". Redondea: los centavos no ayudan a decidir nada acá. */
export function pesos(n: number): string {
  return `$${Math.round(n).toLocaleString("es-AR")}`;
}

/**
 * "07/08/2026" a partir de una fecha del export.
 *
 * Se formatea con las partes UTC A PROPÓSITO. Esas fechas son días de
 * calendario sin hora (`@db.Date`, medianoche UTC): pasarlas por el formateador
 * horario de Argentina las corre tres horas para atrás y muestra el día
 * anterior — una línea del 1 de agosto figuraría como 31 de julio, justo en el
 * borde del período que se está auditando.
 */
export function fechaDeExport(fecha: Date): string {
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${p2(fecha.getUTCDate())}/${p2(fecha.getUTCMonth() + 1)}/${fecha.getUTCFullYear()}`;
}
