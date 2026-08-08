"use server";

/**
 * Las tres acciones de la conciliación del padrón: importar el export de
 * Treinta, resolver un lote de contactos y deshacer una decisión.
 *
 * TODO ENVUELTO EN `accionAdmin`: la autorización es estructural, no un
 * preámbulo que alguien pueda olvidar. Y todo deja rastro en `AuditLog` con su
 * `state_transition`, porque de estas decisiones se sigue a quién se le
 * factura y a quién se da de baja.
 *
 * NO se reimplementa nada de la auditoría: leer el archivo, matchear, aplicar
 * decisiones y persistir son las MISMAS funciones que corre
 * `scripts/auditar-padron.ts` (`src/lib/padron/`). Acá sólo se valida lo que
 * llega del navegador, se traduce a esas funciones y se cuenta qué pasó.
 *
 * Los tipos del contrato viven en `src/lib/padron/tipos.ts`: un módulo
 * `"use server"` sólo puede exportar funciones asíncronas.
 */

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma/client";
import { accionAdmin } from "@/lib/auth/guard";
import { obtenerSourceIp, registrarAuditLoteTx, registrarAuditTx, type AuditParams } from "@/lib/audit";
import { MAX_UPLOAD_BYTES } from "@/lib/constants/billing";
import { UUID_RE } from "@/lib/constants/validation";
import { conciliar } from "@/lib/padron/conciliacion";
import { normalizarContacto } from "@/lib/padron/decisiones";
import { leerConsolidado } from "@/lib/padron/lectura-xlsx";
import { normalizarNombre } from "@/lib/padron/normalizar";
import {
  agruparPorContacto,
  etiquetaPeriodo,
  filasDeAbono,
  parsearClavePeriodo,
  periodoMasReciente,
  productosDelPeriodo,
} from "@/lib/padron/parseo-treinta";
import { guardarImportacion } from "@/lib/padron/persistencia";
import {
  aTitularBase,
  cargarDecisiones,
  cargarPerfilesDelPadron,
  PLATAFORMA,
  ultimaImportacion,
} from "@/lib/padron/repositorio";
import type { AccionDecision, EstadoAccionPadron, EstadoDecision } from "@/lib/padron/tipos";

const RUTA = "/admin/padron";

/** Un lote más grande que esto no es una revisión, es un "aceptar todo" a ciegas. */
const MAX_DECISIONES_POR_LOTE = 200;

const MAX_NOTAS = 500;

/** El contacto más largo del export real tiene 44 caracteres; 200 es holgado. */
const MAX_LARGO_CONTACTO = 200;

/**
 * Techo de líneas por planilla. El export real trae 157; 20.000 es dos órdenes
 * de magnitud de margen. Existe porque las filas se guardan TODAS dentro de una
 * transacción: una planilla de 5 MB con doscientas mil líneas no da un error
 * entendible, da una transacción que se cae por timeout después de dos minutos
 * de tener la base tomada.
 */
const MAX_FILAS_PLANILLA = 20_000;

/** El nombre del archivo se guarda y se muestra: se recorta antes de creerle. */
const MAX_LARGO_ARCHIVO = 200;

/**
 * Opciones de la transacción que guarda el lote de decisiones.
 *
 * Prisma corta toda transacción interactiva a los 5 s por default
 * (`transactionOptions.timeout ?? 5e3`) y el lote por defecto de esta pantalla
 * NO es chico: sobre el export real vienen 66 contactos pre-tildados, y cada uno
 * es un viaje a la base. Contra una base remota (50 ms de ida y vuelta) el
 * default se agota antes de la mitad, Prisma aborta con P2028 y se pierde el
 * lote entero — el mismo bug que ya se pagó en el cierre de OT
 * (`TX_CONCILIACION_STOCK` en `src/lib/ot-consumo-stock.ts`) y el que
 * `guardarImportacion` evita con sus propios límites.
 *
 * El margen es generoso a propósito: no hay nada que ganar cortando antes —el
 * único efecto del corte es perder el trabajo— y la ventana real es de segundos.
 */
const TX_DECISIONES = { maxWait: 20_000, timeout: 120_000 } as const;

// ── Importar el export de Treinta ────────────────────────────────────────────

/**
 * Extensiones y tipos MIME aceptados.
 *
 * El `accept` del input es SÓLO comodidad: se puede saltear con curl. La
 * validación real de contenido la hace el parser, que exige una hoja con
 * Contacto, Producto, Cant. y Total; esto es el primer filtro barato para no
 * cargar en memoria y abrir con la librería de planillas cualquier cosa que
 * llegue por el formulario.
 */
const EXTENSIONES_PERMITIDAS = new Set(["xlsx", "xls"]);

const MIME_PERMITIDOS = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
  "application/vnd.ms-excel", // .xls, y lo que mandan varios navegadores por .xlsx
  "application/octet-stream", // Windows sin la asociación de tipo registrada
  // El navegador manda la cadena VACÍA cuando el sistema operativo no tiene
  // registrado el tipo de la extensión: una máquina sin Office, o un archivo que
  // llegó por WhatsApp o Drive. El archivo es un .xlsx perfectamente legible y
  // rechazarlo mandaba a bajarlo de nuevo, que es lo único que NO lo arregla.
  "",
]);

function validarArchivo(valor: FormDataEntryValue | null): { archivo: File } | { error: string } {
  if (!(valor instanceof File) || valor.size === 0) {
    return { error: "No se recibió ningún archivo." };
  }

  const extension = valor.name.split(".").pop()?.toLowerCase() ?? "";
  if (!EXTENSIONES_PERMITIDAS.has(extension)) {
    return { error: "El archivo tiene que ser la planilla que descargás de Treinta (.xlsx)." };
  }
  if (!MIME_PERMITIDOS.has(valor.type)) {
    return {
      error: "El archivo no parece una planilla de Excel. Descargalo de nuevo desde Treinta y subilo sin abrirlo.",
    };
  }
  if (valor.size > MAX_UPLOAD_BYTES) {
    return { error: "El archivo supera los 5 MB." };
  }
  return { archivo: valor };
}

/**
 * Sube un export de deudas de Treinta, lo lee, lo cruza contra el padrón y
 * guarda el snapshot más las propuestas nuevas.
 *
 * NUNCA pisa una decisión ya tomada: eso lo garantiza `guardarImportacion`, que
 * sólo refresca los vínculos que siguen en "sin decidir".
 *
 * El período NO se elige: sale del mes más reciente que trae el archivo. Que lo
 * decida el archivo y no el reloj es lo que hace que subir el mismo export dos
 * veces actualice la misma importación en vez de crear una segunda.
 */
export const importarExportTreinta = accionAdmin(
  async (ctx, _prev: EstadoAccionPadron | null, formData: FormData): Promise<EstadoAccionPadron> => {
    const validado = validarArchivo(formData.get("archivo"));
    if ("error" in validado) return { error: validado.error };
    const { archivo } = validado;

    let consolidado;
    try {
      const bytes = Buffer.from(await archivo.arrayBuffer());
      consolidado = leerConsolidado(bytes);
    } catch (err) {
      return {
        error: `No se pudo leer la planilla. ${err instanceof Error ? err.message : "Formato desconocido."}`,
      };
    }

    const periodo = periodoMasReciente(consolidado.filas);
    if (!periodo) {
      return { error: "La planilla no tiene ninguna línea de venta legible." };
    }
    if (consolidado.filas.length > MAX_FILAS_PLANILLA) {
      return {
        error: `La planilla trae ${consolidado.filas.length} líneas y el máximo es ${MAX_FILAS_PLANILLA}. ¿Es el consolidado de deudas de Treinta?`,
      };
    }

    // Sin filas de abono no hay auditoría posible, y guardarla igual sería peor
    // que no guardarla: la pantalla mostraría el portal con 194 cuentas de más
    // y TODOS los titulares como candidatos a baja, con formato de informe
    // válido. Pasa de verdad con los períodos viejos del archivo, que usan
    // otros nombres de producto.
    const abono = filasDeAbono(consolidado.filas, periodo);
    if (abono.length === 0) {
      const productos = productosDelPeriodo(consolidado.filas, periodo);
      const detalle =
        productos.length === 0
          ? "El archivo no tiene ninguna línea de ese mes."
          : `Ese mes trae estos conceptos: ${productos.join(", ")}. Sólo se cuenta como abono el que se llama igual que el mes.`;
      return { error: `No hay ningún abono de ${etiquetaPeriodo(periodo)} en la planilla. ${detalle}` };
    }

    const contactos = agruparPorContacto(consolidado.filas, periodo);
    // Qué mes está mirando la pantalla ANTES de esta importación: sin esto, subir
    // el archivo de un mes viejo se confirma con un "importada" que no dice que
    // la pantalla no se movió.
    const vigente = await ultimaImportacion();
    const titulares = (await cargarPerfilesDelPadron()).map(aTitularBase);
    const { decisiones } = await cargarDecisiones(titulares);
    const { propuestasCrudas } = conciliar(contactos, titulares, decisiones);

    const resultado = await guardarImportacion(prisma, {
      hash: consolidado.hash,
      archivoNombre: archivo.name.slice(0, MAX_LARGO_ARCHIVO),
      periodo,
      filas: consolidado.filas,
      filasAbono: abono.length,
      contactos,
      propuestas: propuestasCrudas,
      autor: { id: ctx.id, nombre: ctx.nombre, etiqueta: ctx.nombre },
      sourceIp: await obtenerSourceIp(),
    });

    revalidatePath(RUTA);

    const encabezado = resultado.reimportacion
      ? `Ya habías subido esta misma planilla de ${etiquetaPeriodo(periodo)}: se actualizó.`
      : `Planilla de ${etiquetaPeriodo(periodo)} importada.`;

    // La pantalla muestra siempre el mes más reciente que hay cargado. Si el
    // archivo que se acaba de subir es de un mes anterior, quedó guardado pero
    // NO es lo que se está viendo: decirlo evita seguir decidiendo vínculos
    // creyendo que se mira el mes que se subió.
    const vigenteEsMasNuevo = vigente !== null && vigente.periodo > resultado.periodo;
    const periodoVigente = vigenteEsMasNuevo ? parsearClavePeriodo(vigente.periodo) : null;
    const aviso = vigenteEsMasNuevo
      ? ` OJO: la pantalla sigue mostrando ${periodoVigente ? etiquetaPeriodo(periodoVigente) : vigente.periodo}, ` +
        `que es el mes más reciente que tenés cargado.`
      : "";

    return {
      ok:
        `${encabezado} ${resultado.contactos} contactos con deuda, ${resultado.cuentas} cuentas. ` +
        `${resultado.vinculosCreados} contactos nuevos para revisar, ${resultado.vinculosActualizados} propuestas actualizadas ` +
        `y ${resultado.vinculosRespetados} decisiones tuyas intactas.${aviso}`,
    };
  },
);

// ── Resolver un lote de contactos ────────────────────────────────────────────

/** Lo que la pantalla manda por cada contacto tildado. */
interface DecisionEnviada {
  contacto: string;
  accion: AccionDecision;
  /** Sólo en `vincular`. */
  perfilId: string | null;
  notas: string | null;
}

/** Cuántos nombres entran en un mensaje antes de que deje de leerse. */
const MAX_NOMBRES_EN_MENSAJE = 5;

/** "A, B, C y 12 más": un lote puede traer 200 contactos y el toast, no. */
function listaCorta(nombres: string[]): string {
  if (nombres.length <= MAX_NOMBRES_EN_MENSAJE) return nombres.join(", ");
  const visibles = nombres.slice(0, MAX_NOMBRES_EN_MENSAJE).join(", ");
  return `${visibles} y ${nombres.length - MAX_NOMBRES_EN_MENSAJE} más`;
}

const ESTADO_POR_ACCION: Record<AccionDecision, EstadoDecision> = {
  vincular: "VINCULADO",
  descartar: "DESCARTADO",
  sin_cliente: "SIN_CLIENTE",
  ignorar: "IGNORADO",
};

/**
 * Lee del formulario los contactos tildados.
 *
 * El formulario numera las filas y manda `contacto-3`, `accion-3`, `notas-3`,
 * más un `fila` por cada tildada. Numerar en vez de usar el nombre del contacto
 * como nombre de campo evita tener que escapar nombres reales, que traen
 * espacios, comas, acentos y hasta emoji ("Arturo Enriquez ⭐⭐⭐, 0061").
 */
function leerDecisiones(formData: FormData): { decisiones: DecisionEnviada[]; error?: string } {
  const indices = formData.getAll("fila").map(String);
  if (indices.length === 0) return { decisiones: [], error: "No tildaste ningún contacto." };
  if (indices.length > MAX_DECISIONES_POR_LOTE) {
    return { decisiones: [], error: `No se pueden guardar más de ${MAX_DECISIONES_POR_LOTE} contactos de una vez.` };
  }

  const decisiones: DecisionEnviada[] = [];
  const vistos = new Set<string>();

  for (const indice of indices) {
    const contacto = normalizarContacto(String(formData.get(`contacto-${indice}`) ?? ""));
    const cruda = String(formData.get(`accion-${indice}`) ?? "");
    const notas = String(formData.get(`notas-${indice}`) ?? "").trim();

    if (!contacto || contacto.length > MAX_LARGO_CONTACTO) {
      return { decisiones: [], error: "Llegó un contacto ilegible: recargá la página y probá de nuevo." };
    }
    // Dos filas del mismo contacto no pueden convivir: la base tiene un único
    // vínculo por contacto y la segunda pisaría a la primera sin avisar.
    if (vistos.has(contacto)) return { decisiones: [], error: `El contacto «${contacto}» vino repetido.` };
    vistos.add(contacto);

    if (notas.length > MAX_NOTAS) {
      return { decisiones: [], error: `La nota de «${contacto}» es demasiado larga (máximo ${MAX_NOTAS} caracteres).` };
    }

    if (cruda.startsWith("vincular:")) {
      const perfilId = cruda.slice("vincular:".length);
      if (!UUID_RE.test(perfilId)) {
        return { decisiones: [], error: `Elegí un titular válido para «${contacto}».` };
      }
      decisiones.push({ contacto, accion: "vincular", perfilId, notas: notas || null });
      continue;
    }

    if (cruda === "descartar" || cruda === "sin_cliente" || cruda === "ignorar") {
      decisiones.push({ contacto, accion: cruda, perfilId: null, notas: notas || null });
      continue;
    }

    return { decisiones: [], error: `Falta elegir qué hacer con «${contacto}».` };
  }

  return { decisiones };
}

/**
 * Guarda un lote de decisiones humanas sobre contactos de Treinta.
 *
 * Cada una queda con quién la tomó y cuándo — sin eso, dentro de tres meses
 * nadie puede saber si un vínculo raro lo puso una persona o el matcheo.
 *
 * TODO EN UNA TRANSACCIÓN, incluido el rastro de auditoría: un lote a medias
 * deja la pantalla diciendo que faltan contactos que en realidad ya se
 * decidieron, y al revés.
 *
 * UNA DECISIÓN TOMADA NUNCA SE PISA. Es la misma regla que respeta
 * `guardarImportacion`, y acá hace falta por lo mismo: la cola que se ve en
 * pantalla es una foto del momento en que se cargó. Con dos pestañas abiertas
 * —o una dejada abierta media hora— el lote pre-tildado de la vieja vuelve con
 * el titular que había propuesto el matcher y, sin guarda, pisaría en silencio
 * la corrección que se acababa de hacer en la otra, notas incluidas. Lo que ya
 * está decidido se saltea y se informa: para cambiarlo está Deshacer.
 */
export const decidirVinculos = accionAdmin(
  async (ctx, _prev: EstadoAccionPadron | null, formData: FormData): Promise<EstadoAccionPadron> => {
    const { decisiones, error } = leerDecisiones(formData);
    if (error) return { error };

    // El titular tiene que existir Y ser CLIENTE. Vincular un contacto de
    // Treinta a un empleado o a un admin no es un error de tipeo cualquiera:
    // ese perfil pasaría a contar como cliente facturado en la conciliación.
    const perfilesPedidos = [...new Set(decisiones.flatMap((d) => (d.perfilId ? [d.perfilId] : [])))];
    if (perfilesPedidos.length > 0) {
      const clientes = await prisma.perfil.findMany({
        where: { id: { in: perfilesPedidos }, rol: "CLIENTE" },
        select: { id: true },
      });
      const validos = new Set(clientes.map((p) => p.id));
      const invalido = decisiones.find((d) => d.perfilId && !validos.has(d.perfilId));
      if (invalido) {
        return {
          error: `El titular elegido para «${invalido.contacto}» ya no existe o dejó de ser cliente. Recargá la página.`,
        };
      }
    }

    const ahora = new Date();
    const contactos = decisiones.map((d) => d.contacto);

    let resultado: { guardadas: DecisionEnviada[]; yaDecididos: string[] };
    try {
      resultado = await prisma.$transaction(async (tx) => {
        const previos = await tx.vinculoExterno.findMany({
          where: { plataforma: PLATAFORMA, contacto_externo: { in: contactos } },
          select: { id: true, contacto_externo: true, estado: true, perfil_id: true },
        });
        const porContacto = new Map(previos.map((v) => [v.contacto_externo, v]));

        const guardadas: DecisionEnviada[] = [];
        const yaDecididos: string[] = [];
        const rastros: AuditParams[] = [];

        for (const decision of decisiones) {
          const estado = ESTADO_POR_ACCION[decision.accion];
          const previo = porContacto.get(decision.contacto);
          const datos = {
            perfil_id: decision.perfilId,
            estado,
            notas: decision.notas,
            decidido_por: ctx.nombre,
            decidido_en: ahora,
          };

          if (previo && previo.estado !== "PENDIENTE") {
            yaDecididos.push(decision.contacto);
            continue;
          }

          let vinculoId: string;
          if (previo) {
            // `updateMany` con el estado en el WHERE y no `update` por id: la
            // guarda tiene que viajar CON la escritura. Entre la lectura de
            // arriba y esta línea otra pestaña puede haber cerrado el mismo
            // contacto, y un `update` por id la pisaría igual.
            const { count } = await tx.vinculoExterno.updateMany({
              where: { id: previo.id, estado: "PENDIENTE" },
              data: datos,
            });
            if (count === 0) {
              yaDecididos.push(decision.contacto);
              continue;
            }
            vinculoId = previo.id;
          } else {
            // Upsert y no create: si alguien decide un contacto que todavía no
            // tiene vínculo (importación a medio camino, contacto agregado a
            // mano), la decisión se guarda igual en vez de perderse en silencio.
            // El camino de update sólo se alcanza si otra sesión creó la fila en
            // el medio, y eso sólo lo hace una importación: nace en PENDIENTE.
            const creado = await tx.vinculoExterno.upsert({
              where: {
                plataforma_contacto_externo: {
                  plataforma: PLATAFORMA,
                  contacto_externo: decision.contacto,
                },
              },
              create: {
                plataforma: PLATAFORMA,
                contacto_externo: decision.contacto,
                contacto_norm: normalizarNombre(decision.contacto),
                ...datos,
              },
              update: datos,
              select: { id: true },
            });
            vinculoId = creado.id;
          }

          guardadas.push(decision);
          rastros.push({
            admin_id: ctx.id,
            admin_nombre: ctx.nombre,
            accion: "VINCULO_DECIDIDO",
            entidad: "vinculo_externo",
            entidad_id: vinculoId,
            detalle: {
              plataforma: PLATAFORMA,
              contacto_externo: decision.contacto,
              perfil_id: decision.perfilId,
              perfil_id_previo: previo?.perfil_id ?? null,
              notas: decision.notas,
            },
            state_transition: { prior_state: previo?.estado ?? null, new_state: estado },
            justification: `Conciliación del padrón de ${PLATAFORMA}: «${decision.contacto}»`,
          });
        }

        await registrarAuditLoteTx(tx, rastros);

        return { guardadas, yaDecididos };
      }, TX_DECISIONES);
    } catch (err) {
      // Sin este catch el error se propaga fuera de la server action y el
      // navegador se lleva el error boundary de Next: con el remonte se pierden
      // las notas y las elecciones manuales que se acababan de hacer. Con él, la
      // pantalla queda como estaba y muestra el mensaje en rojo que ya sabe
      // renderizar.
      console.error("[padron] no se pudo guardar el lote de decisiones:", err);
      return {
        error:
          "No se pudo guardar el lote y no quedó nada a medias: la base no respondió a tiempo. " +
          "Probá de nuevo, o guardá de a menos contactos por vez.",
      };
    }

    revalidatePath(RUTA);

    const { guardadas, yaDecididos } = resultado;
    const vinculados = guardadas.filter((d) => d.accion === "vincular").length;
    const cerrados = guardadas.length - vinculados;

    const salteados =
      yaDecididos.length > 0
        ? ` ${yaDecididos.length} contacto(s) ya los había resuelto alguien y quedaron como estaban ` +
          `(${listaCorta(yaDecididos)}): si querés cambiarlos, deshacé la decisión primero.`
        : "";

    if (guardadas.length === 0) {
      return {
        error:
          "No se guardó ninguna decisión: todos los contactos del lote ya estaban resueltos. " +
          "Recargá la página para ver cómo quedaron.",
      };
    }

    return {
      ok:
        `Guardado: ${vinculados} contacto(s) vinculados a un titular` +
        (cerrados > 0 ? ` y ${cerrados} cerrados sin titular.` : ".") +
        salteados,
    };
  },
);

// ── Deshacer una decisión ────────────────────────────────────────────────────

/**
 * Devuelve un vínculo a "sin decidir" y le borra el titular, quién lo decidió y
 * cuándo.
 *
 * Es la salida de emergencia de toda la pantalla. Sin ella, un contacto
 * vinculado al cliente equivocado queda así para siempre: la decisión gana
 * sobre cualquier señal del matcheo, así que el propio sistema deja de
 * ofrecerte el candidato correcto.
 *
 * Las notas NO se borran: son lo único que explica por qué se había decidido
 * así, y perderlas al deshacer haría imposible reconstruir el razonamiento. La
 * lógica de conciliación ignora por completo las notas de un vínculo sin
 * decidir, así que quedarse no cambia ningún número.
 *
 * Para que esa conservación no sea una promesa vacía, la nota viaja de vuelta a
 * la cola: `armarVista` la expone como `notaGuardada` y la fila la precarga en su
 * campo. Sin eso la nota quedaba invisible en la pantalla y la decisión
 * siguiente la pisaba con null — la cola manda el estado completo de la fila, no
 * una edición parcial.
 */
export const deshacerDecision = accionAdmin(
  async (ctx, _prev: EstadoAccionPadron | null, formData: FormData): Promise<EstadoAccionPadron> => {
    const id = String(formData.get("vinculo_id") ?? "");
    if (!UUID_RE.test(id)) return { error: "No se pudo identificar la decisión a deshacer." };

    const vinculo = await prisma.vinculoExterno.findUnique({
      where: { id },
      select: { id: true, contacto_externo: true, estado: true, perfil_id: true },
    });
    if (!vinculo) return { error: "Esa decisión ya no existe. Recargá la página." };
    if (vinculo.estado === "PENDIENTE") {
      return { error: `«${vinculo.contacto_externo}» ya estaba sin decidir.` };
    }

    await prisma.$transaction(async (tx) => {
      await tx.vinculoExterno.update({
        where: { id },
        data: { estado: "PENDIENTE", perfil_id: null, decidido_por: null, decidido_en: null },
      });

      await registrarAuditTx(tx, {
        admin_id: ctx.id,
        admin_nombre: ctx.nombre,
        accion: "VINCULO_DESHECHO",
        entidad: "vinculo_externo",
        entidad_id: id,
        detalle: {
          plataforma: PLATAFORMA,
          contacto_externo: vinculo.contacto_externo,
          perfil_id_previo: vinculo.perfil_id,
        },
        state_transition: { prior_state: vinculo.estado, new_state: "PENDIENTE" },
        justification: `Se deshizo la decisión sobre «${vinculo.contacto_externo}» en el padrón de ${PLATAFORMA}`,
      });
    });

    revalidatePath(RUTA);
    return { ok: `«${vinculo.contacto_externo}» volvió a la cola de decisiones.` };
  },
);
