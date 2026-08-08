/**
 * auditar-padron.ts
 * -----------------
 * Cruza el export de deudas de Treinta (la plataforma donde se factura) contra
 * el padrón de clientes del portal, y emite un informe.
 *
 * Uso:
 *   npx tsx --env-file=.env.local scripts/auditar-padron.ts
 *   npx tsx --env-file=.env.local scripts/auditar-padron.ts --xlsx=/ruta/al/export.xlsx
 *   npx tsx --env-file=.env.local scripts/auditar-padron.ts --periodo=2026-08
 *   npx tsx --env-file=.env.local scripts/auditar-padron.ts --aplicar [--por="Rami"]
 *
 * POR DEFECTO ES SÓLO LECTURA: sin `--aplicar` no se escribe una sola fila.
 *
 * QUÉ HACE `--aplicar` — Y QUÉ NO
 * Guarda el SNAPSHOT de la corrida (`importaciones_externas` + `filas_externas`)
 * y las propuestas del matcher como vínculos en estado PENDIENTE
 * (`vinculos_externos`). Nada más: no toca `perfiles`, ni `cuentas`, ni `pagos`,
 * no da de alta ni de baja a nadie, y JAMÁS pisa una decisión ya tomada — un
 * vínculo que un humano dejó en VINCULADO, DESCARTADO, SIN_CLIENTE o IGNORADO
 * se respeta tal cual y sólo se informa cuántos se respetaron.
 *
 * Es idempotente por (SHA-256 del archivo, período): correr dos veces el mismo
 * export sobre el mismo período actualiza la misma importación en vez de
 * duplicar 157 filas. Auditar OTRO período del mismo archivo crea su propia
 * importación, porque los agregados que guarda —contactos, cuentas, importe— son
 * del período, no del archivo.
 *
 * Las decisiones guardadas se cargan SIEMPRE (con o sin `--aplicar`) y se
 * aplican antes de imprimir: el informe muestra lo que un humano ya resolvió en
 * vez de volver a preguntarlo.
 *
 * QUÉ ES EL ARCHIVO — Y QUÉ NO ES
 * Es un export de DEUDAS, no de facturación. La primera hoja se titula "Deudas"
 * y encabeza con "Por cobrar"; la segunda es el "Consolidado de deudas". El que
 * PAGÓ desaparece del archivo, y se nota en la antigüedad de los abonos que
 * quedan: 104 de agosto, 19 de julio, 7 de junio, 4 de mayo, 2 de abril. Si
 * fuera "lo facturado", julio tendría tantas filas como agosto.
 *
 * CONSECUENCIA, Y ES LA MÁS CARA DE ESTE INFORME: la columna de Treinta es un
 * PISO de lo que Treinta factura, no lo que factura. Que un titular no aparezca
 * NO prueba que Treinta no le factura — puede haber pagado. El informe lo repite
 * en cada sección donde alguien podría leerlo al revés, porque de ese error se
 * sigue dar de baja a un cliente que está al día.
 *
 * POR QUÉ LA HOJA "Consolidado de deudas" Y NO "Deudas"
 * El consolidado trae la columna `Cant.` desglosada. En la otra hoja habría que
 * inferir la cantidad de cuentas dividiendo el importe por el unitario, y
 * cualquier acuerdo particular rompe esa cuenta en silencio.
 *
 * QUÉ CUENTA COMO ABONO
 * Sólo las líneas cuyo producto se llama igual que el mes del período
 * ("Agosto"). Las ventas sueltas ("Carga de chip", "Agroinsumos Victoria") se
 * listan aparte para que Rami las confirme, pero NO suman cuentas.
 */

import { createHash } from "node:crypto";
import { basename } from "node:path";
import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { prisma } from "@/lib/prisma/client";
import { tarifaEstandarVigente, cargarCatalogo, contratacionesVigentes } from "@/lib/servicios/catalogo";
// Aliaseado: `cargarPadron` tiene un acumulador local llamado `importeMensual`
// que si no lo tapa.
import { conceptosDeCuenta, importeMensual as importeDeConceptos } from "@/lib/tarifario";
import {
  agruparPorContacto,
  clasificarProducto,
  filasDeAbono,
  filasNoAbono,
  parsearConsolidado,
  productosDelPeriodo,
  type FilaDescartada,
  type FilaTreinta,
  type PeriodoAuditoria,
} from "@/lib/padron/parseo-treinta";
import { proponerVinculos } from "@/lib/padron/matcheo";
import {
  aplicarDecisiones,
  decididosSinTitular,
  normalizarContacto,
  reservasDeDecisiones,
  resumirDecisiones,
  type ContactoDecidido,
  type DecisionPrevia,
  type ResumenDecisiones,
} from "@/lib/padron/decisiones";
import {
  diferenciasPorTitular,
  distribuirPrecios,
  esTitularDelPadron,
  reconciliarBrecha,
  titularesSinVinculo,
  PREFIJO_PADRON,
  type BrechaConciliada,
  type CuentaConPrecio,
  type DiferenciaTitular,
  type DistribucionPrecios,
  type TitularSinVinculo,
} from "@/lib/padron/informe";
import type { PropuestaVinculo, TitularBase } from "@/lib/padron/tipos";

const XLSX_POR_DEFECTO =
  "/mnt/c/Users/rami_/Downloads/61656331-3066-5433-b565-636139623139-070826155736.xlsx";

/** Plataforma externa de esta auditoría. Hoy hay una sola. */
const PLATAFORMA = "TREINTA" as const;

/** Autor del AuditLog cuando corre `--aplicar` desde la consola. */
const AUTOR_ID = "system";
const AUTOR_NOMBRE = "Script auditar-padron";

// ── Argumentos ───────────────────────────────────────────────────────────────

function argTexto(nombre: string): string | null {
  const arg = process.argv.find((a) => a.startsWith(`--${nombre}=`));
  return arg ? arg.slice(nombre.length + 3) : null;
}

function argBandera(nombre: string): boolean {
  return process.argv.includes(`--${nombre}`);
}

function argPeriodo(): PeriodoAuditoria | null {
  const raw = argTexto("periodo");
  if (!raw) return null;
  const m = /^(\d{4})-(\d{1,2})$/.exec(raw.trim());
  if (!m) return null;
  const mes = Number(m[2]);
  return mes >= 1 && mes <= 12 ? { mes, anio: Number(m[1]) } : null;
}

// ── Formato ──────────────────────────────────────────────────────────────────

const pesos = (n: number) => `$${Math.round(n).toLocaleString("es-AR")}`;
const linea = (char = "─", largo = 100) => char.repeat(largo);

function recortar(texto: string, largo: number): string {
  return texto.length <= largo ? texto.padEnd(largo) : `${texto.slice(0, largo - 1)}…`;
}

function titulo(numero: number, texto: string) {
  console.log(`\n${linea("═")}`);
  console.log(`  ${numero}. ${texto.toUpperCase()}`);
  console.log(linea("═"));
}

function conSigno(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

const pesosConSigno = (n: number) => `${n >= 0 ? "+" : "-"}${pesos(Math.abs(n))}`;

/** Parte una lista en grupos de `tamano`, para poder envolver columnas largas. */
function enGrupos<T>(items: T[], tamano: number): T[][] {
  const grupos: T[][] = [];
  for (let i = 0; i < items.length; i += tamano) grupos.push(items.slice(i, i + tamano));
  return grupos.length > 0 ? grupos : [[]];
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

const etiquetaPeriodo = (p: PeriodoAuditoria) => `${NOMBRES_MES[p.mes - 1]} ${p.anio}`;
const clavePeriodo = (fecha: Date) => `${fecha.getUTCFullYear()}-${String(fecha.getUTCMonth() + 1).padStart(2, "0")}`;

// ── Lectura del archivo ──────────────────────────────────────────────────────

interface Consolidado {
  hoja: string;
  filas: FilaTreinta[];
  descartadas: FilaDescartada[];
  /**
   * SHA-256 del contenido del archivo. Junto con el período auditado forma la
   * identidad de la importación: dos corridas del mismo export sobre el mismo
   * período actualizan la misma fila, así `--aplicar` es idempotente sin
   * depender del nombre del archivo (que Treinta genera con un timestamp
   * distinto en cada descarga).
   */
  hash: string;
}

/**
 * Elige la hoja del consolidado por CONTENIDO, no por nombre ni por posición:
 * la primera cuyo encabezado tenga Contacto, Producto, Cant. y Total. La hoja
 * "Deudas" no tiene Producto ni Cant., así que queda descartada sola.
 */
function leerConsolidado(ruta: string): Consolidado {
  const bytes = readFileSync(ruta);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const libro = XLSX.read(bytes, { type: "buffer" });
  const errores: string[] = [];

  for (const hoja of libro.SheetNames) {
    const matriz = XLSX.utils.sheet_to_json<unknown[]>(libro.Sheets[hoja], {
      header: 1,
      raw: true,
      blankrows: true,
    });
    try {
      const { filas, descartadas } = parsearConsolidado(matriz);
      return { hoja, filas, descartadas, hash };
    } catch (err) {
      errores.push(`  · ${hoja}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`Ninguna hoja del archivo es un consolidado de Treinta.\n${errores.join("\n")}`);
}

// ── Padrón del portal ────────────────────────────────────────────────────────

/** Lo que el portal EMITIÓ de verdad para el período, leído de `pagos`. */
interface CuotasEmitidas {
  cuotas: number;
  importe: number;
}

interface PadronPortal {
  /** Clientes reales: los que tienen alguna cuenta con ref de SoftGuard. */
  titulares: TitularBase[];
  /** Perfiles de prueba y semillas: no son clientes, no entran en la brecha. */
  fueraDelPadron: TitularBase[];
  /**
   * Todos, en el orden de la base. El matcheo los recibe completos a propósito:
   * si un contacto de Treinta se pareciera a un perfil de prueba, es mejor
   * verlo en el informe que dejarlo suelto pretendiendo que no existe.
   */
  todos: TitularBase[];
  totalCuentas: number;
  importeMensual: number;
  /** Padrón + fuera del padrón: es lo comparable contra las cuotas emitidas. */
  importeMensualTodos: number;
  /** Cuentas vivas que NO están ACTIVA — el cierre mensual no las cobra. */
  noActivas: number;
  cuentasFueraDelPadron: number;
  importeFueraDelPadron: number;
  porEstado: Map<string, number>;
  /** Importe mensual por titular, para el listado de los que no están en Treinta. */
  importePorTitular: Map<string, number>;
  precios: DistribucionPrecios;
}

async function cargarPadron(tarifaEstandar: number, al: Date): Promise<PadronPortal> {
  const perfiles = await prisma.perfil.findMany({
    where: { rol: "CLIENTE", cuentas: { some: { estado: { not: "BAJA_DEFINITIVA" } } } },
    select: {
      id: true,
      nombre: true,
      telefono: true,
      cuentas: {
        where: { estado: { not: "BAJA_DEFINITIVA" } },
        select: { id: true, softguard_ref: true, estado: true, costo_mensual: true },
        orderBy: { softguard_ref: "asc" },
      },
    },
    orderBy: { nombre: "asc" },
  });

  // El importe del portal se calcula con LA MISMA función que usa el cierre
  // mensual, no con `costo_mensual`. Ese campo quedó como override legacy y hoy
  // dice $15.000 en 184 cuentas a las que la contratación de ABONO_BASE les
  // cobra $20.000: leerlo directo subestimaba el padrón en ~$920.000 e invertía
  // el signo de la brecha contra Treinta.
  const idsCuenta = perfiles.flatMap((p) => p.cuentas.map((c) => c.id));
  const [catalogo, contratacionesPorCuenta] = await Promise.all([
    cargarCatalogo(),
    contratacionesVigentes(idsCuenta, al),
  ]);

  const importeDeCuenta = (cuenta: { id: string; costo_mensual: unknown }) =>
    importeDeConceptos(
      conceptosDeCuenta({
        costoMensual: cuenta.costo_mensual === null ? null : Number(cuenta.costo_mensual),
        contrataciones: contratacionesPorCuenta.get(cuenta.id) ?? [],
        catalogo,
        tarifaEstandar,
        al,
      }),
    );

  const titulares: TitularBase[] = [];
  const fueraDelPadron: TitularBase[] = [];
  const todos: TitularBase[] = [];
  const porEstado = new Map<string, number>();
  const importePorTitular = new Map<string, number>();
  const cuentasConPrecio: CuentaConPrecio[] = [];
  let totalCuentas = 0;
  let importeMensual = 0;
  let cuentasFueraDelPadron = 0;
  let importeFueraDelPadron = 0;

  for (const perfil of perfiles) {
    let importe = 0;

    for (const cuenta of perfil.cuentas) {
      importe += importeDeCuenta(cuenta);
    }

    const titular: TitularBase = {
      perfil_id: perfil.id,
      nombre: perfil.nombre,
      telefono: perfil.telefono,
      refs: perfil.cuentas.map((c) => c.softguard_ref),
      cuentas: perfil.cuentas.length,
    };

    importePorTitular.set(perfil.id, importe);
    todos.push(titular);

    // Los estados y la tabla de precios describen el PADRÓN REAL. Mezclar ahí
    // las cuentas de prueba es lo que hacía que el informe pidiera confirmar
    // "acuerdos particulares" que sólo existen en datos de test.
    if (esTitularDelPadron(titular)) {
      titulares.push(titular);
      totalCuentas += titular.cuentas;
      importeMensual += importe;
      for (const cuenta of perfil.cuentas) {
        porEstado.set(cuenta.estado, (porEstado.get(cuenta.estado) ?? 0) + 1);
        cuentasConPrecio.push({
          ref: cuenta.softguard_ref,
          titular: perfil.nombre,
          costo: cuenta.costo_mensual === null ? null : Number(cuenta.costo_mensual),
        });
      }
    } else {
      fueraDelPadron.push(titular);
      cuentasFueraDelPadron += titular.cuentas;
      importeFueraDelPadron += importe;
    }
  }

  return {
    titulares,
    fueraDelPadron,
    todos,
    totalCuentas,
    importeMensual,
    importeMensualTodos: importeMensual + importeFueraDelPadron,
    noActivas: perfiles.reduce(
      (acc, p) => acc + p.cuentas.filter((c) => c.estado !== "ACTIVA").length,
      0,
    ),
    cuentasFueraDelPadron,
    importeFueraDelPadron,
    porEstado,
    importePorTitular,
    precios: distribuirPrecios(cuentasConPrecio),
  };
}

/**
 * Cuotas que el portal emitió para el período. Es el contraste independiente
 * del cálculo: si `conceptosDeCuenta` y lo emitido no coinciden, el informe lo
 * dice en vez de elegir un número y presentarlo como verdad.
 */
async function cargarCuotasEmitidas(periodo: PeriodoAuditoria): Promise<CuotasEmitidas | null> {
  const filas = await prisma.pago.findMany({
    where: { mes: periodo.mes, anio: periodo.anio },
    select: { importe: true },
  });
  if (filas.length === 0) return null;
  return {
    cuotas: filas.length,
    importe: filas.reduce((acc, p) => acc + Number(p.importe), 0),
  };
}

// ── Decisiones guardadas ─────────────────────────────────────────────────────

/**
 * Un vínculo VINCULADO cuyo titular ya no está en el padrón vivo: el perfil se
 * quedó sin ninguna cuenta fuera de BAJA_DEFINITIVA, o dejó de ser CLIENTE, o
 * (raro, porque el CHECK de la base lo frena) se borró y la FK lo dejó en null.
 * La decisión NO se aplica —no hay a quién apuntar— y el informe la muestra,
 * porque un vínculo huérfano es trabajo humano que se está por perder.
 */
interface VinculoHuerfano {
  contacto: string;
  perfil_id: string | null;
  perfil_nombre: string | null;
}

interface DecisionesGuardadas {
  decisiones: DecisionPrevia[];
  huerfanos: VinculoHuerfano[];
  /** Vínculos en PENDIENTE: propuestas guardadas, todavía sin revisar. */
  pendientes: number;
}

/**
 * Trae de la base lo que un humano ya decidió sobre los contactos de Treinta.
 *
 * Se leen TODOS los vínculos de la plataforma (son ~100 filas) y no sólo los del
 * export de hoy: hace falta el padrón completo de decisiones para poder avisar
 * que un contacto volvió con otra grafía.
 */
async function cargarDecisiones(padron: PadronPortal): Promise<DecisionesGuardadas> {
  const filas = await prisma.vinculoExterno.findMany({
    where: { plataforma: PLATAFORMA },
    select: {
      contacto_externo: true,
      estado: true,
      notas: true,
      perfil_id: true,
      perfil: { select: { nombre: true } },
    },
    orderBy: { contacto_externo: "asc" },
  });

  const porPerfil = new Map(padron.todos.map((t) => [t.perfil_id, t]));
  const decisiones: DecisionPrevia[] = [];
  const huerfanos: VinculoHuerfano[] = [];
  let pendientes = 0;

  for (const fila of filas) {
    if (fila.estado === "PENDIENTE") pendientes++;

    const titular = fila.perfil_id ? (porPerfil.get(fila.perfil_id) ?? null) : null;

    // VINCULADO sin titular vivo: la decisión no se puede aplicar. Dejarla
    // pasar con `titular: null` la haría comportarse como un DESCARTADO —
    // vaciaría los candidatos y el contacto desaparecería de la revisión
    // humana justo cuando MÁS falta hace mirarlo.
    if (fila.estado === "VINCULADO" && !titular) {
      huerfanos.push({
        contacto: fila.contacto_externo,
        perfil_id: fila.perfil_id,
        perfil_nombre: fila.perfil?.nombre ?? null,
      });
      continue;
    }

    // El estado viene tipado con el enum de Prisma: si algún día se agrega un
    // valor nuevo en la base y no en `EstadoDecision`, esta línea no compila.
    decisiones.push({
      contacto_externo: normalizarContacto(fila.contacto_externo),
      estado: fila.estado,
      titular,
      notas: fila.notas,
    });
  }

  return { decisiones, huerfanos, pendientes };
}

// ── Secciones del informe ────────────────────────────────────────────────────

function seccionArchivo(
  ruta: string,
  hoja: string,
  filas: FilaTreinta[],
  descartadas: FilaDescartada[],
  periodo: PeriodoAuditoria,
  abono: FilaTreinta[],
  sueltas: FilaTreinta[],
  contactos: { cuentas: number; importe: number }[],
) {
  titulo(1, `Resumen del archivo — ${etiquetaPeriodo(periodo)}`);
  console.log(`  Archivo                : ${ruta}`);
  console.log(`  Hoja                   : ${hoja}`);
  console.log(`  Filas con datos        : ${filas.length}  (todos los períodos)`);
  console.log(`  Filas ignoradas        : ${descartadas.length}  (con datos pero ilegibles)`);
  console.log(`  Filas del período      : ${abono.length + sueltas.length}`);
  console.log(`  Filas de abono         : ${abono.length}`);
  console.log(`  Contactos con abono    : ${contactos.length}`);
  console.log(`  Cuentas con deuda      : ${contactos.reduce((a, c) => a + c.cuentas, 0)}`);
  console.log(`  Importe adeudado       : ${pesos(contactos.reduce((a, c) => a + c.importe, 0))}`);

  if (descartadas.length > 0) {
    console.log("\n  ⚠ Filas con datos que NO se pudieron leer — cada una es una cuenta que falta:");
    for (const d of descartadas) {
      console.log(`    fila ${String(d.fila).padStart(5)}  ${recortar(d.contacto || "(sin contacto)", 34)} ${d.motivo}`);
    }
  }

  // La antigüedad es la prueba de que el archivo es de DEUDA: el que pagó no
  // está. Si fuera un export de facturación, todos los meses tendrían el mismo
  // tamaño que el último.
  const porPeriodo = new Map<string, number>();
  for (const fila of filas) porPeriodo.set(clavePeriodo(fila.fecha), (porPeriodo.get(clavePeriodo(fila.fecha)) ?? 0) + 1);
  const ultimos = [...porPeriodo.entries()].sort().slice(-6);

  console.log("\n  Antigüedad de la deuda que quedó en el archivo (filas por período):");
  for (const [clave, cuantas] of ultimos) console.log(`    ${clave}  ${String(cuantas).padStart(4)}`);
  console.log("    El que ya pagó NO aparece: los períodos viejos son lo que quedó sin cobrar.");

  console.log(`\n  Filas del período que NO son abono (${sueltas.length}) — ventas sueltas a confirmar:`);
  if (sueltas.length === 0) {
    console.log("    (ninguna)");
    return;
  }
  console.log(`    ${"PRODUCTO".padEnd(28)} ${"CONTACTO".padEnd(34)} ${"IMPORTE".padStart(12)}  FILA`);
  console.log(`    ${linea("─", 84)}`);
  for (const fila of sueltas) {
    console.log(
      `    ${recortar(fila.producto, 28)} ${recortar(fila.contacto, 34)} ${pesos(fila.total).padStart(12)}  ${fila.fila}`,
    );
  }
}

function seccionBase(padron: PadronPortal, tarifaEstandar: number, emitido: CuotasEmitidas | null) {
  titulo(2, "Resumen de la base del portal");
  console.log(`  Titulares CLIENTE del padrón  : ${padron.titulares.length}`);
  console.log(`  Cuentas del padrón, sin bajas : ${padron.totalCuentas}`);
  for (const [estado, cantidad] of [...padron.porEstado.entries()].sort()) {
    console.log(`    · ${estado.padEnd(26)}: ${cantidad}`);
  }
  console.log(`  Importe mensual del padrón    : ${pesos(padron.importeMensual)}`);

  // Contraste contra lo que el portal EMITIÓ de verdad para el período. Si los
  // dos números no coinciden, uno de los dos miente y hay que averiguar cuál
  // antes de usar este informe para decidir bajas.
  if (emitido) {
    const cuentasTotales = padron.totalCuentas + padron.cuentasFueraDelPadron;
    const deltaCuentas = cuentasTotales - emitido.cuotas;
    const deltaImporte = Math.round(padron.importeMensualTodos - emitido.importe);
    console.log(`  Cuotas emitidas del período   : ${emitido.cuotas} · ${pesos(emitido.importe)}`);
    if (deltaCuentas === 0 && deltaImporte === 0) {
      console.log("  Control cálculo vs emitido    : ✓ coinciden");
    } else {
      // El cierre mensual sólo emite cuotas de cuentas ACTIVA. Una cuenta
      // suspendida o en mantenimiento existe en el padrón y no se cobra: si
      // Treinta igual le factura, eso es SUBFACTURACIÓN y hay que verla.
      const noCobradas = padron.noActivas;
      console.log(
        `  Control cálculo vs emitido    : ${deltaCuentas} cuenta(s) y ${pesos(Math.abs(deltaImporte))} sin emitir`,
      );
      console.log(
        noCobradas > 0
          ? `    Causa esperada: ${noCobradas} cuenta(s) del padrón no están ACTIVA y el cierre no las cobra.`
          : "    Sin causa evidente: el cierre del período pudo no haber corrido para todas las cuentas.",
      );
    }
  } else {
    console.log("  Cuotas emitidas del período   : (todavía no se generaron)");
  }
  console.log(
    `  Cuentas sin precio propio     : ${padron.precios.sinPrecioPropio} (se les imputa la tarifa estándar ${pesos(tarifaEstandar)})`,
  );

  const { dominante, particulares } = padron.precios;
  if (dominante) {
    console.log(`  Precio de lista en la base    : ${pesos(dominante.costo)} en ${dominante.cuentas} cuenta(s)`);
  }
  console.log(`  Acuerdos particulares         : ${particulares.length}`);
  for (const cuenta of particulares) {
    console.log(`    · ${cuenta.ref.padEnd(10)} ${pesos(cuenta.costo ?? 0).padStart(10)}  ${cuenta.titular}`);
  }

  console.log(
    `\n  Fuera del padrón (refs que no son ${PREFIJO_PADRON}): ${padron.fueraDelPadron.length} titular(es), ` +
      `${padron.cuentasFueraDelPadron} cuenta(s), ${pesos(padron.importeFueraDelPadron)} por mes.`,
  );
  console.log("  No son clientes: no cuentan en la brecha. Se listan al final de la sección 8.");
}

function seccionBrecha(padron: PadronPortal, brecha: BrechaConciliada, importeTreinta: number) {
  titulo(3, "La brecha: portal vs deuda en Treinta");
  const deltaPesos = padron.importeMensual - importeTreinta;

  console.log(`  ${"".padEnd(38)} ${"CUENTAS".padStart(9)} ${"POR MES".padStart(15)}`);
  console.log(`  ${linea("─", 64)}`);
  console.log(
    `  ${"Portal (padrón real, sin bajas)".padEnd(38)} ${String(brecha.cuentasPortal).padStart(9)} ${pesos(padron.importeMensual).padStart(15)}`,
  );
  console.log(
    `  ${"Treinta (abono adeudado del período)".padEnd(38)} ${String(brecha.cuentasTreinta).padStart(9)} ${pesos(importeTreinta).padStart(15)}`,
  );
  console.log(`  ${linea("─", 64)}`);
  console.log(
    `  ${"Diferencia".padEnd(38)} ${conSigno(brecha.diferencia).padStart(9)} ${pesosConSigno(deltaPesos).padStart(15)}`,
  );
  console.log(
    `  ${recortar(`Excluido: prueba y semillas (${padron.fueraDelPadron.length})`, 38)} ` +
      `${String(padron.cuentasFueraDelPadron).padStart(9)} ${pesos(padron.importeFueraDelPadron).padStart(15)}`,
  );

  console.log(`\n  De dónde sale la diferencia de ${conSigno(brecha.diferencia)} cuenta(s):`);
  console.log(
    `    ${conSigno(brecha.ajusteFirmes).padStart(6)}  cuentas de más en el portal dentro de los ${brecha.titularesVinculados} titulares vinculados (sección 5)`,
  );
  console.log(
    `    ${conSigno(brecha.cuentasPortalSueltas).padStart(6)}  cuentas de ${brecha.titularesSueltos} titulares sin vínculo firme (sección 8)`,
  );
  console.log(
    `    ${conSigno(-brecha.cuentasTreintaAResolver).padStart(6)}  cuentas de ${brecha.contactosAResolver} contactos a resolver (secciones 6 y 7-A)`,
  );
  // Los decididos sin titular van en su propia línea: siguen restando cuentas
  // pero ya nadie tiene que mirarlos, y contarlos junto a los pendientes mandaba
  // a Rami a buscar en la sección 6 contactos que ahí no están.
  console.log(
    `    ${conSigno(-brecha.cuentasTreintaDecididas).padStart(6)}  cuentas de ${brecha.contactosDecididos} contactos ya decididos sin titular (sección 7-B)`,
  );
  console.log(`    ${linea("─", 6)}`);
  console.log(`    ${conSigno(brecha.diferencia).padStart(6)}`);

  console.log(
    "\n  Positivo = el portal tiene más cuentas de las que aparecen adeudadas en Treinta." +
      "\n  OJO: el archivo es de DEUDA. Quien ya pagó el período no está, así que la columna de" +
      "\n  Treinta es un PISO de lo facturado y esta diferencia es un TECHO de la brecha real." +
      "\n  La diferencia en pesos además mezcla dos causas (cuentas de más y precio distinto).",
  );
}

/**
 * Qué de este informe lo decidió un humano y qué lo propuso el matcher.
 *
 * Sólo se imprime si hay algo que contar. Con la tabla vacía —el día 1, antes
 * de que nadie decida nada— el informe sale exactamente igual que en la Fase 0.
 */
function bloqueDecisiones(guardadas: DecisionesGuardadas, resumen: ResumenDecisiones) {
  if (resumen.total === 0 && guardadas.huerfanos.length === 0) return;

  console.log("\n  ── Decisiones guardadas ──────────────────────────────────────────────────");
  console.log(`  Vínculos en la base           : ${resumen.total}`);
  for (const [estado, cuantos] of Object.entries(resumen.porEstado)) {
    if (cuantos === 0) continue;
    console.log(`    · ${estado.padEnd(26)}: ${cuantos}`);
  }
  console.log(`  Aplicadas en esta corrida     : ${resumen.aplicadas}   (pisan cualquier señal del matcher)`);
  console.log(
    `  Decididas sin contacto hoy    : ${resumen.sinContactoEnExport}   (el export es de DEUDA: quien pagó no figura)`,
  );
  console.log(`  Propuestas sin revisar        : ${guardadas.pendientes}   (PENDIENTE: las vuelve a proponer el matcher)`);

  if (resumen.renombrados.length > 0) {
    console.log(
      `\n  ⚠ ${resumen.renombrados.length} contacto(s) que normalizan igual que uno YA decidido — ` +
        "no se hereda solo, confirmalo:",
    );
    for (const r of resumen.renombrados) {
      console.log(`    · "${r.contacto}"`);
      console.log(`        ¿es el mismo que "${r.contacto_decidido}", vinculado a ${r.titular.nombre}?`);
    }
  }

  if (guardadas.huerfanos.length > 0) {
    console.log(
      `\n  ⚠ ${guardadas.huerfanos.length} vínculo(s) VINCULADO cuyo titular ya no está en el padrón vivo.` +
        "\n    La decisión sigue guardada pero NO se aplica: el perfil se quedó sin cuentas vivas," +
        "\n    dejó de ser CLIENTE, o se borró. Es trabajo humano por perderse — reasignarlo o" +
        "\n    cerrarlo en la pantalla de la Fase 2.",
    );
    for (const h of guardadas.huerfanos) {
      console.log(`    · ${recortar(h.contacto, 44)} → ${h.perfil_nombre ?? `perfil ${h.perfil_id ?? "borrado"}`}`);
    }
  }
}

function seccionMatcheo(propuestas: PropuestaVinculo[], guardadas: DecisionesGuardadas, resumen: ResumenDecisiones) {
  titulo(4, "Matcheo por nivel de confianza");
  const orden = ["DECIDIDA", "ALTA", "MEDIA_CONFIRMADA", "MEDIA", "BAJA", "SIN_CANDIDATO"] as const;
  const glosa: Record<(typeof orden)[number], string> = {
    DECIDIDA: "lo resolvió un humano y quedó guardado — gana sobre toda señal",
    ALTA: "código de abonado o nombre idéntico — aplicable sin preguntar",
    MEDIA_CONFIRMADA: "parecido fuerte + misma cantidad de cuentas",
    MEDIA: "hay candidatos, decide un humano",
    BAJA: "parecido flojo, decide un humano",
    SIN_CANDIDATO: "no se parece a nadie del portal",
  };

  for (const nivel of orden) {
    const cuantos = propuestas.filter((p) => p.confianza === nivel).length;
    // Sin decisiones guardadas ninguna propuesta puede ser DECIDIDA: la fila no
    // se imprime para que el informe salga idéntico al de antes de la Fase 1.
    if (nivel === "DECIDIDA" && cuantos === 0) continue;
    console.log(`  ${nivel.padEnd(18)}: ${String(cuantos).padStart(3)}   ${glosa[nivel]}`);
  }
  console.log(`  ${"TOTAL".padEnd(18)}: ${String(propuestas.length).padStart(3)}`);

  bloqueDecisiones(guardadas, resumen);

  const conflictos = propuestas.filter((p) => p.conflicto_titular);
  if (conflictos.length > 0) {
    console.log(`\n  ⚠ ${conflictos.length} contacto(s) con códigos que caen en titulares DISTINTOS:`);
    for (const p of conflictos) {
      console.log(`    · ${p.contacto} → se eligió "${p.elegido?.nombre}" (mayoritario)`);
      for (const c of p.candidatos.filter((c) => c.senal === "codigo_abonado")) {
        console.log(`        ${recortar(c.nombre, 40)} ${c.detalle}`);
      }
    }
  }
}

function seccionDiferencias(diferencias: DiferenciaTitular[]) {
  titulo(5, "Diferencias de cantidad en los vínculos firmes");
  const conDelta = diferencias.filter((d) => d.discrepancia !== 0);

  if (conDelta.length === 0) {
    console.log("  Ninguna: en todos los vínculos firmes coincide la cantidad de cuentas.");
    return;
  }

  console.log(`  ${"CONTACTO(S) (Treinta)".padEnd(34)} ${"TITULAR (portal)".padEnd(34)} ${"DEUDA".padStart(6)} ${"BASE".padStart(6)} ${"Δ".padStart(5)}`);
  console.log(`  ${linea("─", 90)}`);
  for (const d of conDelta) {
    // Un titular con dos contactos va en UNA fila con la suma: comparar cada
    // ficha contra el total de cuentas del titular inventa cuentas que faltan.
    console.log(
      `  ${recortar(d.contactos.join(" + "), 34)} ${recortar(d.titular, 34)} ` +
        `${String(d.cuentas_en_excel).padStart(6)} ${String(d.cuentas_en_base).padStart(6)} ${conSigno(d.discrepancia).padStart(5)}`,
    );
  }
  console.log(
    `\n  Δ negativo = en Treinta figuran menos cuentas adeudadas de las que el portal tiene activas` +
      `\n  (puede ser una cuenta que Treinta no factura, o una que el cliente ya pagó).` +
      `\n  Total de cuentas en juego: ${conDelta.reduce((a, d) => a + Math.abs(d.discrepancia), 0)}.`,
  );

  const compartidos = diferencias.filter((d) => d.contactos.length > 1);
  if (compartidos.length > 0) {
    console.log(`\n  ⚠ ${compartidos.length} titular(es) facturados por MÁS DE UN contacto de Treinta:`);
    for (const d of compartidos) {
      console.log(`    · ${recortar(d.titular, 36)} ← ${d.contactos.join(" · ")}`);
    }
    console.log("    Si son dos fichas del mismo cliente está bien; si no, una de las decisiones está mal.");
  }
}

function seccionAmbiguos(propuestas: PropuestaVinculo[]) {
  titulo(6, "Ambiguos: hay candidatos pero decide un humano");
  const ambiguos = propuestas
    .filter((p) => p.confianza === "MEDIA" || p.confianza === "BAJA")
    .sort((a, b) => (b.candidatos[0]?.score ?? 0) - (a.candidatos[0]?.score ?? 0));

  if (ambiguos.length === 0) {
    console.log("  Ninguno.");
    return;
  }

  console.log('  El detalle muestra los pares que sólo coincidieron por parecido ("martin"≈"martinez").\n');
  for (const p of ambiguos) {
    console.log(`\n  ${p.contacto}  —  ${p.cuentas_en_excel} cuenta(s), ${pesos(p.importe_en_excel)}  [${p.confianza}]`);
    for (const c of p.candidatos) {
      console.log(
        `      ${c.score.toFixed(2)}  ${c.senal.padEnd(15)} ${recortar(c.nombre, 34)} ` +
          `${String(c.cuentas_en_base).padStart(2)} cta.  ${c.detalle}`,
      );
    }
  }
}

/** Glosa de cada estado sin titular, para que la sección 7-B se lea sola. */
const GLOSA_ESTADO: Record<string, string> = {
  SIN_CLIENTE: "ALTA PENDIENTE en el portal",
  DESCARTADO: "ninguno de los candidatos era",
  IGNORADO: "no es cliente de abono",
};

function seccionSinVinculo(
  propuestas: PropuestaVinculo[],
  filasPorContacto: Map<string, number[]>,
  decididos: ContactoDecidido[],
) {
  titulo(7, "Contactos de Treinta sin vínculo con el portal");
  const huerfanos = propuestas.filter((p) => p.confianza === "SIN_CANDIDATO");

  console.log(`  A) Sin ningún candidato en el portal: ${huerfanos.length}`);
  if (huerfanos.length === 0) {
    console.log("  Ninguno: todos los contactos tienen al menos un candidato.");
  } else {
    console.log("  Candidatos a ALTA en el portal — confirmar con Rami antes de crear nada.\n");
    console.log(`  ${"CONTACTO".padEnd(44)} ${"CUENTAS".padStart(8)} ${"IMPORTE".padStart(13)}  FILAS`);
    console.log(`  ${linea("─", 90)}`);
    for (const p of huerfanos) {
      console.log(
        `  ${recortar(p.contacto, 44)} ${String(p.cuentas_en_excel).padStart(8)} ${pesos(p.importe_en_excel).padStart(13)}  ${(filasPorContacto.get(p.contacto) ?? []).join(", ")}`,
      );
    }
    console.log(
      `\n  Subtotal A: ${huerfanos.reduce((a, p) => a + p.cuentas_en_excel, 0)} cuenta(s), ` +
        `${pesos(huerfanos.reduce((a, p) => a + p.importe_en_excel, 0))} de deuda del período.`,
    );
  }

  // Sin este bloque los decididos sin titular no aparecían en NINGUNA sección
  // —ni en firmes, ni en ambiguos, ni en sin candidato— mientras sus cuentas
  // seguían restando en la brecha. Y un SIN_CLIENTE, que significa "hay que
  // darlo de alta", sólo se veía en la corrida ANTERIOR a decidirlo.
  console.log(`\n  B) Ya decididos sin titular — no piden nada, pero sus cuentas siguen en la brecha: ${decididos.length}`);
  if (decididos.length === 0) return;

  console.log("");
  console.log(`  ${"CONTACTO".padEnd(40)} ${"ESTADO".padEnd(12)} ${"CUENTAS".padStart(8)} ${"IMPORTE".padStart(13)}`);
  console.log(`  ${linea("─", 90)}`);
  for (const d of decididos) {
    console.log(
      `  ${recortar(d.contacto, 40)} ${d.estado.padEnd(12)} ${String(d.cuentas_en_excel).padStart(8)} ${pesos(d.importe_en_excel).padStart(13)}`,
    );
    console.log(`      ${GLOSA_ESTADO[d.estado] ?? d.estado}${d.notas ? ` — ${d.notas}` : ""}`);
  }

  const altas = decididos.filter((d) => d.estado === "SIN_CLIENTE");
  console.log(
    `\n  Subtotal B: ${decididos.reduce((a, d) => a + d.cuentas_en_excel, 0)} cuenta(s), ` +
      `${pesos(decididos.reduce((a, d) => a + d.importe_en_excel, 0))} de deuda del período.`,
  );
  if (altas.length > 0) {
    console.log(
      `  De esos, ${altas.length} están marcados SIN_CLIENTE: Treinta les factura y el portal no los tiene. Son altas pendientes.`,
    );
  }
}

/** Refs por línea en la columna REFS: el listado NO se recorta, es el dato accionable. */
const REFS_POR_LINEA = 4;
const SANGRIA_REFS = " ".repeat(2 + 36 + 1 + 4 + 1 + 12 + 2);

function imprimirTitulares(lista: TitularSinVinculo[], importePorTitular: Map<string, number>) {
  console.log(`  ${"TITULAR".padEnd(36)} ${"CTA".padStart(4)} ${"MENSUAL".padStart(12)}  REFS`);
  console.log(`  ${linea("─", 96)}`);
  for (const { titular: t, reclamantes } of lista) {
    const [primeras, ...resto] = enGrupos(t.refs, REFS_POR_LINEA);
    console.log(
      `  ${recortar(t.nombre, 36)} ${String(t.cuentas).padStart(4)} ` +
        `${pesos(importePorTitular.get(t.perfil_id) ?? 0).padStart(12)}  ${primeras.join(" ")}`,
    );
    for (const grupo of resto) console.log(`${SANGRIA_REFS}${grupo.join(" ")}`);
    if (reclamantes.length > 0) {
      console.log(`${SANGRIA_REFS}↳ lo reclama en la sección 6: ${reclamantes.join(" · ")}`);
    }
  }
}

function subtotal(lista: TitularSinVinculo[], importePorTitular: Map<string, number>): string {
  const cuentas = lista.reduce((a, s) => a + s.titular.cuentas, 0);
  const importe = lista.reduce((a, s) => a + (importePorTitular.get(s.titular.perfil_id) ?? 0), 0);
  return `${lista.length} titular(es), ${cuentas} cuenta(s), ${pesos(importe)} por mes`;
}

function seccionTitularesSinContacto(padron: PadronPortal, sueltos: TitularSinVinculo[]) {
  titulo(8, "Titulares del portal sin vínculo firme");
  const sinReclamante = sueltos.filter((s) => s.reclamantes.length === 0);
  const conReclamante = sueltos.filter((s) => s.reclamantes.length > 0);

  console.log("  El export de Treinta es de DEUDA: que un titular no aparezca puede significar");
  console.log("  que Treinta no le factura, que le factura bajo otro nombre, o que YA PAGÓ.");
  console.log("  Ninguna de las tres se decide desde acá: hace falta el listado de contactos de Treinta.");

  console.log(`\n  A) Sin ningún contacto que los reclame: ${sinReclamante.length}\n`);
  if (sinReclamante.length > 0) imprimirTitulares(sinReclamante, padron.importePorTitular);
  console.log(`\n  Subtotal A: ${subtotal(sinReclamante, padron.importePorTitular)}.`);

  console.log(`\n  B) Reclamados por un contacto que quedó a resolver en la sección 6: ${conReclamante.length}`);
  console.log("  A estos Treinta probablemente YA les factura bajo otro nombre: no son plata sin facturar.\n");
  if (conReclamante.length > 0) imprimirTitulares(conReclamante, padron.importePorTitular);
  console.log(`\n  Subtotal B: ${subtotal(conReclamante, padron.importePorTitular)}.`);

  const fuera = padron.fueraDelPadron.map((titular) => ({ titular, reclamantes: [] }));
  console.log(`\n  C) Fuera del padrón — refs que no son ${PREFIJO_PADRON}: ${fuera.length}`);
  if (fuera.length > 0) {
    console.log("  No son clientes: no están en Treinta, no cuentan en la brecha y hay que darlos de baja.\n");
    imprimirTitulares(fuera, padron.importePorTitular);
    console.log(`\n  Subtotal C: ${subtotal(fuera, padron.importePorTitular)}.`);
  }
}

/**
 * Las preguntas salen de ESTA corrida.
 *
 * Antes eran un array de strings con cifras de una inspección manual ("los 4
 * acuerdos particulares", "los 3 clientes de prueba", "las 104 filas"),
 * impresas con el mismo formato que las secciones calculadas y sin ninguna
 * marca de que eran fijas. Ya había dos que la base contradecía.
 */
function preguntasParaRami(datos: {
  periodo: PeriodoAuditoria;
  abono: FilaTreinta[];
  sueltas: FilaTreinta[];
  padron: PadronPortal;
  diferencias: DiferenciaTitular[];
  decididos: ContactoDecidido[];
  brecha: BrechaConciliada;
}): string[] {
  const { periodo, abono, sueltas, padron, diferencias, decididos, brecha } = datos;
  const preguntas: string[] = [];

  preguntas.push("Exportar el listado de Contactos/Clientes de Treinta — sin eso no se da de baja nada.");
  preguntas.push(
    `El archivo es un export de DEUDAS: ¿cuántos de los ${brecha.titularesSueltos} titulares sin vínculo ya pagaron ` +
      `${etiquetaPeriodo(periodo)}? Sin el listado de contactos no se puede distinguir "no le facturamos" de "ya pagó".`,
  );

  const unitarioMax = abono.reduce((max, f) => Math.max(max, f.precio_unitario), 0);
  preguntas.push(
    `¿SmartPanics se carga en Treinta como producto aparte o dentro de "${NOMBRES_MES[periodo.mes - 1]}"? ` +
      `(El unitario más alto de las ${abono.length} filas de abono es ${pesos(unitarioMax)}.)`,
  );

  const { dominante, particulares } = padron.precios;
  if (particulares.length === 0) {
    preguntas.push(
      `El padrón real no tiene ningún acuerdo particular: las ${dominante?.cuentas ?? 0} cuentas con precio propio ` +
        `están todas en ${pesos(dominante?.costo ?? 0)}. ¿Se confirma que no hay excepciones?`,
    );
  } else {
    const detalle = particulares.map((c) => `${c.ref} ${pesos(c.costo ?? 0)} (${c.titular})`).join("; ");
    preguntas.push(`Acuerdos particulares del padrón real: ${detalle}. ¿Siguen vigentes esos precios?`);
  }

  if (dominante && unitarioMax > 0 && dominante.costo !== unitarioMax) {
    preguntas.push(
      `El portal tiene ${dominante.cuentas} cuentas a ${pesos(dominante.costo)} y Treinta cobra ${pesos(unitarioMax)}: ` +
        "¿alineamos la base o lo dejamos como override legacy documentado?",
    );
  }

  if (sueltas.length > 0) {
    const productos = [...new Set(sueltas.map((f) => f.producto))].join(", ");
    const contactos = [...new Set(sueltas.map((f) => f.contacto))].join(", ");
    preguntas.push(`Ventas sueltas del período (${productos}) de ${contactos}: ¿ninguna es abono de monitoreo?`);
  }

  // Sobre el AGREGADO por titular: preguntar por ficha manda a buscar cuentas
  // que la otra ficha del mismo cliente ya cubre.
  const peor = diferencias.filter((d) => d.discrepancia < 0).sort((a, b) => a.discrepancia - b.discrepancia)[0];
  if (peor) {
    preguntas.push(
      `${peor.contactos.join(" + ")} → "${peor.titular}": el portal tiene ${peor.cuentas_en_base} cuentas y ` +
        `en Treinta figuran ${peor.cuentas_en_excel}. ¿Cuáles sobran o cuáles ya se pagaron?`,
    );
  }

  const altasPendientes = decididos.filter((d) => d.estado === "SIN_CLIENTE");
  if (altasPendientes.length > 0) {
    preguntas.push(
      `${altasPendientes.length} contacto(s) marcados SIN_CLIENTE siguen facturándose en Treinta sin existir en el portal ` +
        `(${altasPendientes.map((d) => d.contacto).join(", ")}): ¿se dan de alta?`,
    );
  }

  const noActivas = [...padron.porEstado.entries()].filter(([estado]) => estado !== "ACTIVA");
  if (noActivas.length > 0) {
    const detalle = noActivas.map(([estado, cuantas]) => `${estado} (${cuantas})`).join(", ");
    preguntas.push(`¿Las cuentas ${detalle} cuentan como "existe" al comparar contra Treinta?`);
  }

  if (padron.fueraDelPadron.length > 0) {
    const refs = padron.fueraDelPadron.flatMap((t) => t.refs).join(", ");
    preguntas.push(
      `Los ${padron.fueraDelPadron.length} perfiles fuera del padrón (${refs}) son de prueba o semilla: ¿se dan de baja ya?`,
    );
  }

  return preguntas;
}

function seccionPreguntas(preguntas: string[]) {
  titulo(9, "Preguntas abiertas para Rami");
  console.log("  Todas salen de los números de ESTA corrida.\n");
  preguntas.forEach((pregunta, i) => {
    console.log(`  ${String(i + 1).padStart(2)}. ${pregunta}`);
  });
}

// ── Persistencia (--aplicar) ─────────────────────────────────────────────────

interface ResultadoAplicar {
  importacion_id: string;
  /** `true` si el archivo ya se había importado antes (mismo SHA-256). */
  reimportacion: boolean;
  filas: number;
  vinculosCreados: number;
  /** Propuestas que ya existían en PENDIENTE y se refrescaron con este matcheo. */
  vinculosActualizados: number;
  /** Decisiones humanas que se encontraron y NO se tocaron. */
  vinculosRespetados: number;
}

/**
 * Persiste el snapshot de la corrida y las propuestas del matcher.
 *
 * TODO EN UNA TRANSACCIÓN. A medio aplicar es peor que no aplicar: quedaría una
 * importación sin sus filas, o filas sin sus vínculos, y la próxima corrida
 * partiría de un estado que nadie sabe leer.
 *
 * LO QUE NUNCA HACE
 * Pisar una decisión. Un vínculo en cualquier estado que no sea PENDIENTE es
 * trabajo humano: se cuenta y se deja intacto. Sólo se refrescan las propuestas
 * que todavía nadie miró, para que un matcher mejorado se refleje en ellas.
 *
 * `propuestas` tiene que ser la salida CRUDA de `proponerVinculos`, sin las
 * decisiones aplicadas: lo que se guarda es lo que el matcher propuso, no la
 * conclusión del informe.
 */
async function aplicar(datos: {
  consolidado: Consolidado;
  ruta: string;
  periodo: PeriodoAuditoria;
  filas: FilaTreinta[];
  abono: FilaTreinta[];
  contactos: { contacto: string; cuentas: number; importe: number }[];
  propuestas: PropuestaVinculo[];
  importadoPor: string;
}): Promise<ResultadoAplicar> {
  const { consolidado, ruta, periodo, filas, abono, contactos, propuestas, importadoPor } = datos;

  const periodoTexto = `${periodo.anio}-${String(periodo.mes).padStart(2, "0")}`;
  const cuentas = contactos.reduce((a, c) => a + c.cuentas, 0);
  const importeTotal = contactos.reduce((a, c) => a + c.importe, 0);

  return prisma.$transaction(
    async (tx) => {
      // La identidad es (archivo_hash, periodo), NO el hash solo. El mismo
      // archivo trae 6 meses y `--periodo=` existe para auditarlos: con el hash
      // como única llave, auditar julio pisaba el snapshot de agosto —período,
      // contactos, cuentas e importe— y lo informaba como "re-corrida inocua".
      const identidad = { archivo_hash_periodo: { archivo_hash: consolidado.hash, periodo: periodoTexto } };
      const yaEstaba = await tx.importacionExterna.findUnique({
        where: identidad,
        select: { id: true },
      });

      const cabecera = {
        plataforma: PLATAFORMA,
        archivo_nombre: basename(ruta),
        periodo: periodoTexto,
        // El export no declara su fecha de generación en ninguna celda que el
        // parser lea hoy. Queda en null antes que inventarla desde el nombre
        // del archivo, que es un identificador opaco de Treinta.
        generado_el: null,
        filas_total: filas.length,
        filas_abono: abono.length,
        contactos: contactos.length,
        cuentas,
        importe_total: importeTotal,
        importado_por: importadoPor,
      };

      const importacion = await tx.importacionExterna.upsert({
        where: identidad,
        create: { archivo_hash: consolidado.hash, ...cabecera },
        update: cabecera,
      });

      // Re-importar el mismo archivo borra y reescribe SUS filas. Es lo que
      // hace la corrida idempotente y además deja que una mejora del parser se
      // refleje en el histórico en vez de convivir con la lectura vieja.
      await tx.filaExterna.deleteMany({ where: { importacion_id: importacion.id } });
      await tx.filaExterna.createMany({
        data: filas.map((fila) => ({
          importacion_id: importacion.id,
          fila: fila.fila,
          fecha: fila.fecha,
          vendedor: fila.vendedor || null,
          descripcion: fila.descripcion,
          contacto_externo: normalizarContacto(fila.contacto),
          producto: fila.producto,
          // Contra el mes de SU propia fecha, no contra el período auditado:
          // una fila de junio guardada en la corrida de agosto queda
          // clasificada por lo que es.
          es_abono: clasificarProducto(fila.producto, {
            mes: fila.fecha.getUTCMonth() + 1,
            anio: fila.fecha.getUTCFullYear(),
          }),
          cantidad: fila.cantidad,
          precio_unit: fila.precio_unitario,
          total: fila.total,
        })),
      });

      const claves = propuestas.map((p) => normalizarContacto(p.contacto));
      const existentes = await tx.vinculoExterno.findMany({
        where: { plataforma: PLATAFORMA, contacto_externo: { in: claves } },
        select: { id: true, contacto_externo: true, estado: true },
      });
      const porContacto = new Map(existentes.map((v) => [v.contacto_externo, v]));

      const nuevos: {
        plataforma: typeof PLATAFORMA;
        contacto_externo: string;
        contacto_norm: string;
        perfil_id: string | null;
        confianza: string;
        senal: string | null;
      }[] = [];
      let vinculosActualizados = 0;
      let vinculosRespetados = 0;

      for (const propuesta of propuestas) {
        const contacto_externo = normalizarContacto(propuesta.contacto);
        const previo = porContacto.get(contacto_externo);
        const datosDelMatcheo = {
          contacto_norm: propuesta.contacto_norm,
          perfil_id: propuesta.elegido?.perfil_id ?? null,
          confianza: propuesta.confianza,
          senal: propuesta.elegido?.senal ?? null,
        };

        if (!previo) {
          nuevos.push({ plataforma: PLATAFORMA, contacto_externo, ...datosDelMatcheo });
          continue;
        }

        // Cualquier estado que no sea PENDIENTE es una decisión humana: intacta.
        if (previo.estado !== "PENDIENTE") {
          vinculosRespetados++;
          continue;
        }

        await tx.vinculoExterno.update({ where: { id: previo.id }, data: datosDelMatcheo });
        vinculosActualizados++;
      }

      if (nuevos.length > 0) await tx.vinculoExterno.createMany({ data: nuevos });

      const resumen = {
        archivo: basename(ruta),
        archivo_hash: consolidado.hash,
        periodo: periodoTexto,
        reimportacion: yaEstaba !== null,
        filas_persistidas: filas.length,
        contactos: contactos.length,
        cuentas,
        importe_total: importeTotal,
        vinculos_creados: nuevos.length,
        vinculos_actualizados: vinculosActualizados,
        decisiones_respetadas: vinculosRespetados,
      };

      await tx.auditLog.create({
        data: {
          admin_id: AUTOR_ID,
          admin_nombre: AUTOR_NOMBRE,
          accion: "PADRON_IMPORTADO",
          entidad: "importacion_externa",
          entidad_id: importacion.id,
          detalle: JSON.stringify(resumen),
          justification: `Importación del export de ${PLATAFORMA} por ${importadoPor}`,
        },
      });

      return {
        importacion_id: importacion.id,
        reimportacion: yaEstaba !== null,
        filas: filas.length,
        vinculosCreados: nuevos.length,
        vinculosActualizados,
        vinculosRespetados,
      };
    },
    // El export real trae ~157 filas y ~104 contactos contra una base remota:
    // los 5 s de la transacción interactiva por defecto quedan justos.
    { timeout: 120_000, maxWait: 20_000 },
  );
}

function seccionAplicado(resultado: ResultadoAplicar, importadoPor: string) {
  const fila = (etiqueta: string, valor: string) => console.log(`  ${etiqueta.padEnd(32)}: ${valor}`);

  console.log(`\n${linea("═")}`);
  console.log("  PERSISTENCIA — qué se escribió");
  console.log(linea("═"));
  fila("Importación", resultado.importacion_id);
  fila(
    "Archivo",
    resultado.reimportacion
      ? "YA estaba importado (mismo SHA-256 y mismo período): se actualizó"
      : "nuevo (archivo o período que no se había importado)",
  );
  fila("Filas crudas persistidas", String(resultado.filas));
  fila("Vínculos creados (PENDIENTE)", String(resultado.vinculosCreados));
  fila("Propuestas PENDIENTE refrescadas", String(resultado.vinculosActualizados));
  fila("Decisiones humanas respetadas", `${resultado.vinculosRespetados}   (no se tocó ninguna)`);
  fila("Importado por", importadoPor);
  console.log("\n  No se escribió NADA fuera de importaciones_externas, filas_externas y vinculos_externos.");
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const ruta = argTexto("xlsx") ?? XLSX_POR_DEFECTO;
  const modoAplicar = argBandera("aplicar");
  const importadoPor = argTexto("por") ?? "script:auditar-padron";

  const consolidado = leerConsolidado(ruta);
  const { hoja, filas, descartadas } = consolidado;
  if (filas.length === 0) {
    console.error("❌ El consolidado no tiene ninguna fila de venta.");
    process.exit(1);
  }

  // Sin `--periodo`, se audita el mes más reciente que aparece en el archivo.
  // Es file-driven a propósito: correr el mismo export dos meses después tiene
  // que dar el mismo informe, cosa que no pasaría si se usara la fecha de hoy.
  const periodo =
    argPeriodo() ??
    (() => {
      const ultima = filas.reduce((max, f) => (f.fecha > max ? f.fecha : max), filas[0].fecha);
      return { mes: ultima.getUTCMonth() + 1, anio: ultima.getUTCFullYear() };
    })();

  const abono = filasDeAbono(filas, periodo);

  // Un informe sin abonos sale con formato de auditoría válida y dice que el
  // portal tiene 194 cuentas de más y que TODOS los titulares son candidatos a
  // baja. Los períodos viejos del archivo usan otros nombres de producto, así
  // que este corte no es hipotético: `--periodo=2025-06` lo dispara.
  if (abono.length === 0) {
    const productos = productosDelPeriodo(filas, periodo);
    console.error(`❌ No hay ninguna fila de abono para ${etiquetaPeriodo(periodo)}: no hay auditoría posible.`);
    if (productos.length === 0) {
      console.error("   El archivo no tiene ninguna fila de ese período.");
    } else {
      console.error(`   El período existe pero sus productos se llaman: ${productos.join(", ")}.`);
      console.error(`   Se cuenta como abono sólo el producto llamado "${NOMBRES_MES[periodo.mes - 1]}".`);
    }
    await prisma.$disconnect();
    process.exit(1);
  }

  const sueltas = filasNoAbono(filas, periodo);
  const contactos = agruparPorContacto(filas, periodo);

  // Todo lo que decide plata se resuelve al PRIMER día del período auditado,
  // igual que en `ejecutarCierreMensual`. Con `new Date()` el mismo export daba
  // informes distintos según el día en que se corriera.
  const alPeriodo = new Date(periodo.anio, periodo.mes - 1, 1);
  const tarifaEstandar = await tarifaEstandarVigente(alPeriodo);
  const padron = await cargarPadron(tarifaEstandar, alPeriodo);
  const emitido = await cargarCuotasEmitidas(periodo);

  // Las decisiones se leen ANTES de matchear. No es un detalle de orden: el
  // matcher es quien reparte los titulares y necesita saber cuáles ya se llevó
  // una decisión y cuáles quedaron libres porque el contacto que los tenía fue
  // descartado. Aplicarlas sólo al final dejaba ese reparto congelado.
  const guardadas = await cargarDecisiones(padron);

  // `propuestasCrudas` es lo que el matcher propone MIRANDO SÓLO LOS NOMBRES.
  // Es lo que se persiste, porque es la propuesta cuya trazabilidad interesa.
  // El informe, en cambio, se arma con las decisiones ya aplicadas encima.
  const propuestasCrudas = proponerVinculos(
    contactos,
    padron.todos,
    reservasDeDecisiones(contactos, guardadas.decisiones),
  );
  const propuestas = aplicarDecisiones(propuestasCrudas, guardadas.decisiones);
  const resumenDecisiones = resumirDecisiones(propuestas, guardadas.decisiones);

  const brecha = reconciliarBrecha(padron.titulares, propuestas);
  const sueltos = titularesSinVinculo(padron.titulares, propuestas);
  const diferencias = diferenciasPorTitular(propuestas);
  const decididos = decididosSinTitular(propuestas, guardadas.decisiones);
  const importeTreinta = contactos.reduce((a, c) => a + c.importe, 0);

  console.log(`\n${linea("═")}`);
  console.log("  AUDITORÍA DEL PADRÓN — deuda en Treinta vs padrón del portal");
  console.log(linea("═"));
  console.log(
    modoAplicar
      ? `  Modo    : APLICAR — se guarda el snapshot y las propuestas nuevas (las decisiones NO se pisan)`
      : `  Modo    : SÓLO LECTURA (no se escribe una sola fila)`,
  );
  console.log(`  Período : ${etiquetaPeriodo(periodo)}`);
  console.log(`  Fuente  : export de DEUDAS de Treinta — el que ya pagó no figura`);

  seccionArchivo(ruta, hoja, filas, descartadas, periodo, abono, sueltas, contactos);
  seccionBase(padron, tarifaEstandar, emitido);
  seccionBrecha(padron, brecha, importeTreinta);
  seccionMatcheo(propuestas, guardadas, resumenDecisiones);
  seccionDiferencias(diferencias);
  seccionAmbiguos(propuestas);
  seccionSinVinculo(propuestas, new Map(contactos.map((c) => [c.contacto, c.filas])), decididos);
  seccionTitularesSinContacto(padron, sueltos);
  seccionPreguntas(preguntasParaRami({ periodo, abono, sueltas, padron, diferencias, decididos, brecha }));

  if (modoAplicar) {
    const resultado = await aplicar({
      consolidado,
      ruta,
      periodo,
      filas,
      abono,
      contactos,
      propuestas: propuestasCrudas,
      importadoPor,
    });
    seccionAplicado(resultado, importadoPor);
    console.log(`\n${linea("═")}\n`);
  } else {
    console.log(`\n${linea("═")}`);
    // Sin `--aplicar` el cierre es palabra por palabra el de la Fase 0: el
    // informe de sólo lectura no cambió ni en una línea.
    console.log("  Informe de sólo lectura: no se modificó nada en la base ni en Treinta.");
    console.log(`${linea("═")}\n`);
  }

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("Error fatal:", err instanceof Error ? err.message : err);
  await prisma.$disconnect();
  process.exit(1);
});
