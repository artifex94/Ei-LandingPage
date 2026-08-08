import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth/session";
import { armarVista, propuestasDeEntrada, type EntradaVista } from "@/lib/padron/vista";
import { etiquetaPeriodo } from "@/lib/padron/parseo-treinta";
import { fechaAR, horaCortaAR } from "@/lib/fecha-ar";
import { cargarInformeBrecha } from "@/lib/padron/brecha-datos";
import { cargarContextoPadron } from "@/lib/padron/repositorio";
import { cargarSaneamientoCostos } from "@/lib/padron/saneamiento";
import { tarifaEstandarVigente } from "@/lib/servicios/catalogo";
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

  const contexto = await cargarContextoPadron();

  if (!contexto) {
    return (
      <VistaPadronPantalla
        importacion={null}
        vista={null}
        brecha={null}
        huerfanos={[]}
        saneamiento={{ desalineaciones: [], resumen: { cuentas: 0, titulares: 0, riesgoMensual: 0 } }}
        tarifaEstandar={0}
      />
    );
  }

  const { importacion, periodo, filas, perfiles, titulares, decisiones, vinculos, huerfanos } = contexto;

  const ahora = new Date();
  const [saneamiento, tarifaEstandar] = await Promise.all([
    cargarSaneamientoCostos(perfiles, ahora),
    tarifaEstandarVigente(ahora),
  ]);

  const entrada: EntradaVista | null = periodo
    ? { periodo, filas, titulares, decisiones, vinculos, cuentasPorTitular: contexto.cuentasPorTitular }
    : null;

  // El cruce se corre UNA vez y se reparte: la vista lo usa para armar la cola y
  // la brecha para explicar de dónde sale la diferencia. Con dos llamadas, el
  // matcheo de 104 contactos contra 138 titulares se pagaría dos veces por carga.
  const propuestas = entrada ? propuestasDeEntrada(entrada) : null;
  const vista = entrada && propuestas ? armarVista(entrada, propuestas) : null;

  // Todo lo que decide plata se resuelve al PRIMER día del período auditado,
  // igual que en `ejecutarCierreMensual` y en `scripts/auditar-padron.ts`. `ahora`
  // es otra cosa: decide si la proyección de SoftGuard todavía sirve como prueba.
  const brecha =
    periodo && propuestas
      ? await cargarInformeBrecha({
          perfiles,
          titulares,
          propuestas,
          al: new Date(periodo.anio, periodo.mes - 1, 1),
          ahora,
        })
      : null;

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
      brecha={brecha}
      huerfanos={huerfanos.map((h) => ({
        vinculoId: h.id,
        contacto: h.contacto,
        titular: h.perfil_nombre,
      }))}
      saneamiento={saneamiento}
      tarifaEstandar={tarifaEstandar}
    />
  );
}
