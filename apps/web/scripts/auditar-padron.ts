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

import { basename } from "node:path";
import { readFileSync } from "node:fs";
import { prisma } from "@/lib/prisma/client";
import { tarifaEstandarVigente } from "@/lib/servicios/catalogo";
import {
  agruparPorContacto,
  clavePeriodo,
  etiquetaPeriodo,
  filasDeAbono,
  filasNoAbono,
  parsearClavePeriodo,
  periodoMasReciente,
  productosDelPeriodo,
  type FilaDescartada,
  type FilaTreinta,
  type PeriodoAuditoria,
} from "@/lib/padron/parseo-treinta";
import { leerConsolidado, type ConsolidadoLeido } from "@/lib/padron/lectura-xlsx";
import { conciliar } from "@/lib/padron/conciliacion";
import { guardarImportacion, type ResultadoImportacion } from "@/lib/padron/persistencia";
import {
  aTitularBase,
  cargarDecisiones,
  cargarPerfilesDelPadron,
  type DecisionesGuardadas,
  type PerfilDelPadron,
} from "@/lib/padron/repositorio";
import { cargarInformeBrecha, importesPorCuenta } from "@/lib/padron/brecha-datos";
import {
  DIAS_PROYECCION_VIGENTE,
  MESES_SIN_PAGAR,
  type CandidataBrecha,
  type InformeBrecha,
} from "@/lib/padron/brecha";
import {
  detalleGrupoBrecha,
  distintivoFuerza,
  NOMBRE_SENAL,
  tituloGrupoBrecha,
  veredictoSubfacturacion,
} from "@/lib/padron/presentacion";
import {
  decididosSinTitular,
  resumirDecisiones,
  type ContactoDecidido,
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
  return raw ? parsearClavePeriodo(raw) : null;
}

// ── Formato ──────────────────────────────────────────────────────────────────

const pesos = (n: number) => `$${Math.round(n).toLocaleString("es-AR")}`;
const linea = (char = "─", largo = 100) => char.repeat(largo);

function recortar(texto: string, largo: number): string {
  return texto.length <= largo ? texto.padEnd(largo) : `${texto.slice(0, largo - 1)}…`;
}

/**
 * `clave` es texto y no un número para poder abrir secciones nuevas SIN
 * renumerar las que ya existen ("3-B"). Las secciones se citan entre sí —"ver
 * sección 8"— y correrles el número de golpe deja todas esas referencias
 * apuntando a otra cosa.
 */
function tituloClave(clave: string, texto: string) {
  console.log(`\n${linea("═")}`);
  console.log(`  ${clave}. ${texto.toUpperCase()}`);
  console.log(linea("═"));
}

function titulo(numero: number, texto: string) {
  tituloClave(String(numero), texto);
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

/** "2026-08" a partir de la fecha de UNA fila, para el histograma de antigüedad. */
const claveDeFecha = (fecha: Date) =>
  clavePeriodo({ mes: fecha.getUTCMonth() + 1, anio: fecha.getUTCFullYear() });

// ── Padrón del portal ────────────────────────────────────────────────────────

/** Lo que el portal EMITIÓ de verdad para el período, leído de `pagos`. */
interface CuotasEmitidas {
  cuotas: number;
  importe: number;
}

interface PadronPortal {
  /** Los perfiles crudos, para que la sección 3-B lea las mismas cuentas. */
  perfiles: PerfilDelPadron[];
  /** Lo que el portal cobra por cada cuenta viva, indexado por `cuenta_id`. */
  importePorCuenta: Map<string, number>;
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

async function cargarPadron(al: Date): Promise<PadronPortal> {
  // La consulta vive en `src/lib/padron/repositorio.ts` porque define QUIÉN ES
  // DEL PADRÓN VIVO, y la pantalla `/admin/padron` tiene que usar exactamente la
  // misma definición: con dos `where` distintos, la consola y la pantalla darían
  // dos brechas y ninguna sería falsa.
  const perfiles = await cargarPerfilesDelPadron();

  // El importe del portal se calcula con LA MISMA función que usa el cierre
  // mensual, no con `costo_mensual`. Ese campo quedó como override legacy y hoy
  // dice $15.000 en 184 cuentas a las que la contratación de ABONO_BASE les
  // cobra $20.000: leerlo directo subestimaba el padrón en ~$920.000 e invertía
  // el signo de la brecha contra Treinta.
  //
  // El cálculo vive en `src/lib/padron/brecha-datos.ts` por el mismo motivo que
  // la consulta: la sección 3-B mide "plata en riesgo" cuenta por cuenta y tiene
  // que ser la misma plata que suma esta sección. Dos implementaciones del mismo
  // importe son dos totales que no cierran entre sí.
  const importePorCuenta = await importesPorCuenta(perfiles, al);
  const importeDeCuenta = (cuenta: { id: string }) => importePorCuenta.get(cuenta.id) ?? 0;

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

    const titular = aTitularBase(perfil);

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
    perfiles,
    importePorCuenta,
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
//
// La lectura vive en `src/lib/padron/repositorio.ts` (`cargarDecisiones`): la
// comparte con la pantalla `/admin/padron`. Lo que se comparte no es la consulta
// sino la REGLA de qué hacer con un VINCULADO cuyo titular ya no está en el
// padrón vivo — esa decisión no se puede aplicar, y dejarla pasar con el titular
// en null la haría comportarse como un DESCARTADO: vaciaría los candidatos y el
// contacto desaparecería de la revisión humana justo cuando más falta hace
// mirarlo.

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
  for (const fila of filas) porPeriodo.set(claveDeFecha(fila.fecha), (porPeriodo.get(claveDeFecha(fila.fecha)) ?? 0) + 1);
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

/** El glifo de la fuerza de evidencia, para que la consola no dependa del color. */
const GLIFO_FUERZA: Record<string, string> = {
  "evidencia-fuerte": "###",
  "evidencia-media": "## ",
  "evidencia-debil": "#  ",
};

/**
 * "Sí" / "No" / "s/d": el mismo triple canal que la pantalla, en tres caracteres.
 *
 * Las dos condiciones son las mismas que en `estadoDeSenal` de `SeccionBrecha`:
 * `vale` es del conjunto (la señal aporta algo en esta corrida) y `hayDato` es de
 * ESTA fila. Sin la segunda, una cuenta de la que la central no dice nada se
 * imprime "no " —o sea, "está viva y reportando"— apenas otra fila tenga la
 * proyección fresca.
 */
function marcaSenal(activa: boolean, vale: boolean, hayDato = true): string {
  if (!vale || !hayDato) return "s/d";
  return activa ? "SÍ " : "no ";
}

/**
 * De dónde sale la brecha, cuenta por cuenta y con la evidencia declarada.
 *
 * Es la MISMA lógica pura que muestra `/admin/padron` (`src/lib/padron/brecha.ts`):
 * la consola y la pantalla no pueden decir dos cosas sobre el mismo archivo.
 *
 * Va como "3-B" y no como sección nueva numerada porque las secciones se citan
 * entre sí ("ver sección 8") y renumerar dejaría todas esas referencias
 * apuntando a otro lado.
 */
function seccionBrechaDetallada(informe: InformeBrecha, periodo: PeriodoAuditoria) {
  tituloClave("3-B", "De dónde sale la brecha: los tres grupos y a quién llamar");

  console.log("  LA PLANILLA ES DE DEUDAS. El que pagó no figura, así que la ausencia de un cliente");
  console.log("  NO prueba que no se le facture: lo más probable es que haya pagado. Todo lo que sigue");
  console.log("  es el TECHO de la brecha, nunca plata comprobadamente mal cobrada.\n");

  // El encabezado y la fila TOTAL salen del MISMO número (`cuentasCobradas`).
  // Con `cuentasPortal` arriba, la tabla imprimía un header de 184 sobre un
  // total de 183 en cuanto hubiera una cuenta suspendida de un cliente real: dos
  // cifras contradictorias a cuatro líneas de distancia.
  console.log(`  Las ${informe.cuentasCobradas} cuentas que cobra el portal, en tres grupos:\n`);
  console.log(`  ${"GRUPO".padEnd(42)} ${"CLIENTES".padStart(9)} ${"CUENTAS".padStart(8)} ${"POR MES".padStart(14)}`);
  console.log(`  ${linea("─", 78)}`);
  for (const grupo of informe.grupos) {
    console.log(
      `  ${recortar(tituloGrupoBrecha(grupo.clase), 42)} ${String(grupo.titulares).padStart(9)} ` +
        `${String(grupo.cuentas).padStart(8)} ${pesos(grupo.importeMensual).padStart(14)}`,
    );
  }
  console.log(`  ${linea("─", 78)}`);
  console.log(
    `  ${"TOTAL".padEnd(42)} ${"".padStart(9)} ` +
      `${String(informe.cuentasCobradas).padStart(8)} ` +
      `${pesos(informe.importeCobrado).padStart(14)}`,
  );
  if (informe.cuentasPortal !== informe.cuentasCobradas) {
    console.log(
      `  (el portal tiene ${informe.cuentasPortal} cuentas vivas: las otras ` +
        `${informe.cuentasPortal - informe.cuentasCobradas} no están ACTIVA y van en la sección 3-C)`,
    );
  }

  console.log("");
  for (const grupo of informe.grupos) {
    console.log(`  · ${tituloGrupoBrecha(grupo.clase)}: ${detalleGrupoBrecha(grupo.clase)}`);
  }

  if (informe.cuentasQueNoCuadran > 0) {
    console.log(
      `\n  Dentro del primer grupo hay ${informe.titularesQueNoCuadran} titular(es) a los que no les cuadra la ` +
        `CANTIDAD (${informe.cuentasQueNoCuadran} cuenta(s)): eso se mira en la sección 5.`,
    );
  }

  // ── Qué señales sirven HOY ──
  console.log("\n  Qué señales sirven en esta corrida:");
  console.log(
    `    1. ${NOMBRE_SENAL.ausenteEnTreinta.padEnd(24)}: la cumplen las ${informe.candidatas.length} ` +
      "de la tabla — es lo que las trajo acá. Sola no alcanza.",
  );
  console.log(
    `    2. ${NOMBRE_SENAL.softguardInactiva.padEnd(24)}: ${informe.senalSoftguard.vale ? "CUENTA" : "NO CUENTA"} — ${informe.senalSoftguard.motivo}`,
  );
  console.log(
    `    3. ${NOMBRE_SENAL.sinPagosRecientes.padEnd(24)}: ${informe.senalPagos.vale ? "CUENTA" : "NO CUENTA"} — ${informe.senalPagos.motivo}`,
  );
  console.log(
    `    (La proyección de SoftGuard se considera vencida a los ${DIAS_PROYECCION_VIGENTE} días; ` +
      `una cuenta es "sin pagos" a los ${MESES_SIN_PAGAR} meses.)`,
  );

  // ── La lista para el teléfono ──
  console.log(
    `\n  Cuentas para llamar — hasta ${pesos(informe.techoMensual)} por mes: ${informe.candidatas.length}`,
  );
  console.log("  NO hay nada que apretar acá: es una lista para levantar el teléfono, cliente por cliente.");

  if (informe.candidatas.length === 0) {
    console.log("  (ninguna: todos los clientes que se cobran tienen algún rastro en Treinta)");
    return;
  }

  console.log("");
  console.log(
    `  ${"REF".padEnd(10)} ${"TITULAR".padEnd(30)} ${"POR MES".padStart(11)}  ${"EV.".padEnd(4)} ` +
      `${"S1".padEnd(4)}${"S2".padEnd(4)}${"S3".padEnd(4)} DETALLE`,
  );
  console.log(`  ${linea("─", 118)}`);

  const linaCandidata = (c: CandidataBrecha) =>
    `  ${c.softguard_ref.padEnd(10)} ${recortar(c.titular, 30)} ${pesos(c.importeMensual).padStart(11)}  ` +
    `${GLIFO_FUERZA[distintivoFuerza(c.fuerza).icono].padEnd(4)} ` +
    `${marcaSenal(c.senales.ausenteEnTreinta, true).padEnd(4)}` +
    `${marcaSenal(c.senales.softguardInactiva, informe.senalSoftguard.vale, c.datos.softguard).padEnd(4)}` +
    `${marcaSenal(c.senales.sinPagosRecientes, informe.senalPagos.vale, c.datos.pagos).padEnd(4)}` +
    `${distintivoFuerza(c.fuerza).etiqueta}`;

  // El detalle por fila sólo se imprime si alguna de las dos señales
  // diagnosticadas aporta algo. Con las dos apagadas, repetir 52 veces "la
  // proyección está vencida" no agrega un dato: lo dice el bloque de arriba una
  // sola vez, y 150 líneas idénticas tapan la única columna que sí varía.
  const hayEvidenciaVariable = informe.senalSoftguard.vale || informe.senalPagos.vale;

  for (const candidata of informe.candidatas) {
    console.log(linaCandidata(candidata));
    console.log(
      `${" ".repeat(13)}${candidata.descripcion}` +
        `${candidata.telefono ? `  ☎ ${candidata.telefono}` : "  (sin teléfono cargado)"}` +
        `${candidata.cuentasDelTitular > 1 ? `  [${candidata.cuentasDelTitular} cuentas de este cliente]` : ""}`,
    );
    // Que la central haya dejado de listar la cuenta se dice SIEMPRE, valga o no
    // la señal: es el dato que más se parece a una baja y el único que el portal
    // no puede resolver solo.
    if (candidata.sgDejoDeListarla) {
      console.log(`${" ".repeat(13)}${candidata.detalleSoftguard}`);
    } else if (hayEvidenciaVariable) {
      console.log(`${" ".repeat(13)}${candidata.detalleSoftguard} ${candidata.detallePagos}`);
    }
  }

  console.log(
    `\n  S1 = ${NOMBRE_SENAL.ausenteEnTreinta} · S2 = ${NOMBRE_SENAL.softguardInactiva} · ` +
      `S3 = ${NOMBRE_SENAL.sinPagosRecientes}   (s/d = la señal no cuenta en esta corrida)`,
  );
  console.log(
    `  Techo de la brecha: ${pesos(informe.techoMensual)} por mes en ${informe.candidatas.length} cuenta(s) de ` +
      `${informe.clientesCandidatos} cliente(s).`,
  );
  console.log(
    `  HASTA: cada una de estas puede ser, simplemente, un cliente que pagó ${etiquetaPeriodo(periodo)}.`,
  );
}

/**
 * El reverso: cuentas que existen y que el cierre mensual NO cobra.
 *
 * `ejecutarCierreMensual` emite cuotas con `where: { estado: "ACTIVA" }`. Una
 * cuenta suspendida o en mantenimiento sigue en el padrón, se sigue monitoreando
 * y no genera un peso. Si Treinta igual le factura al titular, la plata se
 * pierde del lado contrario al que mira todo el resto del informe.
 */
function seccionSubfacturacion(informe: InformeBrecha) {
  tituloClave("3-C", "El reverso: cuentas que existen y no se cobran");
  const { subfacturacion } = informe;

  console.log("  El cierre mensual sólo emite cuota de las cuentas ACTIVA. Lo que está suspendido por");
  console.log("  deuda o parado por mantenimiento se sigue monitoreando y no factura un peso.\n");

  console.log(`  Cuentas vivas sin cobrar      : ${subfacturacion.cuentas.length}`);
  console.log(`  Del padrón real               : ${subfacturacion.cuentasDelPadron} · ${pesos(subfacturacion.importeDelPadron)} por mes sin emitir`);
  console.log(
    `  De prueba o semilla           : ${subfacturacion.cuentas.length - subfacturacion.cuentasDelPadron} · ` +
      `${pesos(subfacturacion.importeMensual - subfacturacion.importeDelPadron)} (no es plata)`,
  );
  console.log(`  Con el titular facturado en Treinta: ${subfacturacion.conTitularEnTreinta}`);
  console.log(
    `  Con Treinta facturando de MÁS      : ${subfacturacion.conTreintaDeMas}   ` +
      "(las únicas donde hay plata en juego)",
  );

  if (subfacturacion.cuentas.length === 0) {
    console.log("\n  (ninguna: todas las cuentas vivas están ACTIVA y el cierre les emite su cuota)");
    return;
  }

  console.log("");
  console.log(
    `  ${"REF".padEnd(10)} ${"TITULAR".padEnd(30)} ${"ESTADO".padEnd(18)} ${"POR MES".padStart(11)}  ${"PADRÓN".padEnd(8)} TREINTA`,
  );
  console.log(`  ${linea("─", 106)}`);
  for (const cuenta of subfacturacion.cuentas) {
    console.log(
      `  ${cuenta.softguard_ref.padEnd(10)} ${recortar(cuenta.titular, 30)} ${cuenta.estado.padEnd(18)} ` +
        `${pesos(cuenta.importeMensual).padStart(11)}  ${(cuenta.delPadron ? "real" : "prueba").padEnd(8)} ` +
        `${recortar(veredictoSubfacturacion(cuenta).titulo, 60)}`,
    );
  }

  console.log(
    "\n  Estas cuentas NO están en los tres grupos de 3-B: los grupos reparten lo que el portal COBRA.",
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
  informeBrecha: InformeBrecha;
}): string[] {
  const { periodo, abono, sueltas, padron, diferencias, decididos, brecha, informeBrecha } = datos;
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

  // ── Lo que abre la sección 3-B ──
  const sinRastro = informeBrecha.grupos.find((g) => g.clase === "SIN_RASTRO");
  if (sinRastro && sinRastro.cuentas > 0) {
    preguntas.push(
      `Sección 3-B: ${sinRastro.cuentas} cuenta(s) de ${sinRastro.titulares} cliente(s) ` +
        `(${pesos(informeBrecha.techoMensual)} por mes) no tienen NINGÚN rastro en la planilla. ` +
        "Es el techo de la brecha: ¿cuántos de esos ya pagaron el mes?",
    );
  }

  if (!informeBrecha.senalSoftguard.vale) {
    preguntas.push(
      `La señal de SoftGuard no se puede usar: ${informeBrecha.senalSoftguard.motivo} ` +
        "Con el sync al día, cada cuenta caída en la central sube de una a dos señales.",
    );
  }

  if (!informeBrecha.senalPagos.vale) {
    preguntas.push(
      `La señal de pagos tampoco discrimina: ${informeBrecha.senalPagos.motivo}`,
    );
  }

  const { subfacturacion } = informeBrecha;
  if (subfacturacion.cuentasDelPadron > 0) {
    preguntas.push(
      `Sección 3-C: ${subfacturacion.cuentasDelPadron} cuenta(s) del padrón real no están ACTIVA, así que el ` +
        `cierre no les emite cuota (${pesos(subfacturacion.importeDelPadron)} por mes). ¿Siguen sin cobrarse a propósito?`,
    );
  }
  // La pregunta se dispara con `conTreintaDeMas` y NO con `conTitularEnTreinta`,
  // y la diferencia es cara: que el titular figure en Treinta prueba que Treinta
  // le factura AL CLIENTE, nunca que le facture ESA cuenta —la planilla dice
  // cuántas, jamás cuáles—. Con el contador viejo, un cliente de 9 cuentas al que
  // Treinta le factura 7 generaba una acción para re-emitirle la cuota de una
  // cuenta suspendida por deuda sobre una pérdida que no existe.
  if (subfacturacion.conTreintaDeMas > 0) {
    const refs = subfacturacion.cuentas
      .filter((c) => c.treintaFacturaDeMas > 0)
      .map((c) => `${c.softguard_ref} (+${c.treintaFacturaDeMas})`)
      .join(", ");
    preguntas.push(
      `Hay ${subfacturacion.conTreintaDeMas} cuenta(s) sin cobrar (${refs}) cuyo titular tiene en Treinta MÁS ` +
        "cuentas facturadas que las que el portal le cobra: o se les vuelve a emitir la cuota, o se deja de " +
        "facturar esa cantidad en Treinta.",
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
//
// La escritura vive en `src/lib/padron/persistencia.ts`
// (`guardarImportacion`): la comparte con la pantalla `/admin/padron`. Las
// reglas que se comparten son las que no se pueden repetir de memoria sin
// equivocarse —la identidad por (hash, período), el borrado y reescritura de las
// filas, y sobre todo el "nunca pisar una decisión"—, y una segunda copia es una
// segunda oportunidad de perder trabajo humano.

function seccionAplicado(resultado: ResultadoImportacion, importadoPor: string) {
  const fila = (etiqueta: string, valor: string) => console.log(`  ${etiqueta.padEnd(32)}: ${valor}`);

  console.log(`\n${linea("═")}`);
  console.log("  PERSISTENCIA — qué se escribió");
  console.log(linea("═"));
  fila("Importación", resultado.importacionId);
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

  const consolidado: ConsolidadoLeido = leerConsolidado(readFileSync(ruta));
  const { hoja, filas, descartadas } = consolidado;

  // Sin `--periodo`, se audita el mes más reciente que aparece en el archivo.
  // Es file-driven a propósito: correr el mismo export dos meses después tiene
  // que dar el mismo informe, cosa que no pasaría si se usara la fecha de hoy.
  const periodo = argPeriodo() ?? periodoMasReciente(filas);
  if (!periodo) {
    console.error("❌ El consolidado no tiene ninguna fila de venta.");
    process.exit(1);
  }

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
  const padron = await cargarPadron(alPeriodo);
  const emitido = await cargarCuotasEmitidas(periodo);

  // Las decisiones se leen ANTES de matchear. No es un detalle de orden: el
  // matcher es quien reparte los titulares y necesita saber cuáles ya se llevó
  // una decisión y cuáles quedaron libres porque el contacto que los tenía fue
  // descartado. Aplicarlas sólo al final dejaba ese reparto congelado.
  const guardadas: DecisionesGuardadas = await cargarDecisiones(padron.todos);

  // `propuestasCrudas` es lo que el matcher propone MIRANDO SÓLO LOS NOMBRES.
  // Es lo que se persiste, porque es la propuesta cuya trazabilidad interesa.
  // El informe, en cambio, se arma con las decisiones ya aplicadas encima.
  // Las tres llamadas —reservar, proponer, aplicar— viven juntas en `conciliar`
  // porque el orden importa y la pantalla tiene que correr exactamente el mismo.
  const { propuestasCrudas, propuestas } = conciliar(contactos, padron.todos, guardadas.decisiones);
  const resumenDecisiones = resumirDecisiones(propuestas, guardadas.decisiones);

  const brecha = reconciliarBrecha(padron.titulares, propuestas);
  const sueltos = titularesSinVinculo(padron.titulares, propuestas);
  const diferencias = diferenciasPorTitular(propuestas);
  const decididos = decididosSinTitular(propuestas, guardadas.decisiones);
  const importeTreinta = contactos.reduce((a, c) => a + c.importe, 0);

  // La brecha detallada corre la MISMA lógica pura que `/admin/padron`, sobre los
  // mismos importes que acaba de sumar `cargarPadron`. `alPeriodo` resuelve la
  // plata; `new Date()` decide si la proyección de SoftGuard todavía sirve como
  // prueba — son dos preguntas distintas y usan dos fechas distintas a propósito.
  const informeBrecha = await cargarInformeBrecha({
    perfiles: padron.perfiles,
    titulares: padron.todos,
    propuestas,
    al: alPeriodo,
    ahora: new Date(),
    importes: padron.importePorCuenta,
  });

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
  seccionBrechaDetallada(informeBrecha, periodo);
  seccionSubfacturacion(informeBrecha);
  seccionMatcheo(propuestas, guardadas, resumenDecisiones);
  seccionDiferencias(diferencias);
  seccionAmbiguos(propuestas);
  seccionSinVinculo(propuestas, new Map(contactos.map((c) => [c.contacto, c.filas])), decididos);
  seccionTitularesSinContacto(padron, sueltos);
  seccionPreguntas(
    preguntasParaRami({ periodo, abono, sueltas, padron, diferencias, decididos, brecha, informeBrecha }),
  );

  if (modoAplicar) {
    const resultado = await guardarImportacion(prisma, {
      hash: consolidado.hash,
      archivoNombre: basename(ruta),
      periodo,
      filas,
      filasAbono: abono.length,
      contactos,
      propuestas: propuestasCrudas,
      autor: { id: AUTOR_ID, nombre: AUTOR_NOMBRE, etiqueta: importadoPor },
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
