/**
 * El pipeline de conciliación, en un solo lugar.
 *
 * Reservar → proponer → aplicar decisiones son TRES pasos y el orden importa:
 * las reservas van ANTES del matcheo (el matcher reparte los titulares y
 * necesita saber cuáles ya se llevó una decisión) y las decisiones se aplican
 * DESPUÉS. Aplicarlas sólo al final deja el reparto congelado — el motivo está
 * explicado largo en `decisiones.ts`.
 *
 * Que ese orden viviera suelto en `scripts/auditar-padron.ts` estaba bien
 * mientras el script era el único que conciliaba. Con la pantalla
 * `/admin/padron` corriendo lo mismo, dos copias del pipeline son dos verdades
 * posibles sobre quién es cliente de quién: la consola diría una cosa y la
 * pantalla otra, y nadie sabría cuál mirar. Por eso el script también llama acá.
 *
 * PURO: sin I/O, sin Prisma, sin fecha actual.
 *
 * SIN `import "server-only"`: lo importa `scripts/auditar-padron.ts` bajo tsx.
 */

import { aplicarDecisiones, reservasDeDecisiones, type DecisionPrevia } from "./decisiones";
import { proponerVinculos } from "./matcheo";
import type { ContactoExterno, PropuestaVinculo, TitularBase } from "./tipos";

export interface Conciliacion {
  /**
   * Lo que el matcher propone MIRANDO SÓLO LOS NOMBRES. Es lo que se persiste
   * en `vinculos_externos`, porque es la propuesta cuya trazabilidad interesa:
   * guardar la conclusión ya mezclada con las decisiones haría que la próxima
   * corrida no pudiera distinguir qué dijo la máquina de qué dijo un humano.
   */
  propuestasCrudas: PropuestaVinculo[];
  /** Lo mismo con las decisiones humanas encima. Es lo que se muestra. */
  propuestas: PropuestaVinculo[];
}

/**
 * Cruza los contactos del export contra el padrón del portal, respetando lo que
 * un humano ya decidió.
 *
 * `titulares` va COMPLETO (incluidos los perfiles de prueba): si un contacto de
 * Treinta se parece a uno, es mejor verlo que dejarlo suelto pretendiendo que
 * no existe. Filtrar al padrón real es cosa de quien calcula la brecha.
 */
export function conciliar(
  contactos: ContactoExterno[],
  titulares: TitularBase[],
  decisiones: DecisionPrevia[],
): Conciliacion {
  const reservas = reservasDeDecisiones(contactos, decisiones);
  const propuestasCrudas = proponerVinculos(contactos, titulares, reservas);
  return { propuestasCrudas, propuestas: aplicarDecisiones(propuestasCrudas, decisiones) };
}
