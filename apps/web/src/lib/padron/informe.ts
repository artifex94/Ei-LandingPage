/**
 * Lógica derivada del informe de auditoría del padrón.
 *
 * Acá vive todo lo que el informe AFIRMA y que antes salía de una constante
 * escrita a mano: qué cuentas son del padrón real, quién reclama a quién, y de
 * dónde sale exactamente la brecha entre los dos sistemas. Un número del
 * informe que no se pueda recalcular es un número que va a envejecer mal y
 * nadie va a poder contrastar contra nada.
 *
 * PURO: sin I/O, sin Prisma, sin fecha actual.
 *
 * SIN `import "server-only"`: lo importa `scripts/auditar-padron.ts` bajo tsx.
 */

import type { PropuestaVinculo, TitularBase } from "./tipos";

/**
 * Prefijo de las refs que existen de verdad en SoftGuard. Es el mismo que usa
 * el matcheo para resolver códigos de abonado, así que una cuenta con otro
 * prefijo no puede matchear jamás por código.
 */
export const PREFIJO_PADRON = "ESI-";

/** ¿Esta ref es de una cuenta que existe en SoftGuard? */
export function esCuentaDelPadron(ref: string): boolean {
  return ref.startsWith(PREFIJO_PADRON);
}

/**
 * ¿Este titular es un cliente del padrón real?
 *
 * Se clasifica por ref y no por una lista de prefijos de prueba, que es lo que
 * dejaba afuera a los perfiles semilla `SG-`: sus 5 cuentas se sumaban a la
 * brecha y aparecían en el listado accionable como clientes que Treinta no
 * factura. La regla se invierte a propósito — se pide pertenecer al padrón en
 * vez de enumerar a los impostores — para que un prefijo nuevo caiga del lado
 * seguro. El informe imprime uno por uno los que quedan afuera, con su ref, así
 * que una clasificación equivocada se ve.
 */
export function esTitularDelPadron(titular: TitularBase): boolean {
  return titular.refs.some(esCuentaDelPadron);
}

/**
 * ¿La propuesta quedó cerrada — hay un titular y no hace falta preguntar nada?
 *
 * DECIDIDA entra por la misma puerta que ALTA: si un humano ya dijo que este
 * contacto ES este titular, el vínculo es MÁS firme que cualquier señal del
 * matcher, y dejarlo afuera haría que su titular siguiera apareciendo en la
 * lista de "candidatos a baja" corrida tras corrida.
 *
 * Sin decisiones guardadas ninguna propuesta llega en DECIDIDA, así que el
 * informe da exactamente lo mismo que antes de la Fase 1.
 */
export function esVinculoFirme(propuesta: PropuestaVinculo): boolean {
  if (propuesta.elegido === null) return false;
  return (
    propuesta.confianza === "DECIDIDA" ||
    propuesta.confianza === "ALTA" ||
    propuesta.confianza === "MEDIA_CONFIRMADA"
  );
}

/**
 * ¿El humano cerró este contacto SIN titular (DESCARTADO / SIN_CLIENTE /
 * IGNORADO)? No es un vínculo firme, pero tampoco es algo pendiente de mirar:
 * el informe tiene que contarlo aparte de lo que todavía pide decisión.
 */
export function esDecididaSinTitular(propuesta: PropuestaVinculo): boolean {
  return propuesta.confianza === "DECIDIDA" && propuesta.elegido === null;
}

/** Un titular del portal que ningún vínculo firme reclamó. */
export interface TitularSinVinculo {
  titular: TitularBase;
  /**
   * Contactos de Treinta que lo tienen entre sus candidatos sin resolver.
   *
   * Es la diferencia entre "Treinta no le factura" y "Treinta le factura bajo
   * otro nombre y falta que un humano confirme el vínculo". Sumarlos al mismo
   * subtotal —como si toda la lista fuera plata sin facturar— infla la cifra
   * que el dueño mira primero.
   */
  reclamantes: string[];
}

/**
 * Titulares sin vínculo firme, en el orden en que vinieron, marcando cuáles
 * están reclamados por algún contacto que quedó a resolver.
 */
export function titularesSinVinculo(titulares: TitularBase[], propuestas: PropuestaVinculo[]): TitularSinVinculo[] {
  const vinculados = new Set(propuestas.filter(esVinculoFirme).map((p) => p.elegido!.perfil_id));

  const reclamosPorTitular = new Map<string, string[]>();
  for (const propuesta of propuestas) {
    if (esVinculoFirme(propuesta)) continue;
    for (const candidato of propuesta.candidatos) {
      const previos = reclamosPorTitular.get(candidato.perfil_id);
      if (previos) previos.push(propuesta.contacto);
      else reclamosPorTitular.set(candidato.perfil_id, [propuesta.contacto]);
    }
  }

  return titulares
    .filter((t) => !vinculados.has(t.perfil_id))
    .map((titular) => ({ titular, reclamantes: reclamosPorTitular.get(titular.perfil_id) ?? [] }));
}

/**
 * La brecha de cuentas, descompuesta en los términos que la explican.
 *
 * La identidad SIEMPRE cierra:
 *   diferencia = ajuste_firmes + cuentas_portal_sueltas − cuentas_treinta_sueltas
 *   cuentas_treinta_sueltas = cuentas_treinta_a_resolver + cuentas_treinta_decididas
 *
 * Sin esta descomposición el informe publica un "+47" que no se puede rearmar
 * con ninguna de las secciones que imprime, porque el término que falta —las
 * cuentas de los contactos ambiguos— no aparece en ningún lado.
 */
export interface BrechaConciliada {
  cuentasPortal: number;
  cuentasTreinta: number;
  diferencia: number;
  /** Σ cuentas del portal de los titulares vinculados − Σ cuentas en Treinta de sus contactos. */
  ajusteFirmes: number;
  /** Cuántas PROPUESTAS quedaron firmes (puede haber dos por titular). */
  vinculosFirmes: number;
  /** Cuántos TITULARES cubren esos vínculos. Es el que entra en `ajusteFirmes`. */
  titularesVinculados: number;
  titularesSueltos: number;
  cuentasPortalSueltas: number;
  /** Contactos sin vínculo firme: los que faltan resolver MÁS los ya decididos. */
  contactosSueltos: number;
  cuentasTreintaSueltas: number;
  /** Subconjunto que todavía pide decisión humana (ambiguos y sin candidato). */
  contactosAResolver: number;
  cuentasTreintaAResolver: number;
  /** Subconjunto ya cerrado sin titular (DESCARTADO / SIN_CLIENTE / IGNORADO). */
  contactosDecididos: number;
  cuentasTreintaDecididas: number;
}

/**
 * Reconcilia la brecha entre el padrón del portal y lo que trae el export.
 * `titulares` tiene que venir ya filtrado a los clientes reales: las cuentas de
 * prueba no son una brecha, son basura de la base.
 *
 * UN TITULAR SUMA UNA SOLA VEZ, lo reclamen uno o dos contactos. Dos fichas de
 * Treinta del mismo cliente son un caso real —el matcher las llama
 * "desplazados"— y con una decisión VINCULADO las dos pueden quedar firmes.
 * Sumando `cuentas_en_base` por propuesta, las cuentas del titular entraban dos
 * veces y la columna que el informe imprime como reconciliación auditable
 * dejaba de sumar.
 */
export function reconciliarBrecha(titulares: TitularBase[], propuestas: PropuestaVinculo[]): BrechaConciliada {
  const delPadron = new Set(titulares.map((t) => t.perfil_id));
  const firmes = propuestas.filter((p) => esVinculoFirme(p) && delPadron.has(p.elegido!.perfil_id));

  const cuentasPorTitular = new Map<string, number>();
  for (const p of firmes) cuentasPorTitular.set(p.elegido!.perfil_id, p.elegido!.cuentas_en_base);

  const sueltosPortal = titulares.filter((t) => !cuentasPorTitular.has(t.perfil_id));
  const firmesSet = new Set(firmes);
  const sueltosTreinta = propuestas.filter((p) => !firmesSet.has(p));
  const decididos = sueltosTreinta.filter(esDecididaSinTitular);
  const aResolver = sueltosTreinta.filter((p) => !esDecididaSinTitular(p));

  const cuentas = (lista: PropuestaVinculo[]) => lista.reduce((a, p) => a + p.cuentas_en_excel, 0);
  const cuentasPortal = titulares.reduce((a, t) => a + t.cuentas, 0);
  const cuentasTreinta = cuentas(propuestas);
  const cuentasVinculadas = [...cuentasPorTitular.values()].reduce((a, n) => a + n, 0);

  return {
    cuentasPortal,
    cuentasTreinta,
    diferencia: cuentasPortal - cuentasTreinta,
    ajusteFirmes: cuentasVinculadas - cuentas(firmes),
    vinculosFirmes: firmes.length,
    titularesVinculados: cuentasPorTitular.size,
    titularesSueltos: sueltosPortal.length,
    cuentasPortalSueltas: sueltosPortal.reduce((a, t) => a + t.cuentas, 0),
    contactosSueltos: sueltosTreinta.length,
    cuentasTreintaSueltas: cuentas(sueltosTreinta),
    contactosAResolver: aResolver.length,
    cuentasTreintaAResolver: cuentas(aResolver),
    contactosDecididos: decididos.length,
    cuentasTreintaDecididas: cuentas(decididos),
  };
}

/**
 * Un titular del portal con TODOS los contactos de Treinta que lo tienen como
 * vínculo firme, y la diferencia de cuentas agregada.
 */
export interface DiferenciaTitular {
  perfil_id: string;
  titular: string;
  /** Contactos de Treinta que apuntan a este titular, en el orden del informe. */
  contactos: string[];
  /** Suma de las cuentas que Treinta le factura entre todos esos contactos. */
  cuentas_en_excel: number;
  cuentas_en_base: number;
  /** `cuentas_en_excel − cuentas_en_base`. Negativo = el portal tiene de más. */
  discrepancia: number;
}

/**
 * Agrupa los vínculos firmes POR TITULAR, de mayor a menor diferencia.
 *
 * La discrepancia por propuesta miente cuando dos contactos son fichas del mismo
 * cliente: cada uno se compara contra el total de cuentas del titular, así que
 * un cliente de 3 cuentas facturado como 2 + 1 aparecía dos veces reclamando 1 y
 * 2 cuentas fantasma. Agregado, la diferencia real es cero y no hay nada que
 * preguntar.
 */
export function diferenciasPorTitular(propuestas: PropuestaVinculo[]): DiferenciaTitular[] {
  const porTitular = new Map<string, DiferenciaTitular>();

  for (const propuesta of propuestas) {
    if (!esVinculoFirme(propuesta)) continue;
    const elegido = propuesta.elegido!;
    const previo = porTitular.get(elegido.perfil_id);

    if (previo) {
      previo.contactos.push(propuesta.contacto);
      previo.cuentas_en_excel += propuesta.cuentas_en_excel;
      previo.discrepancia = previo.cuentas_en_excel - previo.cuentas_en_base;
      continue;
    }

    porTitular.set(elegido.perfil_id, {
      perfil_id: elegido.perfil_id,
      titular: elegido.nombre,
      contactos: [propuesta.contacto],
      cuentas_en_excel: propuesta.cuentas_en_excel,
      cuentas_en_base: elegido.cuentas_en_base,
      discrepancia: propuesta.cuentas_en_excel - elegido.cuentas_en_base,
    });
  }

  return [...porTitular.values()].sort(
    (a, b) => Math.abs(b.discrepancia) - Math.abs(a.discrepancia) || a.titular.localeCompare(b.titular, "es"),
  );
}

/** Una cuenta del portal con su precio, para analizar la tabla de precios. */
export interface CuentaConPrecio {
  ref: string;
  titular: string;
  /** `null` = sin precio propio: se le imputa la tarifa estándar. */
  costo: number | null;
}

/** Cómo se reparten los precios del padrón: el precio de lista y las excepciones. */
export interface DistribucionPrecios {
  /** Precio con más cuentas. `null` si no hay ninguna cuenta con precio propio. */
  dominante: { costo: number; cuentas: number } | null;
  /** Cuentas con un precio distinto del dominante, de mayor a menor. */
  particulares: CuentaConPrecio[];
  /** Cuentas sin `costo_mensual` propio. */
  sinPrecioPropio: number;
}

/**
 * Reparte las cuentas entre el precio de lista y los acuerdos particulares.
 *
 * Lo calcula el informe en vez de citarlo de memoria: la pregunta "los 4
 * acuerdos particulares ($22.000, $9.500, $7.400, $5.800)" mezclaba cuentas de
 * prueba, se olvidaba una y quedaba vieja en la corrida siguiente.
 */
export function distribuirPrecios(cuentas: CuentaConPrecio[]): DistribucionPrecios {
  const porCosto = new Map<number, number>();
  let sinPrecioPropio = 0;

  for (const cuenta of cuentas) {
    if (cuenta.costo === null) sinPrecioPropio++;
    else porCosto.set(cuenta.costo, (porCosto.get(cuenta.costo) ?? 0) + 1);
  }

  const dominante = [...porCosto.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  const costoDominante = dominante?.[0] ?? null;

  return {
    dominante: dominante ? { costo: dominante[0], cuentas: dominante[1] } : null,
    particulares: cuentas
      .filter((c) => c.costo !== null && c.costo !== costoDominante)
      .sort((a, b) => (b.costo ?? 0) - (a.costo ?? 0)),
    sinPrecioPropio,
  };
}
