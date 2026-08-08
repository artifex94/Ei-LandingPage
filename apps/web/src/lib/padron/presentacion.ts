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
import type { CandidatoTitular, ConfianzaMatch, EstadoDecision, SenalMatch } from "./tipos";

/** Clave de ícono. La vista la mapea a un componente concreto. */
export type IconoEstado = "resuelto" | "seguro" | "casi" | "revisar" | "flojo" | "sin-candidato" | "alta" | "fuera";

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
