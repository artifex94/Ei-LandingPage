/**
 * Migración de tarifas al catálogo — decisión PURA (sin Prisma, sin I/O).
 *
 * Hoy el abono de cada cuenta vive en `Cuenta.costo_mensual` (o, si es null, en
 * la tarifa estándar). Pasar al catálogo significa crear una contratación de
 * ABONO_BASE por cuenta. La pregunta delicada es qué precio lleva cada una, y
 * es una decisión COMERCIAL, no técnica: por eso vive acá, testeada, y el
 * script (`scripts/migrar-cuentas-a-servicios.ts`) sólo la ejecuta e imprime.
 *
 * La regla:
 *   - `costo_mensual` igual a la tarifa vieja, o null → `precio_pactado = null`,
 *     o sea la cuenta pasa a seguir el precio de lista del catálogo. Es el caso
 *     masivo (184 de 191 cuentas) y es lo que hace que la suba de tarifa se
 *     aplique sola en el cierre siguiente.
 *   - cualquier OTRO valor → `precio_pactado = costo_mensual`. Son acuerdos
 *     particulares cerrados con el cliente (uno paga 22000, otro 5800): si
 *     entraran al precio de lista, la migración les cambiaría el precio a la
 *     mala sin que nadie lo haya decidido.
 *
 * Lo que NO hace: tocar `Cuenta.costo_mensual`. Queda como override legacy de
 * menor precedencia (`conceptosDeCuenta` deja de mirarlo recién cuando la
 * cuenta tiene su ABONO_BASE contratado), lo que hace la migración reversible
 * borrando las contrataciones creadas.
 */

/** La tarifa estándar histórica: el abono que pagaba la enorme mayoría del padrón. */
export const TARIFA_VIEJA_PESOS = 15000;

export interface CuentaMigrable {
  id: string;
  descripcion: string;
  titular: string;
  /** `Cuenta.costo_mensual` ya convertido a number (null = tarifa estándar). */
  costoMensual: number | null;
  /** true = ya tiene una contratación de ABONO_BASE (corrida previa del script). */
  yaTieneAbono: boolean;
}

export interface FilaMigracion {
  cuentaId: string;
  descripcion: string;
  titular: string;
  costoMensual: number | null;
  /** Lo que se escribiría en `CuentaServicio.precio_pactado`. null = precio de lista. */
  precioPactado: number | null;
  /** Lo que la cuenta paga HOY por su abono. */
  importeAntes: number;
  /** Lo que pagaría una vez vigente la contratación. */
  importeDespues: number;
  /** true = tenía un acuerdo particular y se conserva tal cual. */
  preservaAcuerdo: boolean;
  /** true = ya estaba migrada; el script la saltea (idempotencia). */
  omitida: boolean;
}

export interface PlanMigracion {
  /** Todas las cuentas evaluadas, en el orden recibido. */
  filas: FilaMigracion[];
  /** Las que el script escribiría. */
  aMigrar: FilaMigracion[];
  /** Las que ya tenían ABONO_BASE. */
  omitidas: FilaMigracion[];
  suben: number;
  bajan: number;
  sinCambio: number;
  conAcuerdoPreservado: number;
  /** Totales SOBRE LAS QUE SE MIGRAN (las omitidas no cambian nada). */
  totalAntes: number;
  totalDespues: number;
}

export interface ParametrosPlan {
  cuentas: CuentaMigrable[];
  /**
   * Tarifa estándar EFECTIVA hoy — lo que hoy paga una cuenta con
   * `costo_mensual` null. Es el "antes" honesto del informe.
   */
  tarifaEstandarActual: number;
  /** Precio de lista de ABONO_BASE a la fecha en que arranca la migración. */
  precioAbonoBase: number;
  /** Valor que se considera "tarifa vieja sin acuerdo". Por defecto, 15000. */
  tarifaVieja?: number;
}

/**
 * Arma el plan completo sin escribir nada. El script lo imprime en dry-run y
 * lo ejecuta con `--aplicar`, así que lo que se ve es literalmente lo que se
 * aplica.
 */
export function planificarMigracion({
  cuentas,
  tarifaEstandarActual,
  precioAbonoBase,
  tarifaVieja = TARIFA_VIEJA_PESOS,
}: ParametrosPlan): PlanMigracion {
  const filas = cuentas.map((cuenta): FilaMigracion => {
    const sigueLista = cuenta.costoMensual === null || cuenta.costoMensual === tarifaVieja;
    const precioPactado = sigueLista ? null : cuenta.costoMensual;

    return {
      cuentaId: cuenta.id,
      descripcion: cuenta.descripcion,
      titular: cuenta.titular,
      costoMensual: cuenta.costoMensual,
      precioPactado,
      importeAntes: cuenta.costoMensual ?? tarifaEstandarActual,
      importeDespues: precioPactado ?? precioAbonoBase,
      preservaAcuerdo: !sigueLista,
      omitida: cuenta.yaTieneAbono,
    };
  });

  const aMigrar = filas.filter((f) => !f.omitida);
  const omitidas = filas.filter((f) => f.omitida);

  return {
    filas,
    aMigrar,
    omitidas,
    suben: aMigrar.filter((f) => f.importeDespues > f.importeAntes).length,
    bajan: aMigrar.filter((f) => f.importeDespues < f.importeAntes).length,
    sinCambio: aMigrar.filter((f) => f.importeDespues === f.importeAntes).length,
    conAcuerdoPreservado: aMigrar.filter((f) => f.preservaAcuerdo).length,
    totalAntes: sumar(aMigrar.map((f) => f.importeAntes)),
    totalDespues: sumar(aMigrar.map((f) => f.importeDespues)),
  };
}

/** Suma redondeada a 2 decimales (mismo criterio que el tarifario). */
function sumar(montos: number[]): number {
  const total = montos.reduce((acc, m) => acc + m, 0);
  return Math.round((total + Number.EPSILON) * 100) / 100;
}
