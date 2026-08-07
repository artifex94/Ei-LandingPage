/**
 * Parseo del export de deudas de Treinta (la plataforma donde se factura).
 *
 * Todo acá es PURO: recibe la matriz de celdas ya leída por `xlsx` y devuelve
 * filas tipadas. El que abre el archivo es `scripts/auditar-padron.ts`, así el
 * test corre sin depender de un .xlsx en disco.
 *
 * SIN `import "server-only"`: lo importa el script bajo tsx.
 *
 * FORMA REAL DEL ARCHIVO (verificada sobre el export del 07-ago-2026)
 * La hoja "Consolidado de deudas" trae 10 filas de metadatos (razón social,
 * teléfono, totales), después el encabezado, y recién después los datos. Los
 * datos arrancan en la COLUMNA B: la A está vacía. La planilla declara 1156
 * filas pero sólo ~157 tienen contenido.
 *
 * Por eso el encabezado se detecta POR CONTENIDO (la fila que tiene una celda
 * que normaliza a "contacto") y los índices de columna salen de ahí. Fijarlo
 * por número de fila lo rompe en silencio en cuanto Treinta agregue una línea
 * de metadatos más — que es exactamente el tipo de bug que no se nota hasta
 * que alguien da de baja al cliente equivocado.
 *
 * Los encabezados vienen con dos puntos al final ("Contacto:", "Cant.:"), por
 * eso la normalización descarta todo lo que no sea letra o dígito.
 */

import type { ContactoExterno } from "./tipos";

/** Período que se audita. `mes` es 1-12 (no el 0-11 de `Date`). */
export interface PeriodoAuditoria {
  mes: number;
  anio: number;
}

/** Una línea de venta del consolidado, ya tipada. */
export interface FilaTreinta {
  /** Número de fila en la planilla (1-based, como lo muestra Excel). */
  fila: number;
  fecha: Date;
  vendedor: string;
  descripcion: string;
  contacto: string;
  producto: string;
  cantidad: number;
  precio_unitario: number;
  total: number;
}

interface ColumnasConsolidado {
  fecha: number;
  vendedor: number;
  descripcion: number;
  contacto: number;
  producto: number;
  cantidad: number;
  precio_unitario: number;
  total: number;
}

const NOMBRES_MES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

/** Prefijo de 3 letras del mes → índice 0-11. Cubre "sept", "septiembre" y "sep". */
const MESES_POR_PREFIJO = new Map(NOMBRES_MES.map((nombre, i) => [nombre.slice(0, 3), i]));

// ── Normalización de texto ───────────────────────────────────────────────────

/** Encabezados: sólo letras y dígitos. "Precio unitario:" → "preciounitario". */
function normalizarEncabezado(celda: unknown): string {
  return String(celda ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Valores de texto: minúsculas sin acentos, espacios colapsados. */
function normalizarValor(celda: unknown): string {
  return String(celda ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Colapsa espacios internos y recorta las puntas SIN tocar mayúsculas ni
 * acentos: es la clave de agrupación de contactos. Hace falta porque en el
 * export real conviven "Cudini Marcelo" y "Cudini Marcelo " (con espacio
 * final), que son la misma persona y agrupados a lo bruto dan dos contactos.
 */
export function limpiarContacto(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim();
}

// ── Parseo de celdas ─────────────────────────────────────────────────────────

/** Serial de Excel (días desde 1899-12-30) → Date UTC a medianoche. */
function fechaDesdeSerial(serial: number): Date | null {
  if (!Number.isFinite(serial) || serial <= 0) return null;
  return new Date(Math.round((serial - 25569) * 86400 * 1000));
}

/**
 * Fecha en texto español: "01 feb 2025", "11 sept 2025", "03 ago 2026".
 * Devuelve la fecha a medianoche UTC (sólo la parte de fecha), igual criterio
 * que `parsearFecha` en `conciliacion-bancaria.ts`.
 */
export function parsearFechaTreinta(celda: unknown): Date | null {
  if (celda instanceof Date) {
    return new Date(Date.UTC(celda.getFullYear(), celda.getMonth(), celda.getDate()));
  }
  if (typeof celda === "number") return fechaDesdeSerial(celda);

  const texto = normalizarValor(celda);
  if (!texto) return null;

  const m = /^(\d{1,2})[\s/-]+([a-z]+)\.?[\s/-]+(\d{4})$/.exec(texto);
  if (!m) return null;

  const dia = Number(m[1]);
  const mes = MESES_POR_PREFIJO.get(m[2].slice(0, 3));
  const anio = Number(m[3]);
  if (mes === undefined || dia < 1 || dia > 31) return null;

  const fecha = new Date(Date.UTC(anio, mes, dia));
  return fecha.getUTCDate() === dia ? fecha : null;
}

/**
 * Número de una celda. `xlsx` con `raw: true` ya devuelve números, pero si el
 * export viniera con formato la celda llega como texto en formato AR
 * ("$ 20.000,00"): el punto es separador de miles y la coma decimal.
 */
export function parsearNumeroTreinta(celda: unknown): number | null {
  if (typeof celda === "number") return Number.isFinite(celda) ? celda : null;
  if (typeof celda !== "string") return null;

  const limpio = celda.replace(/[$\s]/g, "");
  if (!limpio) return null;

  const sinMiles = limpio.includes(",") ? limpio.replace(/\./g, "").replace(",", ".") : limpio;
  const n = Number(sinMiles);
  return Number.isFinite(n) ? n : null;
}

// ── Detección del encabezado ─────────────────────────────────────────────────

function detectarColumnas(fila: unknown[]): ColumnasConsolidado | null {
  // `Array.from` y no `.map`: `sheet_to_json` devuelve arrays RALOS (la columna
  // A viene vacía y queda como hueco). `.map` preserva los huecos y después
  // `findIndex` los visita como `undefined`, que revienta el predicado.
  const norm = Array.from(fila, normalizarEncabezado);
  const buscar = (predicado: (h: string) => boolean) => norm.findIndex((h) => h !== "" && predicado(h));

  const columnas: ColumnasConsolidado = {
    fecha: buscar((h) => h.startsWith("fecha")),
    vendedor: buscar((h) => h.startsWith("vendedor")),
    descripcion: buscar((h) => h.startsWith("descripcion")),
    contacto: buscar((h) => h.startsWith("contacto")),
    producto: buscar((h) => h.startsWith("producto")),
    cantidad: buscar((h) => h.startsWith("cant")),
    precio_unitario: buscar((h) => h.startsWith("preciounitario") || h === "precio"),
    total: buscar((h) => h.startsWith("total")),
  };

  // Obligatorias: sin ellas no hay auditoría posible. `vendedor`, `descripcion`
  // y `precio_unitario` son informativas y pueden faltar (quedan en -1).
  const obligatorias = [columnas.fecha, columnas.contacto, columnas.producto, columnas.cantidad, columnas.total];
  return obligatorias.some((i) => i === -1) ? null : columnas;
}

/**
 * Índice (0-based) de la fila de encabezado más sus columnas, o null si la
 * matriz no es un consolidado de Treinta.
 */
export function detectarEncabezado(filasCrudas: unknown[][]): { indice: number; columnas: ColumnasConsolidado } | null {
  for (let i = 0; i < filasCrudas.length; i++) {
    const fila = filasCrudas[i];
    if (!Array.isArray(fila)) continue;
    if (!fila.some((celda) => normalizarEncabezado(celda) === "contacto")) continue;

    const columnas = detectarColumnas(fila);
    if (columnas) return { indice: i, columnas };
  }
  return null;
}

// ── Parseo principal ─────────────────────────────────────────────────────────

/**
 * Matriz cruda (`XLSX.utils.sheet_to_json(ws, { header: 1 })`) → filas tipadas.
 *
 * Ignora en silencio las filas vacías o incompletas (metadatos, totales al
 * pie, filas sin contacto): son ruido conocido del export. En cambio TIRA si
 * no encuentra el encabezado, porque ahí no hay degradación posible — un
 * informe vacío se lee como "no hay nada que auditar" y es mentira.
 */
export function parsearConsolidado(filasCrudas: unknown[][]): FilaTreinta[] {
  const encabezado = detectarEncabezado(filasCrudas);
  if (!encabezado) {
    throw new Error(
      "No se encontró el encabezado del consolidado (una fila con Contacto, Producto, Cant. y Total). " +
        "¿Es la hoja correcta del export de Treinta?",
    );
  }

  const { indice, columnas } = encabezado;
  const texto = (fila: unknown[], col: number) => (col === -1 ? "" : limpiarContacto(fila[col]));
  const filas: FilaTreinta[] = [];

  for (let i = indice + 1; i < filasCrudas.length; i++) {
    const cruda = filasCrudas[i];
    if (!Array.isArray(cruda) || cruda.length === 0) continue;

    const contacto = texto(cruda, columnas.contacto);
    const producto = texto(cruda, columnas.producto);
    const fecha = parsearFechaTreinta(cruda[columnas.fecha]);
    const cantidad = parsearNumeroTreinta(cruda[columnas.cantidad]);
    const total = parsearNumeroTreinta(cruda[columnas.total]);

    if (!contacto || !producto || !fecha || cantidad === null || total === null) continue;

    filas.push({
      fila: i + 1, // Excel numera desde 1
      fecha,
      vendedor: texto(cruda, columnas.vendedor),
      descripcion: texto(cruda, columnas.descripcion),
      contacto,
      producto,
      cantidad,
      precio_unitario: parsearNumeroTreinta(cruda[columnas.precio_unitario]) ?? 0,
      total,
    });
  }

  return filas;
}

// ── Clasificación y agrupación ───────────────────────────────────────────────

/**
 * ¿Esta línea es el abono mensual de monitoreo?
 *
 * CRITERIO: el producto es el nombre del mes del período — "Agosto" para
 * 2026-08. Todo lo demás ("Carga de chip", "Agroinsumos Victoria") es una
 * venta suelta y NO cuenta como cuenta monitoreada.
 *
 * No es un detalle cosmético: sin este filtro, cuatro ventas de agosto-2026
 * suman +1 cuenta a tres clientes reales y meten un contacto ("Ezequiel") que
 * no tiene abono, y el informe termina reclamando altas que no existen.
 *
 * LIMITACIÓN CONOCIDA: los períodos viejos usaban "Servicio y mantenimiento de
 * alarma - Junio" como nombre de producto. Este criterio no los reconoce. Se
 * mantiene estricto a propósito: la auditoría corre sobre el mes en curso y
 * relajarlo abre la puerta a contar ventas sueltas como abono.
 */
export function clasificarProducto(producto: string, periodo: PeriodoAuditoria): boolean {
  const nombreMes = NOMBRES_MES[periodo.mes - 1];
  if (!nombreMes) return false;
  return normalizarValor(producto) === nombreMes;
}

/** ¿La fila cae en el mes/año auditado? */
export function esDelPeriodo(fila: FilaTreinta, periodo: PeriodoAuditoria): boolean {
  return fila.fecha.getUTCFullYear() === periodo.anio && fila.fecha.getUTCMonth() === periodo.mes - 1;
}

/** Filas de abono del período (las que representan cuentas facturadas). */
export function filasDeAbono(filas: FilaTreinta[], periodo: PeriodoAuditoria): FilaTreinta[] {
  return filas.filter((f) => esDelPeriodo(f, periodo) && clasificarProducto(f.producto, periodo));
}

/** Filas del período que NO son abono: ventas sueltas, para que las confirme un humano. */
export function filasNoAbono(filas: FilaTreinta[], periodo: PeriodoAuditoria): FilaTreinta[] {
  return filas.filter((f) => esDelPeriodo(f, periodo) && !clasificarProducto(f.producto, periodo));
}

/**
 * Agrupa las filas de abono del período por contacto, sumando `Cant.` e
 * importe. La `Cant.` desglosada es la razón por la que se usa esta hoja y no
 * la de "Deudas": ahí habría que inferir la cantidad de cuentas dividiendo el
 * importe por el unitario, y cualquier acuerdo particular rompe la cuenta.
 *
 * Salida ordenada alfabéticamente para que el informe sea reproducible.
 */
export function agruparPorContacto(filas: FilaTreinta[], periodo: PeriodoAuditoria): ContactoExterno[] {
  const porContacto = new Map<string, ContactoExterno>();

  for (const fila of filasDeAbono(filas, periodo)) {
    const clave = fila.contacto;
    const acumulado = porContacto.get(clave);
    if (acumulado) {
      acumulado.cuentas += fila.cantidad;
      acumulado.importe += fila.total;
      acumulado.filas.push(fila.fila);
    } else {
      porContacto.set(clave, { contacto: clave, cuentas: fila.cantidad, importe: fila.total, filas: [fila.fila] });
    }
  }

  return [...porContacto.values()].sort((a, b) => a.contacto.localeCompare(b.contacto, "es"));
}
