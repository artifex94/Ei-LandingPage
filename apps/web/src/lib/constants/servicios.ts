import type { BadgeVariant } from "@/components/ui/Badge";

/**
 * Vocabulario compartido del catálogo de servicios.
 *
 * Vive acá y no en cada pantalla porque el mismo estado se muestra en el back
 * office (/admin/servicios, ficha de cuenta y de cliente) y en el portal
 * (/portal/servicios, /portal/cuentas). Si cada lado escribiera su propio
 * `estado === "SOLICITADA" ? "Pendiente" : ...`, el cliente leería una palabra
 * y el admin otra para la misma fila de la base.
 *
 * Accesibilidad (WCAG 2.2 AA — 1.4.1 Uso del color): cada estado define TRES
 * canales — color (`variant`), icono (`icono`) y texto (`etiqueta`). El icono
 * va siempre `aria-hidden`: es refuerzo visual, el significado lo lleva la
 * etiqueta.
 */

export type EstadoContratacionCodigo = "SOLICITADA" | "ACTIVA" | "CANCELADA";

export interface EstadoContratacionConfig {
  /** Texto visible. Es el canal que leen los lectores de pantalla. */
  etiqueta: string;
  variant: BadgeVariant;
  /** Símbolo decorativo (aria-hidden). */
  icono: string;
  /** Explicación en dialecto cliente, para tooltips y ayudas contextuales. */
  ayuda: string;
}

export const ESTADO_CONTRATACION: Record<EstadoContratacionCodigo, EstadoContratacionConfig> = {
  SOLICITADA: {
    etiqueta: "En revisión",
    variant: "warning",
    icono: "◷",
    ayuda: "Un asesor está revisando el pedido. Todavía no se cobra.",
  },
  ACTIVA: {
    etiqueta: "Activo",
    variant: "success",
    icono: "✓",
    ayuda: "Está vigente y se incluye en el abono mensual.",
  },
  CANCELADA: {
    etiqueta: "Dado de baja",
    variant: "neutral",
    icono: "×",
    ayuda: "Ya no está vigente. Queda en el historial.",
  },
};

/** Estado de una contratación tal como lo entiende la UI (defensivo ante valores inesperados). */
export function estadoContratacion(estado: string): EstadoContratacionConfig {
  return ESTADO_CONTRATACION[estado as EstadoContratacionCodigo] ?? ESTADO_CONTRATACION.CANCELADA;
}

export const TIPO_SERVICIO_LABEL: Record<string, string> = {
  ABONO_BASE: "Abono base",
  ADDON: "Adicional",
  APP_MODULO: "Módulo de app",
};

export const AMBITO_SERVICIO_LABEL: Record<string, string> = {
  CUENTA: "Por instalación",
  TITULAR: "Por titular",
};

/** Aclaración larga del ámbito, para la ficha comercial del portal. */
export const AMBITO_SERVICIO_AYUDA: Record<string, string> = {
  CUENTA: "Se contrata y se cobra en cada instalación por separado.",
  TITULAR: "Se contrata una vez y vale para todas tus instalaciones.",
};

export const ORIGEN_CONTRATACION_LABEL: Record<string, string> = {
  ADMIN: "Alta manual",
  PORTAL: "Pedido del cliente",
  MIGRACION: "Migración de tarifas",
};

/** Texto único para los servicios sin precio de lista (SP_ACCESOS, SP_FLOTA). */
export const TEXTO_A_COTIZAR = "A cotizar";

/** Etiqueta del botón según el servicio tenga precio de lista o no. */
export function etiquetaContratar(tienePrecio: boolean): string {
  return tienePrecio ? "Contratar" : "Pedir cotización";
}

/**
 * Ficha comercial del servicio, guardada como JSON plano en `Servicio.metadata`
 * (mismo criterio que `AuditLog.detalle`: no se consulta por contenido, sólo se
 * muestra). Todos los campos son opcionales: cada servicio del seed usa los que
 * le sirven.
 */
export interface MetadataServicio {
  /** Cantidad de dispositivos que admite el grupo de la app. */
  dispositivos?: number;
  /** Funciones de la app o del módulo. */
  funciones?: string[];
  /** Qué cubre el abono (ABONO_BASE). */
  incluye?: string[];
  /** Casos de uso típicos (eventos, porterías, hoteles). */
  casos?: string[];
  /** true = el precio se acuerda caso por caso. */
  a_cotizar?: boolean;
  /** Quién opera el módulo (SoftGuard). */
  operado_por?: string;
  /** Código del servicio prerequisito, en texto legible para la ficha. */
  requiere?: string;
  /** Alcance en palabras ("una instalación"). */
  ambito?: string;
}

const METADATA_VACIA: MetadataServicio = {};

/** Tipo esperado de cada campo conocido de la ficha, para validar y normalizar. */
const TIPO_DE_CAMPO = {
  dispositivos: "numero",
  funciones: "lista",
  incluye: "lista",
  casos: "lista",
  a_cotizar: "booleano",
  operado_por: "texto",
  requiere: "texto",
  ambito: "texto",
} as const satisfies Record<keyof MetadataServicio, string>;

const AYUDA_DE_TIPO = {
  numero: "un número (8)",
  lista: 'una lista de textos (["Geocercas","Cámaras"])',
  booleano: "true o false",
  texto: 'un texto ("SoftGuard")',
} as const;

function cumpleTipo(valor: unknown, tipo: (typeof TIPO_DE_CAMPO)[keyof typeof TIPO_DE_CAMPO]): boolean {
  switch (tipo) {
    case "numero":
      return typeof valor === "number" && Number.isFinite(valor);
    case "lista":
      return Array.isArray(valor) && valor.every((x) => typeof x === "string");
    case "booleano":
      return typeof valor === "boolean";
    case "texto":
      return typeof valor === "string";
  }
}

/**
 * Parsea `Servicio.metadata`. Nunca tira Y NUNCA devuelve un campo con un tipo
 * que la ficha no sepa renderizar: la metadata es texto libre editable desde
 * /admin/servicios, así que un `{"funciones":3}` guardado por error llegaba a
 * `[...(ficha.funciones ?? [])]` y volteaba /portal/servicios con un
 * `3 is not iterable` — un Server Component, o sea 500 para TODOS los clientes
 * que tengan o puedan contratar ese servicio, no sólo para quien lo editó.
 * Cada campo con el tipo equivocado se descarta y el resto de la ficha se
 * muestra igual.
 */
export function parseMetadataServicio(raw: string | null | undefined): MetadataServicio {
  if (!raw) return METADATA_VACIA;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return METADATA_VACIA;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return METADATA_VACIA;

  const crudo = parsed as Record<string, unknown>;
  const ficha: Record<string, unknown> = {};
  for (const [campo, tipo] of Object.entries(TIPO_DE_CAMPO)) {
    const valor = crudo[campo];
    if (valor !== undefined && cumpleTipo(valor, tipo)) ficha[campo] = valor;
  }
  return ficha as MetadataServicio;
}

/**
 * Primer campo de la ficha con un tipo que la pantalla no sabe mostrar, en
 * castellano. null = se puede guardar.
 *
 * Es el otro lado de `parseMetadataServicio`: la pantalla descarta lo que no
 * entiende, pero el admin que escribió `{"dispositivos":{"max":8}}` tiene que
 * enterarse en el momento en vez de creer que cargó algo que nadie ve.
 */
export function errorDeMetadataServicio(parsed: Record<string, unknown>): string | null {
  for (const [campo, tipo] of Object.entries(TIPO_DE_CAMPO)) {
    const valor = parsed[campo];
    if (valor === undefined || cumpleTipo(valor, tipo)) continue;
    return `El campo "${campo}" de la ficha comercial tiene que ser ${AYUDA_DE_TIPO[tipo]}.`;
  }
  return null;
}

/** Importe en pesos con separador de miles argentino. */
export function pesos(monto: number): string {
  return `$${monto.toLocaleString("es-AR")}`;
}

/**
 * Fecha corta de una vigencia. `vigente_desde` / `vigente_hasta` son columnas
 * DATE: Prisma las devuelve como `Date` a medianoche UTC. Se formatea con
 * `timeZone: "UTC"` a propósito — sin eso, un navegador argentino (UTC-3)
 * mostraría el día ANTERIOR al que dice la base y una contratación que arranca
 * el 1/9 se leería "31/08".
 */
export function fechaCorta(fecha: Date | string): string {
  const d = typeof fecha === "string" ? new Date(fecha) : fecha;
  return d.toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Normaliza una fecha a medianoche UTC del mismo día calendario local, para
 * escribir columnas DATE (`vigente_desde`, `vigente_hasta`, `ServicioPrecio.
 * vigente_desde`). Mismo criterio que `sincronizarPrecioAbonoBase` en
 * src/lib/actions/configuracion.ts: sin esto, dos escrituras del mismo día
 * pueden caer en fechas distintas según la hora y chocar contra el unique.
 */
export function aFechaUTC(fecha: Date): Date {
  return new Date(Date.UTC(fecha.getFullYear(), fecha.getMonth(), fecha.getDate()));
}

/**
 * Parsea un `YYYY-MM-DD` de un `<input type="date">` a medianoche UTC.
 * `new Date("2026-09-01")` ya interpreta ISO-8601 corto como UTC, pero se hace
 * explícito para no depender de ese detalle. Devuelve null si no parsea.
 */
export function parsearFechaISO(valor: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor.trim());
  if (!m) return null;
  const fecha = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/** `YYYY-MM-DD` de una fecha UTC, para precargar `<input type="date">`. */
export function aValorInputFecha(fecha: Date): string {
  return fecha.toISOString().slice(0, 10);
}

/**
 * Primer día del mes que viene, a medianoche UTC.
 *
 * Es el default de todo lo que mueve plata (escalones de precio, alta y baja de
 * contrataciones): un cambio que arranca HOY le mueve el importe a los
 * borradores de factura del período en curso, mientras que arrancando el 1°
 * entra limpio en el cierre siguiente. Es el mismo criterio que usa el seed del
 * catálogo con su escalón del 1/9.
 */
export function proximoInicioDeMes(hoy: Date = new Date()): Date {
  return new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth() + 1, 1));
}
