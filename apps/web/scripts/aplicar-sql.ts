/**
 * Aplica archivos SQL manuales (aditivos idempotentes) contra Supabase.
 *
 * Uso: npx tsx --env-file=.env.local scripts/aplicar-sql.ts prisma/sql-manual/<archivo>.sql [...]
 *      npm run db:sql -- prisma/sql-manual/<archivo>.sql
 *
 * Ver prisma/sql-manual/README.md para el procedimiento completo
 * (convenciones de idempotencia y verificación de drift post-aplicación).
 */
import { readFileSync } from "fs";
import { isAbsolute, join } from "path";
import postgres from "postgres";

// URL directa (no Supavisor) para DDL
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL_UNPOOLED / DATABASE_URL no encontrada en .env.local");
  process.exit(1);
}

const archivos = process.argv.slice(2);
if (archivos.length === 0) {
  console.error(
    "Uso: npx tsx --env-file=.env.local scripts/aplicar-sql.ts <archivo.sql> [<archivo.sql> ...]"
  );
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });

async function main() {
  console.log("── Aplicando SQL manual ─────────────────────────────────────\n");

  try {
    for (const archivo of archivos) {
      const ruta = isAbsolute(archivo) ? archivo : join(process.cwd(), archivo);
      const query = readFileSync(ruta, "utf8");
      try {
        await sql.unsafe(query);
        console.log(`  ✓ ${archivo}`);
      } catch (e: unknown) {
        const err = e as { message?: string };
        console.error(`  ✗ ${archivo}:`, err.message ?? e);
        process.exit(1);
      }
    }
  } finally {
    await sql.end();
  }

  console.log("\n── Listo ────────────────────────────────────────────────────");
}

main();
