import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth/session";
import { armarVista } from "@/lib/padron/vista";
import { etiquetaPeriodo, parsearClavePeriodo, type FilaTreinta } from "@/lib/padron/parseo-treinta";
import { fechaAR, horaCortaAR } from "@/lib/fecha-ar";
import {
  aTitularBase,
  cargarDecisiones,
  cargarPerfilesDelPadron,
  filasDeImportacion,
  ultimaImportacion,
} from "@/lib/padron/repositorio";
import { VistaPadronPantalla } from "@/components/admin/padron/VistaPadronPantalla";

export const metadata: Metadata = { title: "Padrón" };

/**
 * Conciliación del padrón: qué le factura Treinta contra qué tiene el portal.
 *
 * La pantalla NO guarda una conclusión: guarda decisiones. Cada vez que se
 * abre, vuelve a correr el mismo cruce que `scripts/auditar-padron.ts` sobre
 * las filas de la última importación y aplica encima lo que ya se resolvió. Por
 * eso una mejora del matcheo se ve al instante y una decisión vieja nunca se
 * pierde.
 */
export default async function PadronPage() {
  await requireAdmin();

  const importacion = await ultimaImportacion();

  if (!importacion) {
    return <VistaPadronPantalla importacion={null} vista={null} huerfanos={[]} />;
  }

  // El período es el que se auditó al importar, no el mes de hoy: la pantalla
  // tiene que mostrar exactamente lo mismo que se guardó.
  const periodo = parsearClavePeriodo(importacion.periodo);

  const [filasGuardadas, perfiles] = await Promise.all([
    filasDeImportacion(importacion.id),
    cargarPerfilesDelPadron(),
  ]);
  const titulares = perfiles.map(aTitularBase);
  const { decisiones, vinculos, huerfanos } = await cargarDecisiones(titulares);

  // Las filas vuelven a la misma forma con la que las leyó el parser, así el
  // agrupado por contacto y la clasificación de abono corren con el código de
  // siempre en vez de con una segunda versión escrita para la pantalla.
  const filas: FilaTreinta[] = filasGuardadas.map((f) => ({
    fila: f.fila,
    fecha: f.fecha,
    vendedor: f.vendedor ?? "",
    descripcion: f.descripcion,
    contacto: f.contacto_externo,
    producto: f.producto,
    cantidad: f.cantidad,
    precio_unitario: Number(f.precio_unit),
    total: Number(f.total),
  }));

  const vista = periodo ? armarVista({ periodo, filas, titulares, decisiones, vinculos }) : null;

  return (
    <VistaPadronPantalla
      importacion={{
        archivo: importacion.archivo_nombre,
        periodo: importacion.periodo,
        periodoLargo: periodo ? etiquetaPeriodo(periodo) : importacion.periodo,
        importadoPor: importacion.importado_por,
        importadoEl: `${fechaAR(importacion.created_at)} ${horaCortaAR(importacion.created_at)}`,
        filas: importacion.filas_total,
      }}
      vista={vista}
      huerfanos={huerfanos.map((h) => ({
        vinculoId: h.id,
        contacto: h.contacto,
        titular: h.perfil_nombre,
      }))}
    />
  );
}
