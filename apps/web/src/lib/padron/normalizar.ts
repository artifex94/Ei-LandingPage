/**
 * Normalización de nombres para la auditoría del padrón.
 *
 * El problema concreto: el mismo cliente se llama distinto en cada sistema.
 * En Treinta figura "Leiza Juan Alberto" y en el portal "Juan Alberto Leiza";
 * "Centro de Empleados de Comercio" contra "C.e.c."; "Conrado Balllestena"
 * (con triple L, tipeado a mano) contra "Ballestena". Estas funciones son la
 * base común para poder comparar esos dos padrones.
 *
 * SIN `import "server-only"` A PROPÓSITO: `scripts/auditar-padron.ts` importa
 * este módulo bajo `tsx`, fuera del bundler de Next. `server-only` es un
 * marcador que sólo resuelve el bundler; bajo Node el `require` muere con
 * "Cannot find module 'server-only'". Mismo criterio que
 * `src/lib/servicios/catalogo.ts`. Acá además no hace falta ningún guardián:
 * el módulo es puro, sin Prisma ni secretos.
 *
 * Criterio de acentos: NFD + descarte de las marcas diacríticas, igual que
 * `normalizarHeader` en `src/lib/conciliacion-bancaria.ts`. Efecto lateral
 * buscado: la "ñ" queda en "n", así "Muñoz" matchea "Munoz" y "Algaraña"
 * matchea "Algarana".
 */

/**
 * Palabras que no aportan identidad y aparecen indistintamente en uno u otro
 * sistema ("El Molino S.A." contra "El Molino"). Las formas societarias van
 * acá porque Treinta las escribe y el portal casi nunca.
 */
const CONECTORES = new Set(["de", "del", "la", "las", "los", "y", "e", "sa", "srl", "sas"]);

/** Un token de 1 o 2 letras es ruido ("el", "vc", iniciales sueltas). */
const LARGO_MINIMO_TOKEN = 3;

/**
 * Baja el texto a minúsculas sin acentos y deja sólo letras y espacios.
 *
 * Los puntos y apóstrofes se BORRAN sin dejar espacio, el resto de la
 * puntuación se reemplaza POR espacio. Esa distinción es la que hace que
 * "C.e.c." colapse a un único token "cec" (y no a tres tokens de una letra
 * que después se descartarían por cortos), mientras "Cbc - Ruta11" sí se
 * parte en dos tokens. Los dígitos y los emoji caen como separadores: en
 * "Arturo Enriquez ⭐⭐⭐, 0061" el nombre útil es "arturo enriquez".
 */
function limpiar(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // quita acentos (marcas diacriticas tras NFD)
    .toLowerCase()
    .replace(/['’´`.]/g, "") // puntuacion intra-palabra: "C.e.c." → "cec", "S.A." → "sa"
    .replace(/[^a-z\s]/g, " ") // digitos, emoji, guiones y demas puntuacion → separador
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Tokens significativos: sin conectores ni palabras de ≤2 letras.
 * "Centro de Empleados de Comercio" → ["centro", "empleados", "comercio"].
 */
export function tokens(raw: string): string[] {
  if (!raw) return [];
  return limpiar(raw)
    .split(" ")
    .filter((t) => t.length >= LARGO_MINIMO_TOKEN && !CONECTORES.has(t));
}

/**
 * Forma canónica de un nombre: tokens significativos ORDENADOS alfabéticamente
 * y unidos por espacio. El orden es lo que hace que "Leiza Juan Alberto" y
 * "Juan Alberto Leiza" den la misma cadena.
 *
 * Devuelve "" si el nombre no tiene ningún token significativo — quien compare
 * tiene que descartar el vacío, porque si no matchea con cualquier otro vacío.
 */
export function normalizarNombre(raw: string): string {
  return tokens(raw).sort().join(" ");
}

/**
 * Iniciales de los tokens significativos.
 * "Centro de Empleados de Comercio" → "cec".
 */
export function acronimo(raw: string): string {
  return tokens(raw)
    .map((t) => t[0])
    .join("");
}

/**
 * Distancia de edición (inserción, borrado, sustitución). Implementación
 * propia con dos filas en vez de la matriz completa: son cadenas cortas y no
 * justifica sumar una dependencia al proyecto.
 */
export function distanciaLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let anterior = Array.from({ length: b.length + 1 }, (_, i) => i);
  let actual = new Array<number>(b.length + 1);

  for (let i = 1; i <= a.length; i++) {
    actual[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      actual[j] = Math.min(actual[j - 1] + 1, anterior[j] + 1, anterior[j - 1] + costo);
    }
    [anterior, actual] = [actual, anterior];
  }

  return anterior[b.length];
}
