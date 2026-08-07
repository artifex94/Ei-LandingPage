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
 *
 * ES SÓLO LECTURA. No existe `--aplicar` ni ninguna otra bandera de escritura:
 * este script no crea, no modifica y no da de baja nada. Toda decisión sobre el
 * padrón la toma un humano en la pantalla de la Fase 2; acá sólo se expone la
 * brecha entre los dos sistemas.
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

import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { prisma } from "@/lib/prisma/client";
import { tarifaEstandarVigente } from "@/lib/servicios/catalogo";
import {
  agruparPorContacto,
  filasDeAbono,
  filasNoAbono,
  parsearConsolidado,
  type FilaTreinta,
  type PeriodoAuditoria,
} from "@/lib/padron/parseo-treinta";
import { proponerVinculos } from "@/lib/padron/matcheo";
import type { PropuestaVinculo, TitularBase } from "@/lib/padron/tipos";

const XLSX_POR_DEFECTO =
  "/mnt/c/Users/rami_/Downloads/61656331-3066-5433-b565-636139623139-070826155736.xlsx";

/** Prefijos de refs que no son clientes reales sino cuentas de prueba/demo. */
const PREFIJOS_PRUEBA = ["TST-", "DEMO-"];

// ── Argumentos ───────────────────────────────────────────────────────────────

function argTexto(nombre: string): string | null {
  const arg = process.argv.find((a) => a.startsWith(`--${nombre}=`));
  return arg ? arg.slice(nombre.length + 3) : null;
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

// ── Lectura del archivo ──────────────────────────────────────────────────────

/**
 * Elige la hoja del consolidado por CONTENIDO, no por nombre ni por posición:
 * la primera cuyo encabezado tenga Contacto, Producto, Cant. y Total. La hoja
 * "Deudas" no tiene Producto ni Cant., así que queda descartada sola.
 */
function leerConsolidado(ruta: string): { hoja: string; filas: FilaTreinta[] } {
  const libro = XLSX.read(readFileSync(ruta), { type: "buffer" });
  const errores: string[] = [];

  for (const hoja of libro.SheetNames) {
    const matriz = XLSX.utils.sheet_to_json<unknown[]>(libro.Sheets[hoja], {
      header: 1,
      raw: true,
      blankrows: true,
    });
    try {
      return { hoja, filas: parsearConsolidado(matriz) };
    } catch (err) {
      errores.push(`  · ${hoja}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`Ninguna hoja del archivo es un consolidado de Treinta.\n${errores.join("\n")}`);
}

// ── Padrón del portal ────────────────────────────────────────────────────────

interface PadronPortal {
  titulares: TitularBase[];
  totalCuentas: number;
  porEstado: Map<string, number>;
  importeMensual: number;
  /** Importe mensual por titular, para el listado de los que no están en Treinta. */
  importePorTitular: Map<string, number>;
  esPrueba: Set<string>;
  cuentasSinPrecioPropio: number;
}

async function cargarPadron(tarifaEstandar: number): Promise<PadronPortal> {
  const perfiles = await prisma.perfil.findMany({
    where: { rol: "CLIENTE", cuentas: { some: { estado: { not: "BAJA_DEFINITIVA" } } } },
    select: {
      id: true,
      nombre: true,
      telefono: true,
      cuentas: {
        where: { estado: { not: "BAJA_DEFINITIVA" } },
        select: { softguard_ref: true, estado: true, costo_mensual: true },
        orderBy: { softguard_ref: "asc" },
      },
    },
    orderBy: { nombre: "asc" },
  });

  const titulares: TitularBase[] = [];
  const porEstado = new Map<string, number>();
  const importePorTitular = new Map<string, number>();
  const esPrueba = new Set<string>();
  let totalCuentas = 0;
  let importeMensual = 0;
  let cuentasSinPrecioPropio = 0;

  for (const perfil of perfiles) {
    const refs = perfil.cuentas.map((c) => c.softguard_ref);
    let importe = 0;

    for (const cuenta of perfil.cuentas) {
      porEstado.set(cuenta.estado, (porEstado.get(cuenta.estado) ?? 0) + 1);
      // Prisma Decimal → number explícito.
      if (cuenta.costo_mensual === null) cuentasSinPrecioPropio++;
      importe += cuenta.costo_mensual === null ? tarifaEstandar : Number(cuenta.costo_mensual);
    }

    totalCuentas += perfil.cuentas.length;
    importeMensual += importe;
    importePorTitular.set(perfil.id, importe);
    if (refs.some((r) => PREFIJOS_PRUEBA.some((p) => r.startsWith(p)))) esPrueba.add(perfil.id);

    titulares.push({
      perfil_id: perfil.id,
      nombre: perfil.nombre,
      telefono: perfil.telefono,
      refs,
      cuentas: perfil.cuentas.length,
    });
  }

  return {
    titulares,
    totalCuentas,
    porEstado,
    importeMensual,
    importePorTitular,
    esPrueba,
    cuentasSinPrecioPropio,
  };
}

// ── Secciones del informe ────────────────────────────────────────────────────

function seccionArchivo(
  ruta: string,
  hoja: string,
  filas: FilaTreinta[],
  periodo: PeriodoAuditoria,
  abono: FilaTreinta[],
  sueltas: FilaTreinta[],
  contactos: { cuentas: number; importe: number }[],
) {
  titulo(1, `Resumen del archivo — ${etiquetaPeriodo(periodo)}`);
  console.log(`  Archivo               : ${ruta}`);
  console.log(`  Hoja                  : ${hoja}`);
  console.log(`  Filas con datos       : ${filas.length}  (todos los períodos)`);
  console.log(`  Filas del período     : ${abono.length + sueltas.length}`);
  console.log(`  Filas de abono        : ${abono.length}`);
  console.log(`  Contactos con abono   : ${contactos.length}`);
  console.log(`  Cuentas facturadas    : ${contactos.reduce((a, c) => a + c.cuentas, 0)}`);
  console.log(`  Importe facturado     : ${pesos(contactos.reduce((a, c) => a + c.importe, 0))}`);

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

function seccionBase(padron: PadronPortal, tarifaEstandar: number) {
  titulo(2, "Resumen de la base del portal");
  console.log(`  Titulares CLIENTE con cuentas : ${padron.titulares.length}`);
  console.log(`  Cuentas no dadas de baja      : ${padron.totalCuentas}`);
  for (const [estado, cantidad] of [...padron.porEstado.entries()].sort()) {
    console.log(`    · ${estado.padEnd(26)}: ${cantidad}`);
  }
  console.log(`  Importe mensual del padrón    : ${pesos(padron.importeMensual)}`);
  console.log(
    `  Cuentas sin precio propio     : ${padron.cuentasSinPrecioPropio} (se les imputa la tarifa estándar ${pesos(tarifaEstandar)})`,
  );
}

function seccionBrecha(padron: PadronPortal, cuentasTreinta: number, importeTreinta: number) {
  titulo(3, "La brecha: portal vs Treinta");
  const deltaCuentas = padron.totalCuentas - cuentasTreinta;
  const deltaPesos = padron.importeMensual - importeTreinta;

  console.log(`  ${"".padEnd(34)} ${"CUENTAS".padStart(9)} ${"POR MES".padStart(15)}`);
  console.log(`  ${linea("─", 60)}`);
  console.log(
    `  ${"Portal (cuentas no dadas de baja)".padEnd(34)} ${String(padron.totalCuentas).padStart(9)} ${pesos(padron.importeMensual).padStart(15)}`,
  );
  console.log(
    `  ${"Treinta (abono del período)".padEnd(34)} ${String(cuentasTreinta).padStart(9)} ${pesos(importeTreinta).padStart(15)}`,
  );
  console.log(`  ${linea("─", 60)}`);
  console.log(
    `  ${"Diferencia".padEnd(34)} ${conSigno(deltaCuentas).padStart(9)} ${`${deltaPesos >= 0 ? "+" : "-"}${pesos(Math.abs(deltaPesos))}`.padStart(15)}`,
  );
  console.log(
    "\n  Positivo = el portal tiene más de lo que Treinta factura. La diferencia en pesos mezcla" +
      "\n  dos causas distintas (cuentas de más y precio unitario distinto) y no se puede leer sola.",
  );
}

function seccionMatcheo(propuestas: PropuestaVinculo[]) {
  titulo(4, "Matcheo por nivel de confianza");
  const orden = ["ALTA", "MEDIA_CONFIRMADA", "MEDIA", "BAJA", "SIN_CANDIDATO"] as const;
  const glosa: Record<(typeof orden)[number], string> = {
    ALTA: "código de abonado o nombre idéntico — aplicable sin preguntar",
    MEDIA_CONFIRMADA: "parecido fuerte + misma cantidad de cuentas",
    MEDIA: "hay candidatos, decide un humano",
    BAJA: "parecido flojo, decide un humano",
    SIN_CANDIDATO: "no se parece a nadie del portal",
  };

  for (const nivel of orden) {
    const cuantos = propuestas.filter((p) => p.confianza === nivel).length;
    console.log(`  ${nivel.padEnd(18)}: ${String(cuantos).padStart(3)}   ${glosa[nivel]}`);
  }
  console.log(`  ${"TOTAL".padEnd(18)}: ${String(propuestas.length).padStart(3)}`);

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

function seccionDiferencias(propuestas: PropuestaVinculo[]) {
  titulo(5, "Diferencias de cantidad en los vínculos firmes");
  const firmes = propuestas
    .filter((p) => (p.confianza === "ALTA" || p.confianza === "MEDIA_CONFIRMADA") && (p.discrepancia ?? 0) !== 0)
    .sort((a, b) => Math.abs(b.discrepancia ?? 0) - Math.abs(a.discrepancia ?? 0));

  if (firmes.length === 0) {
    console.log("  Ninguna: en todos los vínculos firmes coincide la cantidad de cuentas.");
    return;
  }

  console.log(`  ${"CONTACTO (Treinta)".padEnd(34)} ${"TITULAR (portal)".padEnd(34)} ${"EXCEL".padStart(6)} ${"BASE".padStart(6)} ${"Δ".padStart(5)}`);
  console.log(`  ${linea("─", 90)}`);
  for (const p of firmes) {
    console.log(
      `  ${recortar(p.contacto, 34)} ${recortar(p.elegido?.nombre ?? "", 34)} ` +
        `${String(p.cuentas_en_excel).padStart(6)} ${String(p.elegido?.cuentas_en_base ?? 0).padStart(6)} ${conSigno(p.discrepancia ?? 0).padStart(5)}`,
    );
  }
  console.log(
    `\n  Δ negativo = Treinta factura menos cuentas de las que el portal tiene activas.` +
      `\n  Total de cuentas en juego: ${firmes.reduce((a, p) => a + Math.abs(p.discrepancia ?? 0), 0)}.`,
  );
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

function seccionSinCandidato(propuestas: PropuestaVinculo[], filasPorContacto: Map<string, number[]>) {
  titulo(7, "Contactos de Treinta sin candidato en el portal");
  const huerfanos = propuestas.filter((p) => p.confianza === "SIN_CANDIDATO");

  if (huerfanos.length === 0) {
    console.log("  Ninguno: todos los contactos tienen al menos un candidato.");
    return;
  }

  console.log("  Candidatos a ALTA en el portal — confirmar con Rami antes de crear nada.\n");
  console.log(`  ${"CONTACTO".padEnd(44)} ${"CUENTAS".padStart(8)} ${"IMPORTE".padStart(13)}  FILAS`);
  console.log(`  ${linea("─", 90)}`);
  for (const p of huerfanos) {
    console.log(
      `  ${recortar(p.contacto, 44)} ${String(p.cuentas_en_excel).padStart(8)} ${pesos(p.importe_en_excel).padStart(13)}  ${(filasPorContacto.get(p.contacto) ?? []).join(", ")}`,
    );
  }
  console.log(
    `\n  Subtotal: ${huerfanos.reduce((a, p) => a + p.cuentas_en_excel, 0)} cuenta(s), ` +
      `${pesos(huerfanos.reduce((a, p) => a + p.importe_en_excel, 0))} por mes.`,
  );
}

function seccionTitularesSinContacto(padron: PadronPortal, propuestas: PropuestaVinculo[]) {
  titulo(8, "Titulares del portal sin contacto en Treinta");
  const vinculados = new Set(propuestas.map((p) => p.elegido?.perfil_id).filter(Boolean) as string[]);
  const sueltos = padron.titulares.filter((t) => !vinculados.has(t.perfil_id));
  const reales = sueltos.filter((t) => !padron.esPrueba.has(t.perfil_id));
  const prueba = sueltos.filter((t) => padron.esPrueba.has(t.perfil_id));

  const imprimir = (lista: TitularBase[]) => {
    console.log(`  ${"TITULAR".padEnd(36)} ${"CTA".padStart(4)} ${"MENSUAL".padStart(12)}  REFS`);
    console.log(`  ${linea("─", 96)}`);
    for (const t of lista) {
      console.log(
        `  ${recortar(t.nombre, 36)} ${String(t.cuentas).padStart(4)} ` +
          `${pesos(padron.importePorTitular.get(t.perfil_id) ?? 0).padStart(12)}  ${recortar(t.refs.join(" "), 40)}`,
      );
    }
  };

  console.log(`  Clientes reales sin contacto en Treinta: ${reales.length}`);
  console.log("  (o Treinta no les factura, o el vínculo quedó en la sección 6 esperando decisión)\n");
  if (reales.length > 0) imprimir(reales);
  console.log(
    `\n  Subtotal: ${reales.reduce((a, t) => a + t.cuentas, 0)} cuenta(s), ` +
      `${pesos(reales.reduce((a, t) => a + (padron.importePorTitular.get(t.perfil_id) ?? 0), 0))} por mes.`,
  );

  console.log(`\n  Cuentas de prueba / demo (refs ${PREFIJOS_PRUEBA.join(", ")}): ${prueba.length}`);
  if (prueba.length > 0) {
    console.log("  No son clientes: no deberían estar en Treinta ni contar en la brecha.\n");
    imprimir(prueba);
  }
}

const PREGUNTAS_PARA_RAMI = [
  "Exportar el listado de Contactos/Clientes de Treinta — sin eso no se da de baja nada.",
  '¿SmartPanics se carga en Treinta como producto aparte o dentro de "Agosto"? (Si fuera adentro, el unitario sería >$20.000 y no lo es en ninguna de las 104 filas.)',
  "Los 4 acuerdos particulares de la base ($22.000, $9.500, $7.400, $5.800) salieron a $20.000 en Treinta: ¿siguen vigentes esos precios o el portal cobra mal?",
  '"Carga de chip" y "Agroinsumos Victoria": ¿ventas sueltas, no abono? ¿"Ezequiel" no es cliente de alarmas?',
  'César Díaz: la base tiene 9 cuentas, Treinta factura 7. ¿Cuáles sobran? (Hay dos "Cesar Diaz Chacra" y dos "Division Ruedas Nogoya" con refs distintas.)',
  '¿Las cuentas SUSPENDIDA_PAGO / EN_MANTENIMIENTO cuentan como "existe" al comparar?',
  "¿Los 3 clientes de prueba (TST-003, TST-004, DEMO-9999) se dan de baja ya?",
  "¿Alineamos los 184 costo_mensual = 15000 (que hoy cobran $20.000 por la contratación) o los dejamos como override legacy documentado?",
];

function seccionPreguntas() {
  titulo(9, "Preguntas abiertas para Rami");
  PREGUNTAS_PARA_RAMI.forEach((pregunta, i) => {
    console.log(`  ${String(i + 1).padStart(2)}. ${pregunta}`);
  });
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const ruta = argTexto("xlsx") ?? XLSX_POR_DEFECTO;

  const { hoja, filas } = leerConsolidado(ruta);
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
  const sueltas = filasNoAbono(filas, periodo);
  const contactos = agruparPorContacto(filas, periodo);

  const tarifaEstandar = await tarifaEstandarVigente(new Date());
  const padron = await cargarPadron(tarifaEstandar);
  const propuestas = proponerVinculos(contactos, padron.titulares);

  const cuentasTreinta = contactos.reduce((a, c) => a + c.cuentas, 0);
  const importeTreinta = contactos.reduce((a, c) => a + c.importe, 0);

  console.log(`\n${linea("═")}`);
  console.log("  AUDITORÍA DEL PADRÓN — Treinta vs portal");
  console.log(linea("═"));
  console.log(`  Modo    : SÓLO LECTURA (no se escribe una sola fila)`);
  console.log(`  Período : ${etiquetaPeriodo(periodo)}`);

  seccionArchivo(ruta, hoja, filas, periodo, abono, sueltas, contactos);
  seccionBase(padron, tarifaEstandar);
  seccionBrecha(padron, cuentasTreinta, importeTreinta);
  seccionMatcheo(propuestas);
  seccionDiferencias(propuestas);
  seccionAmbiguos(propuestas);
  seccionSinCandidato(propuestas, new Map(contactos.map((c) => [c.contacto, c.filas])));
  seccionTitularesSinContacto(padron, propuestas);
  seccionPreguntas();

  console.log(`\n${linea("═")}`);
  console.log("  Informe de sólo lectura: no se modificó nada en la base ni en Treinta.");
  console.log(`${linea("═")}\n`);

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("Error fatal:", err instanceof Error ? err.message : err);
  await prisma.$disconnect();
  process.exit(1);
});
