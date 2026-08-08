/**
 * El único camino por el que un export de Treinta entra a la base.
 *
 * Lo usan la pantalla `/admin/padron` y `scripts/auditar-padron.ts --aplicar`.
 * Que sea uno solo no es prolijidad: las tres tablas se escriben juntas y con
 * reglas que no se pueden repetir de memoria sin equivocarse —la identidad por
 * (hash, período), el borrado y reescritura de las filas, y sobre todo el
 * "nunca pisar una decisión"—. Una segunda copia de esta función es una segunda
 * oportunidad de perder trabajo humano.
 *
 * TODO EN UNA TRANSACCIÓN. A medio aplicar es peor que no aplicar: quedaría una
 * importación sin sus filas, o filas sin sus vínculos, y la próxima corrida
 * partiría de un estado que nadie sabe leer.
 *
 * LO QUE NUNCA HACE
 * Tocar `perfiles`, `cuentas` ni `pagos`; dar de alta o de baja a nadie; y
 * pisar una decisión. Un vínculo en cualquier estado que no sea PENDIENTE es
 * trabajo humano: se cuenta y se deja intacto. Sólo se refrescan las propuestas
 * que todavía nadie miró, para que un matcheo mejorado se refleje en ellas.
 *
 * SIN `import "server-only"`: lo importa el script bajo tsx. El tipo de Prisma
 * entra con `import type`, que se borra al compilar y no arrastra el cliente.
 */

import type { PrismaClient } from "@/generated/prisma/client";
import { normalizarContacto } from "./decisiones";
import { clavePeriodo, clasificarProducto, type FilaTreinta, type PeriodoAuditoria } from "./parseo-treinta";
import { PLATAFORMA } from "./repositorio";
import type { ContactoExterno, PropuestaVinculo } from "./tipos";

/** Quién importa, para el rastro de auditoría. */
export interface AutorImportacion {
  /** `id` del admin, o "system" cuando corre el script. */
  id: string;
  /** Nombre que va al AuditLog. */
  nombre: string;
  /** Lo que queda en `importaciones_externas.importado_por`. */
  etiqueta: string;
}

export interface DatosImportacion {
  /** SHA-256 del archivo. Mitad de la identidad de la importación. */
  hash: string;
  archivoNombre: string;
  periodo: PeriodoAuditoria;
  /** TODAS las filas legibles del archivo, de todos los períodos. */
  filas: FilaTreinta[];
  /** Cuántas de esas filas son abono DEL PERÍODO auditado. */
  filasAbono: number;
  /** Contactos del período ya agrupados. */
  contactos: ContactoExterno[];
  /**
   * Propuestas CRUDAS del matcheo, sin las decisiones aplicadas encima: lo que
   * se guarda es lo que la máquina propuso, no la conclusión del informe.
   */
  propuestas: PropuestaVinculo[];
  autor: AutorImportacion;
  /** IP del request, si lo hay. Null desde la consola. */
  sourceIp?: string | null;
}

export interface ResultadoImportacion {
  importacionId: string;
  periodo: string;
  /** `true` si ese archivo ya se había importado para ese mismo período. */
  reimportacion: boolean;
  filas: number;
  contactos: number;
  cuentas: number;
  importeTotal: number;
  vinculosCreados: number;
  /** Propuestas que ya existían en PENDIENTE y se refrescaron con este matcheo. */
  vinculosActualizados: number;
  /** Decisiones humanas que se encontraron y NO se tocaron. */
  vinculosRespetados: number;
}

/**
 * El export real trae ~157 filas y ~104 contactos contra una base remota: los
 * 5 s de la transacción interactiva por defecto quedan justos.
 */
const LIMITES_TX = { timeout: 120_000, maxWait: 20_000 };

export async function guardarImportacion(
  db: PrismaClient,
  datos: DatosImportacion,
): Promise<ResultadoImportacion> {
  const { hash, archivoNombre, periodo, filas, filasAbono, contactos, propuestas, autor } = datos;

  const periodoTexto = clavePeriodo(periodo);
  const cuentas = contactos.reduce((a, c) => a + c.cuentas, 0);
  const importeTotal = contactos.reduce((a, c) => a + c.importe, 0);

  return db.$transaction(async (tx) => {
    // La identidad es (archivo_hash, periodo), NO el hash solo. El mismo
    // archivo trae 6 meses: con el hash como única llave, auditar julio pisaba
    // el snapshot de agosto —período, contactos, cuentas e importe— y lo
    // informaba como "re-corrida inocua".
    const identidad = { archivo_hash_periodo: { archivo_hash: hash, periodo: periodoTexto } };
    const yaEstaba = await tx.importacionExterna.findUnique({ where: identidad, select: { id: true } });

    const cabecera = {
      plataforma: PLATAFORMA,
      archivo_nombre: archivoNombre,
      periodo: periodoTexto,
      // El export no declara su fecha de generación en ninguna celda que el
      // parser lea hoy. Queda en null antes que inventarla desde el nombre del
      // archivo, que es un identificador opaco de Treinta.
      generado_el: null,
      filas_total: filas.length,
      filas_abono: filasAbono,
      contactos: contactos.length,
      cuentas,
      importe_total: importeTotal,
      importado_por: autor.etiqueta,
    };

    const importacion = await tx.importacionExterna.upsert({
      where: identidad,
      create: { archivo_hash: hash, ...cabecera },
      update: cabecera,
    });

    // Reimportar el mismo archivo borra y reescribe SUS filas. Es lo que hace
    // la operación idempotente y además deja que una mejora del parser se
    // refleje en el histórico en vez de convivir con la lectura vieja.
    await tx.filaExterna.deleteMany({ where: { importacion_id: importacion.id } });
    await tx.filaExterna.createMany({
      data: filas.map((fila) => ({
        importacion_id: importacion.id,
        fila: fila.fila,
        fecha: fila.fecha,
        vendedor: fila.vendedor || null,
        descripcion: fila.descripcion,
        contacto_externo: normalizarContacto(fila.contacto),
        producto: fila.producto,
        // Contra el mes de SU propia fecha, no contra el período auditado: una
        // fila de junio guardada en la corrida de agosto queda clasificada por
        // lo que es.
        es_abono: clasificarProducto(fila.producto, {
          mes: fila.fecha.getUTCMonth() + 1,
          anio: fila.fecha.getUTCFullYear(),
        }),
        cantidad: fila.cantidad,
        precio_unit: fila.precio_unitario,
        total: fila.total,
      })),
    });

    const claves = propuestas.map((p) => normalizarContacto(p.contacto));
    const existentes = await tx.vinculoExterno.findMany({
      where: { plataforma: PLATAFORMA, contacto_externo: { in: claves } },
      select: { id: true, contacto_externo: true, estado: true },
    });
    const porContacto = new Map(existentes.map((v) => [v.contacto_externo, v]));

    const nuevos: {
      plataforma: typeof PLATAFORMA;
      contacto_externo: string;
      contacto_norm: string;
      perfil_id: string | null;
      confianza: string;
      senal: string | null;
    }[] = [];
    let vinculosActualizados = 0;
    let vinculosRespetados = 0;

    for (const propuesta of propuestas) {
      const contacto_externo = normalizarContacto(propuesta.contacto);
      const previo = porContacto.get(contacto_externo);
      const datosDelMatcheo = {
        contacto_norm: propuesta.contacto_norm,
        perfil_id: propuesta.elegido?.perfil_id ?? null,
        confianza: propuesta.confianza,
        senal: propuesta.elegido?.senal ?? null,
      };

      if (!previo) {
        nuevos.push({ plataforma: PLATAFORMA, contacto_externo, ...datosDelMatcheo });
        continue;
      }

      // Cualquier estado que no sea PENDIENTE es una decisión humana: intacta.
      if (previo.estado !== "PENDIENTE") {
        vinculosRespetados++;
        continue;
      }

      await tx.vinculoExterno.update({ where: { id: previo.id }, data: datosDelMatcheo });
      vinculosActualizados++;
    }

    if (nuevos.length > 0) await tx.vinculoExterno.createMany({ data: nuevos });

    await tx.auditLog.create({
      data: {
        admin_id: autor.id,
        admin_nombre: autor.nombre,
        accion: "PADRON_IMPORTADO",
        entidad: "importacion_externa",
        entidad_id: importacion.id,
        source_ip_address: datos.sourceIp ?? null,
        detalle: JSON.stringify({
          archivo: archivoNombre,
          archivo_hash: hash,
          periodo: periodoTexto,
          reimportacion: yaEstaba !== null,
          filas_persistidas: filas.length,
          contactos: contactos.length,
          cuentas,
          importe_total: importeTotal,
          vinculos_creados: nuevos.length,
          vinculos_actualizados: vinculosActualizados,
          decisiones_respetadas: vinculosRespetados,
        }),
        state_transition: JSON.stringify({
          prior_state: yaEstaba ? "IMPORTADO" : null,
          new_state: "IMPORTADO",
        }),
        justification: `Importación del export de ${PLATAFORMA} (${periodoTexto}) por ${autor.etiqueta}`,
      },
    });

    return {
      importacionId: importacion.id,
      periodo: periodoTexto,
      reimportacion: yaEstaba !== null,
      filas: filas.length,
      contactos: contactos.length,
      cuentas,
      importeTotal,
      vinculosCreados: nuevos.length,
      vinculosActualizados,
      vinculosRespetados,
    };
  }, LIMITES_TX);
}
