"use server";

/**
 * Las tres acciones de la sección "Diferencias de cuentas": leer el reporte de
 * SoftGuard, alinear el precio de respaldo de una cuenta y renombrar un titular.
 *
 * LO QUE ACÁ **NO** ESTÁ, Y NO ES UN OLVIDO
 * El alta de una cuenta faltante NO se implementa acá: la hace `crearCuenta`
 * (`src/app/admin/cuentas/actions.ts`), que ya valida la unicidad del
 * `softguard_ref`, crea y audita. Un segundo camino de creación de cuentas sería
 * un segundo lugar donde arreglar el próximo bug de altas. Esta sección sólo le
 * pre-carga el formulario con los datos que sacó de SoftGuard, para que la
 * persona confirme en vez de tipear.
 *
 * TODO ENVUELTO EN `accionAdmin` y todo lo que escribe deja rastro en `AuditLog`
 * con su `state_transition`: de estas correcciones se sigue cuánto se le cobra a
 * un cliente y con qué nombre figura.
 *
 * Los tipos del contrato viven en `src/lib/padron/faltantes.ts` y
 * `src/lib/padron/tipos.ts`: un módulo `"use server"` sólo puede exportar
 * funciones asíncronas.
 */

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { accionAdmin } from "@/lib/auth/guard";
import { registrarAuditLoteTx, registrarAuditTx, type AuditParams } from "@/lib/audit";
import { UUID_RE } from "@/lib/constants/validation";
import { cuentasNoImportadas, proponerCuentasFaltantes } from "@/lib/padron/faltantes";
import { normalizarNombre } from "@/lib/padron/normalizar";
import { cargarContextoPadron, cargarPerfilesDelPadron, PLATAFORMA } from "@/lib/padron/repositorio";
import { cargarSaneamientoCostos } from "@/lib/padron/saneamiento";
import { validarPlanilla } from "@/lib/padron/subida";
import { armarVista } from "@/lib/padron/vista";
import { leerCuentasSoftguard } from "@/lib/softguard/cuentas-xls";
import type { EstadoAnalisisSoftguard } from "@/lib/padron/faltantes";
import type { EstadoAccionPadron } from "@/lib/padron/tipos";

const RUTA = "/admin/padron";

/**
 * Techo de cuentas por lote de alineación.
 *
 * El padrón real tiene 194 cuentas vivas y 184 desalineadas, así que 500 es
 * holgado y a la vez frena una llamada armada a mano con diez mil ids. Cada
 * cuenta es un UPDATE dentro de una transacción, igual que el lote de decisiones.
 */
const MAX_CUENTAS_POR_LOTE = 500;

/**
 * Opciones de la transacción del lote de alineación.
 *
 * Mismo criterio que `TX_DECISIONES` en `actions.ts`: Prisma corta toda
 * transacción interactiva a los 5 s por default y 184 UPDATE contra una base
 * remota (50 ms de ida y vuelta) se comen ese presupuesto tres veces. Cortar
 * antes no gana nada: el único efecto del corte es perder el lote entero.
 */
const TX_ALINEACION = { maxWait: 20_000, timeout: 120_000 } as const;

/** Un nombre de titular más largo que esto no es un nombre. */
const MAX_LARGO_NOMBRE = 120;

/** El nombre del archivo se muestra: se recorta antes de creerle. */
const MAX_LARGO_ARCHIVO = 200;

// ── Leer el reporte de cuentas de SoftGuard ──────────────────────────────────

/**
 * Cruza el reporte de cuentas de SoftGuard contra el padrón del portal y propone
 * qué cuenta darle de alta a cada titular al que Treinta le factura de más.
 *
 * NO ESCRIBE NADA. Lee el archivo, lo compara y devuelve la propuesta; el alta
 * la confirma después una persona, de a una. Por eso tampoco deja rastro en
 * `AuditLog`: no hay ninguna mutación que auditar.
 *
 * Las refs contra las que se compara son las de TODAS las cuentas de la base,
 * incluidas las dadas de baja y las de perfiles que no son clientes. `softguard_ref`
 * es único a nivel tabla: una cuenta en BAJA_DEFINITIVA sigue ocupando su código,
 * y proponerla como "faltante" terminaría en un alta que muere contra el índice
 * único justo después de que alguien la confirmó.
 */
export const analizarCuentasSoftguard = accionAdmin(
  async (_ctx, _prev: EstadoAnalisisSoftguard | null, formData: FormData): Promise<EstadoAnalisisSoftguard> => {
    const valor = formData.get("archivo");
    const archivo = valor instanceof File ? valor : null;
    const invalido = validarPlanilla(
      archivo && { nombre: archivo.name, tipo: archivo.type, tamano: archivo.size },
      { que: "el Reporte de Cuentas que descargás de SoftGuard", desde: "SoftGuard" },
    );
    if (invalido || !archivo) return { error: invalido ?? "No se recibió ningún archivo." };

    let lectura;
    try {
      lectura = leerCuentasSoftguard(Buffer.from(await archivo.arrayBuffer()));
    } catch (err) {
      return {
        error: `No se pudo leer el reporte. ${err instanceof Error ? err.message : "Formato desconocido."}`,
      };
    }

    const contexto = await cargarContextoPadron();
    if (!contexto || !contexto.periodo) {
      return {
        error:
          "Todavía no hay ninguna planilla de Treinta cargada, así que no se sabe a quién le falta una cuenta. " +
          "Subí primero la planilla de deudas.",
      };
    }

    const vista = armarVista({
      periodo: contexto.periodo,
      filas: contexto.filas,
      titulares: contexto.titulares,
      decisiones: contexto.decisiones,
      vinculos: contexto.vinculos,
      cuentasPorTitular: contexto.cuentasPorTitular,
    });

    const todasLasRefs = await prisma.cuenta.findMany({ select: { softguard_ref: true } });
    const sueltas = cuentasNoImportadas(
      lectura.cuentas,
      todasLasRefs.map((c) => c.softguard_ref),
    );

    const propuestas = proponerCuentasFaltantes(
      vista.diferencias
        .filter((d) => d.diferencia > 0)
        .map((d) => ({
          perfil_id: d.perfil_id,
          titular: d.titular,
          contactos: d.contactos,
          faltan: d.diferencia,
        })),
      sueltas,
    );

    const conCandidata = propuestas.filter((p) => p.candidatas.length > 0).length;

    return {
      ok:
        `Reporte leído: ${lectura.cuentas.length} cuentas en SoftGuard, ${sueltas.length} que el portal no tiene. ` +
        `${conCandidata} de ${propuestas.length} titular(es) con faltantes ya tienen su cuenta identificada.`,
      analisis: {
        archivo: archivo.name.slice(0, MAX_LARGO_ARCHIVO),
        cuentasEnReporte: lectura.cuentas.length,
        cuentasNoImportadas: sueltas.length,
        excluidas: lectura.excluidas.length,
        propuestas,
      },
    };
  },
);

// ── Alinear el precio de respaldo ────────────────────────────────────────────

/**
 * Pone `costo_mensual` en el mismo valor que ya cobra la contratación de abono
 * de la cuenta.
 *
 * NO CAMBIA UN PESO DE LO QUE SE COBRA HOY: mientras la contratación esté
 * vigente, el importe sale de ella y este campo ni se mira. Lo que arregla es el
 * día después de que esa contratación se cierre, cuando el cálculo cae al camino
 * legacy y la cuenta empieza a facturarse sola al precio viejo.
 *
 * EL NÚMERO NUEVO NO VIENE DEL NAVEGADOR. La acción vuelve a leer el padrón, el
 * catálogo y las contrataciones, y sólo alinea las cuentas que HOY siguen
 * desalineadas: lo que llega del formulario son ids, nada más. Un formulario
 * viejo —una pestaña abierta desde ayer— no puede escribir un precio que ya no
 * corresponde.
 */
export const alinearCostoMensual = accionAdmin(
  async (ctx, _prev: EstadoAccionPadron | null, formData: FormData): Promise<EstadoAccionPadron> => {
    const pedidos = [...new Set(formData.getAll("cuenta_id").map(String))];

    if (pedidos.length === 0) return { error: "No tildaste ninguna cuenta." };
    if (pedidos.length > MAX_CUENTAS_POR_LOTE) {
      return { error: `No se pueden alinear más de ${MAX_CUENTAS_POR_LOTE} cuentas de una vez.` };
    }
    if (pedidos.some((id) => !UUID_RE.test(id))) {
      return { error: "Llegó una cuenta ilegible: recargá la página y probá de nuevo." };
    }

    const ahora = new Date();
    const { desalineaciones } = await cargarSaneamientoCostos(await cargarPerfilesDelPadron(), ahora);

    const porId = new Map(desalineaciones.map((d) => [d.cuenta_id, d]));
    const aplicables = pedidos.flatMap((id) => {
      const desalineada = porId.get(id);
      return desalineada ? [desalineada] : [];
    });

    if (aplicables.length === 0) {
      return {
        error:
          "Ninguna de esas cuentas sigue desalineada: alguien ya las corrigió o les cambió el abono. " +
          "Recargá la página para ver cómo quedaron.",
      };
    }

    let alineadas = 0;
    try {
      alineadas = await prisma.$transaction(async (tx) => {
        const rastros: AuditParams[] = [];
        let hechas = 0;

        for (const cuenta of aplicables) {
          // El precio previo viaja EN EL WHERE, no sólo en el rastro: entre la
          // lectura de arriba y esta línea otra pestaña puede haber cambiado el
          // precio de la cuenta a mano, y un `update` por id lo pisaría igual.
          const { count } = await tx.cuenta.updateMany({
            where: { id: cuenta.cuenta_id, costo_mensual: cuenta.costoActual },
            data: { costo_mensual: cuenta.costoAlineado },
          });
          if (count === 0) continue;

          hechas++;
          rastros.push({
            admin_id: ctx.id,
            admin_nombre: ctx.nombre,
            accion: "CUENTA_COSTO_ALINEADO",
            entidad: "cuenta",
            entidad_id: cuenta.cuenta_id,
            detalle: {
              softguard_ref: cuenta.ref,
              titular: cuenta.titular,
              costo_previo: cuenta.costoActual,
              costo_nuevo: cuenta.costoAlineado,
            },
            state_transition: {
              prior_state: `costo_mensual=${cuenta.costoActual}`,
              new_state: `costo_mensual=${cuenta.costoAlineado}`,
            },
            justification:
              `Saneamiento del padrón: el precio de respaldo de ${cuenta.ref} decía ` +
              `$${cuenta.costoActual} y el abono contratado cobra $${cuenta.costoAlineado}. ` +
              `No cambia lo que se factura hoy.`,
          });
        }

        await registrarAuditLoteTx(tx, rastros);
        return hechas;
      }, TX_ALINEACION);
    } catch (err) {
      // Sin este catch el error se propaga fuera de la acción y el navegador se
      // lleva el error boundary de Next, con el remonte perdiendo la selección
      // que se acababa de hacer.
      console.error("[padron] no se pudo alinear el lote de costos:", err);
      return {
        error:
          "No se pudo alinear el lote y no quedó nada a medias: la base no respondió a tiempo. " +
          "Probá de nuevo, o alineá de a menos cuentas por vez.",
      };
    }

    revalidatePath(RUTA);
    revalidatePath("/admin/cuentas");

    if (alineadas === 0) {
      return {
        error: "No se alineó ninguna cuenta: les cambió el precio mientras mirabas. Recargá la página.",
      };
    }

    const salteadas = pedidos.length - alineadas;
    return {
      ok:
        `Alineadas ${alineadas} cuenta(s): el precio de respaldo quedó igual al que ya se cobra. ` +
        `Lo que se factura este mes no cambió.` +
        (salteadas > 0 ? ` ${salteadas} quedaron como estaban porque ya no estaban desalineadas.` : ""),
    };
  },
);

// ── Renombrar un titular ─────────────────────────────────────────────────────

/**
 * Le pone al titular del portal el nombre con el que Treinta le factura.
 *
 * Para qué sirve: mientras el portal diga "División Ruedas Nogoya" y Treinta
 * "Diaz Cesar", el vínculo entre los dos sistemas depende de una decisión
 * guardada a mano. Con los dos nombres iguales, el matcheo del mes que viene lo
 * resuelve solo por nombre exacto — que es la señal más dura que hay.
 *
 * Es de a UNO y opt-in a propósito: renombrar un cliente cambia cómo aparece en
 * su portal, en sus facturas y en cada pantalla del sistema. No es un lote.
 *
 * NO DEJA DOS CLIENTES CON EL MISMO NOMBRE, y es la mitad que sostiene todo lo
 * anterior. `Perfil.nombre` no es único en la base, así que nada impide
 * escribirlo — pero el matcheo indexa a los titulares por `normalizarNombre`, y
 * con dos en la misma clave la señal `nombre_exacto` DEJA de resolver
 * (`matcheo.ts`: `exactos.length > 1` baja a MEDIA con `intencionado: null`).
 * Renombrar hacia una colisión conseguiría exactamente lo contrario de lo que
 * promete: en vez de un contacto que se cierra solo, dos que piden decisión a
 * mano todos los meses.
 */
export const renombrarTitular = accionAdmin(
  async (ctx, _prev: EstadoAccionPadron | null, formData: FormData): Promise<EstadoAccionPadron> => {
    const perfilId = String(formData.get("perfil_id") ?? "");
    const nombre = String(formData.get("nombre") ?? "").trim().replace(/\s+/g, " ");

    if (!UUID_RE.test(perfilId)) return { error: "No se pudo identificar al titular. Recargá la página." };
    if (nombre.length < 2) return { error: "El nombre nuevo no puede estar vacío." };
    if (nombre.length > MAX_LARGO_NOMBRE) {
      return { error: `El nombre no puede tener más de ${MAX_LARGO_NOMBRE} caracteres.` };
    }

    const perfil = await prisma.perfil.findUnique({
      where: { id: perfilId },
      select: { id: true, nombre: true, rol: true },
    });
    if (!perfil) return { error: "Ese titular ya no existe. Recargá la página." };
    // Renombrar un empleado o un admin desde la conciliación del padrón no es un
    // error de tipeo cualquiera: sería escribirle encima el nombre de un contacto
    // de Treinta a alguien que no es cliente.
    if (perfil.rol !== "CLIENTE") return { error: `«${perfil.nombre}» no es un cliente: no se renombra desde acá.` };
    if (perfil.nombre === nombre) return { error: "El titular ya se llama así." };

    // La colisión se busca por nombre NORMALIZADO y no por igualdad de cadena:
    // el matcheo indexa por `normalizarNombre`, así que "Andres Lozano" y
    // "Lozano Andres" caen en la misma clave y se estorban igual que dos copias
    // literales. Se leen todos los clientes porque son ~100 filas de dos
    // columnas y el índice de la base no sabe normalizar.
    const normalizado = normalizarNombre(nombre);
    if (normalizado) {
      const clientes = await prisma.perfil.findMany({
        where: { rol: "CLIENTE", id: { not: perfilId } },
        select: { nombre: true },
      });
      const choca = clientes.find((c) => normalizarNombre(c.nombre) === normalizado);
      if (choca) {
        return {
          error:
            `«${choca.nombre}» ya es otro cliente del portal y «${nombre}» significa lo mismo. ` +
            "Con dos titulares que se llaman igual, el mes que viene el matcheo no puede distinguirlos " +
            "y los DOS vuelven a pedir decisión a mano — justo lo contrario de lo que este renombre busca. " +
            "Si son el mismo cliente, pasá las cuentas de uno al otro; si no, ponele un nombre que los distinga.",
        };
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.perfil.update({ where: { id: perfilId }, data: { nombre } });

      await registrarAuditTx(tx, {
        admin_id: ctx.id,
        admin_nombre: ctx.nombre,
        accion: "PERFIL_RENOMBRADO",
        entidad: "perfil",
        entidad_id: perfilId,
        detalle: { plataforma: PLATAFORMA, nombre_previo: perfil.nombre, nombre_nuevo: nombre },
        state_transition: { prior_state: perfil.nombre, new_state: nombre },
        justification: `Conciliación del padrón: se alineó el nombre del titular con el de ${PLATAFORMA}`,
      });
    });

    revalidatePath(RUTA);
    revalidatePath("/admin/clientes");
    revalidatePath(`/admin/clientes/${perfilId}`);

    return { ok: `«${perfil.nombre}» ahora se llama «${nombre}» en el portal.` };
  },
);
