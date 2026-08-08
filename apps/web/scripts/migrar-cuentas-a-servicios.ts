/**
 * migrar-cuentas-a-servicios.ts
 * ------------------------------
 * Pasa el abono de las cuentas del modelo viejo (`Cuenta.costo_mensual`) al
 * catálogo, creando una contratación de ABONO_BASE por cuenta ACTIVA.
 *
 * Uso:
 *   npx tsx --env-file=.env.local scripts/migrar-cuentas-a-servicios.ts
 *       → DRY RUN: imprime el informe completo y no escribe NADA.
 *
 *   npx tsx --env-file=.env.local scripts/migrar-cuentas-a-servicios.ts --aplicar
 *       → aplica los cambios en una transacción.
 *
 *   ... --desde=2026-10-01
 *       → fecha desde la que rigen las contrataciones (default: el 1° del mes
 *         que viene).
 *
 * CUÁNDO SE VE EL EFECTO
 * Ninguna cuenta cambia de importe al correr esto. Las contrataciones nacen con
 * `vigente_desde` en el futuro y el importe se recalcula recién en el CIERRE
 * MENSUAL siguiente (src/lib/cron/cierre-mensual.ts), que es cuando se crean
 * los pagos del período. Los pagos ya emitidos no se tocan.
 *
 * QUÉ PRECIO LLEVA CADA CUENTA
 * La decisión vive en `planificarMigracion` (src/lib/servicios/migracion.ts),
 * que es pura y está testeada; este script sólo la ejecuta e imprime. En
 * criollo: quien pagaba la tarifa vieja (o no tenía precio propio) pasa a
 * seguir el precio de lista del catálogo; quien tenía un acuerdo particular se
 * lo lleva pactado y no cambia de importe.
 *
 * QUÉ **NO** HACE
 * No toca `Cuenta.costo_mensual`. Queda como override legacy de menor
 * precedencia —`conceptosDeCuenta` deja de mirarlo recién cuando la cuenta
 * tiene su ABONO_BASE contratado— y eso hace la migración REVERSIBLE: borrando
 * las contrataciones creadas (origen MIGRACION) todo vuelve a facturar como
 * antes, sin restaurar nada.
 *
 * IDEMPOTENCIA
 * Una cuenta que ya tiene contratación de ABONO_BASE se saltea y se informa
 * como omitida. Correrlo dos veces no duplica nada. La escritura va toda en UNA
 * transacción: si algo falla, no queda a medio aplicar y se puede reintentar.
 */

import { prisma } from "@/lib/prisma/client";
import { cargarCatalogo, tarifaEstandarVigente } from "@/lib/servicios/catalogo";
import { precioVigente } from "@/lib/tarifario";
import {
  planificarMigracion,
  TARIFA_VIEJA_PESOS,
  type CuentaMigrable,
  type FilaMigracion,
} from "@/lib/servicios/migracion";
import { parsearFechaISO, proximoInicioDeMes } from "@/lib/constants/servicios";

const CODIGO_ABONO_BASE = "ABONO_BASE";

/** Autor de las filas de auditoría: no hay un admin detrás de una migración. */
const AUTOR_ID = "system";
const AUTOR_NOMBRE = "Migración de tarifas";

// ── Argumentos ───────────────────────────────────────────────────────────────

const APLICAR = process.argv.includes("--aplicar");

function argDesde(): Date | null {
  const arg = process.argv.find((a) => a.startsWith("--desde="));
  if (!arg) return proximoInicioDeMes();
  return parsearFechaISO(arg.slice("--desde=".length));
}

// ── Formato ──────────────────────────────────────────────────────────────────

const pesos = (n: number) => `$${n.toLocaleString("es-AR")}`;
const linea = (char = "─", largo = 78) => char.repeat(largo);

function recortar(texto: string, largo: number): string {
  return texto.length <= largo ? texto.padEnd(largo) : `${texto.slice(0, largo - 1)}…`;
}

function imprimirFila(fila: FilaMigracion) {
  const quien = recortar(`${fila.titular} — ${fila.descripcion}`, 44);
  const antes = pesos(fila.importeAntes).padStart(11);
  const despues = pesos(fila.importeDespues).padStart(11);

  const notas: string[] = [];
  if (fila.omitida) notas.push("ya migrada, se saltea");
  else if (fila.preservaAcuerdo) notas.push("preserva acuerdo");
  else if (fila.importeDespues > fila.importeAntes) notas.push("sube");
  if (fila.costoMensual === null) notas.push("sin precio propio");

  console.log(`  ${quien} ${antes} → ${despues}  ${notas.join(", ")}`);
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const desde = argDesde();
  if (!desde) {
    console.error("❌ --desde tiene que ser una fecha YYYY-MM-DD válida.");
    process.exit(1);
  }

  const hoy = new Date();
  const catalogo = await cargarCatalogo();
  const abonoBase = catalogo.get(CODIGO_ABONO_BASE);

  if (!abonoBase?.id) {
    console.error(
      `❌ No existe el servicio ${CODIGO_ABONO_BASE} en el catálogo.\n` +
        "   Aplicá primero prisma/sql-manual/2026-08-07_servicios-seed.sql.",
    );
    process.exit(1);
  }

  const abonoBaseId = abonoBase.id;
  const precioAbonoBase = precioVigente(abonoBase.precios, desde);
  if (precioAbonoBase === null) {
    console.error(
      `❌ ${CODIGO_ABONO_BASE} no tiene precio de lista vigente al ${desde.toISOString().slice(0, 10)}.\n` +
        "   Sin precio, las cuentas migradas quedarían en $0. Cargá el escalón desde /admin/servicios.",
    );
    process.exit(1);
  }

  // La tarifa efectiva de HOY es el "antes" honesto: es lo que paga ahora mismo
  // una cuenta sin precio propio.
  const tarifaEstandarActual = await tarifaEstandarVigente(hoy, catalogo);

  const cuentas = await prisma.cuenta.findMany({
    where: { estado: "ACTIVA" },
    select: {
      id: true,
      descripcion: true,
      costo_mensual: true,
      perfil: { select: { nombre: true } },
      servicios: {
        where: { servicio_id: abonoBaseId, estado: { not: "CANCELADA" } },
        select: { id: true },
      },
    },
    orderBy: [{ perfil: { nombre: "asc" } }, { descripcion: "asc" }],
  });

  const migrables: CuentaMigrable[] = cuentas.map((c) => ({
    id: c.id,
    descripcion: c.descripcion,
    titular: c.perfil.nombre,
    costoMensual: c.costo_mensual === null ? null : Number(c.costo_mensual),
    yaTieneAbono: c.servicios.length > 0,
  }));

  const plan = planificarMigracion({
    cuentas: migrables,
    tarifaEstandarActual,
    precioAbonoBase,
  });

  // ── Informe ────────────────────────────────────────────────────────────────
  console.log(`\n${linea("═")}`);
  console.log("  MIGRACIÓN DE TARIFAS AL CATÁLOGO");
  console.log(linea("═"));
  console.log(`  Modo                : ${APLICAR ? "APLICAR (escribe)" : "DRY RUN (no escribe nada)"}`);
  console.log(`  Contrataciones desde: ${desde.toISOString().slice(0, 10)}`);
  console.log(`  Tarifa estándar hoy : ${pesos(tarifaEstandarActual)}  (lo que paga hoy una cuenta sin precio propio)`);
  console.log(`  Abono base (lista)  : ${pesos(precioAbonoBase)}  (precio del catálogo a esa fecha)`);
  console.log(`  Corte "tarifa vieja": ${pesos(TARIFA_VIEJA_PESOS)}  (por debajo o encima = acuerdo particular)`);
  console.log(`  Cuentas ACTIVAS     : ${plan.filas.length}\n`);

  if (plan.filas.length === 0) {
    console.log("  No hay cuentas activas para migrar.\n");
    await prisma.$disconnect();
    return;
  }

  console.log(`  ${"CUENTA".padEnd(44)} ${"ANTES".padStart(11)}   ${"DESPUÉS".padStart(11)}`);
  console.log(`  ${linea("─", 74)}`);
  for (const fila of plan.filas) imprimirFila(fila);

  const diferencia = plan.totalDespues - plan.totalAntes;
  console.log(`\n${linea("═")}`);
  console.log("  RESUMEN");
  console.log(linea("═"));
  console.log(`  Cuentas a migrar        : ${plan.aMigrar.length}`);
  console.log(`  Ya migradas (omitidas)  : ${plan.omitidas.length}`);
  console.log(`  Suben de precio         : ${plan.suben}`);
  console.log(`  Bajan de precio         : ${plan.bajan}`);
  console.log(`  Sin cambio              : ${plan.sinCambio} (${plan.conAcuerdoPreservado} preservan acuerdo particular)`);
  console.log(`  Mensual antes           : ${pesos(plan.totalAntes)}`);
  console.log(`  Mensual después         : ${pesos(plan.totalDespues)}`);
  console.log(`  Diferencia              : ${diferencia >= 0 ? "+" : ""}${pesos(diferencia)}`);
  console.log(
    `\n  El importe recién cambia en el cierre mensual del ${desde.toISOString().slice(0, 10)}.` +
      "\n  Los pagos ya emitidos no se tocan.",
  );

  if (!APLICAR) {
    console.log(`\n  ⚠ DRY RUN — no se escribió nada.`);
    console.log(`  Para aplicar: npx tsx --env-file=.env.local scripts/migrar-cuentas-a-servicios.ts --aplicar\n`);
    await prisma.$disconnect();
    return;
  }

  if (plan.aMigrar.length === 0) {
    console.log("\n  Nada para aplicar: todas las cuentas ya están migradas.\n");
    await prisma.$disconnect();
    return;
  }

  // ── Aplicar ────────────────────────────────────────────────────────────────
  // Todo en UNA transacción. Sin savepoints no se puede reintentar fila por
  // fila dentro de la misma tx, y a medio aplicar es peor que no aplicar: si
  // algo choca (una contratación creada a mano entre el plan y la escritura),
  // no queda nada escrito y se vuelve a correr, que es idempotente.
  console.log(`\n  Aplicando ${plan.aMigrar.length} contrataciones…`);

  await prisma.$transaction(async (tx) => {
    await tx.cuentaServicio.createMany({
      data: plan.aMigrar.map((fila) => ({
        cuenta_id: fila.cuentaId,
        servicio_id: abonoBaseId,
        cantidad: 1,
        precio_pactado: fila.precioPactado,
        estado: "ACTIVA" as const,
        origen: "MIGRACION" as const,
        vigente_desde: desde,
        notas: fila.preservaAcuerdo
          ? `Migración de tarifas: se preserva el acuerdo de ${pesos(fila.importeAntes)}.`
          : "Migración de tarifas: pasa a seguir el precio de lista del abono base.",
      })),
    });

    await tx.auditLog.createMany({
      data: plan.aMigrar.map((fila) => ({
        admin_id: AUTOR_ID,
        admin_nombre: AUTOR_NOMBRE,
        accion: "CONTRATACION_MIGRADA",
        entidad: "cuenta",
        entidad_id: fila.cuentaId,
        detalle: JSON.stringify({
          servicio: CODIGO_ABONO_BASE,
          costo_mensual_legacy: fila.costoMensual,
          precio_pactado: fila.precioPactado,
          importe_antes: fila.importeAntes,
          importe_despues: fila.importeDespues,
          preserva_acuerdo: fila.preservaAcuerdo,
          vigente_desde: desde.toISOString().slice(0, 10),
        }),
        state_transition: JSON.stringify({
          prior_state: `LEGACY_${fila.importeAntes}`,
          new_state: `ABONO_BASE_${fila.importeDespues}`,
        }),
        justification: "Migración del abono al catálogo de servicios",
      })),
    });
  });

  console.log(`  ✓ ${plan.aMigrar.length} contrataciones creadas con origen MIGRACION.`);
  console.log(`  ✓ ${plan.aMigrar.length} registros de auditoría.`);
  console.log(
    `\n  Para revertir: borrar las CuentaServicio de ABONO_BASE con origen MIGRACION.` +
      `\n  \`Cuenta.costo_mensual\` quedó intacto, así que el cobro vuelve solo al camino viejo.\n`,
  );

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error("Error fatal:", err);
  await prisma.$disconnect();
  process.exit(1);
});
