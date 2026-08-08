/**
 * La capa de I/O del saneamiento de precios: junta el padrón vivo, el catálogo y
 * las contrataciones, y le pasa a `costos.ts` (que es puro) lo que necesita para
 * decidir qué cuenta quedó con el precio de respaldo viejo.
 *
 * UNA SOLA CONSULTA POR COSA. Las 194 cuentas del padrón se resuelven con dos
 * lecturas —el catálogo y las contrataciones de todas las cuentas juntas—, igual
 * que el cron mensual. Nada de N+1.
 *
 * SIN `import "server-only"`: vive en `src/lib/padron/`. Usa Prisma a través de
 * `servicios/catalogo`, así que nunca se importa desde un componente de cliente.
 */

import { cargarCatalogo, contratacionesVigentes } from "@/lib/servicios/catalogo";
import {
  desalineacionesDeCosto,
  precioAbonoContratado,
  resumirDesalineaciones,
  type CuentaConAbono,
  type DesalineacionCosto,
  type ResumenDesalineaciones,
} from "./costos";
import type { PerfilDelPadron } from "./repositorio";

export interface SaneamientoCostos {
  desalineaciones: DesalineacionCosto[];
  resumen: ResumenDesalineaciones;
}

export const SANEAMIENTO_VACIO: SaneamientoCostos = {
  desalineaciones: [],
  resumen: { cuentas: 0, titulares: 0, riesgoMensual: 0 },
};

/**
 * Qué cuentas del padrón tienen `costo_mensual` desalineado de lo que realmente
 * les cobra su abono contratado.
 *
 * `al` es la fecha a la que se resuelven vigencias y precios. Se pasa desde
 * afuera para que la pantalla y la acción que corrige puedan mirar el MISMO
 * momento: si cada una usara su propio `new Date()`, un escalón de precio que
 * arranca hoy podría hacer que la pantalla ofrezca alinear a un número y la
 * acción escriba otro.
 */
export async function cargarSaneamientoCostos(
  perfiles: PerfilDelPadron[],
  al: Date,
): Promise<SaneamientoCostos> {
  const idsCuenta = perfiles.flatMap((p) => p.cuentas.map((c) => c.id));
  if (idsCuenta.length === 0) return SANEAMIENTO_VACIO;

  const [catalogo, contratacionesPorCuenta] = await Promise.all([
    cargarCatalogo(),
    contratacionesVigentes(idsCuenta, al),
  ]);

  const cuentas: CuentaConAbono[] = perfiles.flatMap((perfil) =>
    perfil.cuentas.map((cuenta) => ({
      cuenta_id: cuenta.id,
      perfil_id: perfil.id,
      titular: perfil.nombre,
      ref: cuenta.softguard_ref,
      descripcion: cuenta.descripcion,
      // `costo_mensual` es un Decimal de Prisma: la conversión es explícita para
      // que nunca se compare un objeto contra un número.
      costo: cuenta.costo_mensual === null ? null : Number(cuenta.costo_mensual),
      abonoContratado: precioAbonoContratado(contratacionesPorCuenta.get(cuenta.id) ?? [], catalogo, al),
    })),
  );

  const desalineaciones = desalineacionesDeCosto(cuentas);
  return { desalineaciones, resumen: resumirDesalineaciones(desalineaciones) };
}
