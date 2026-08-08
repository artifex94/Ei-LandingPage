import Card from "@/components/ui/Card";
import { cn } from "@/lib/ui/cn";
import { conSigno } from "@/lib/padron/presentacion";
import type { ResumenPadron } from "@/lib/padron/vista";

/**
 * Las tres cifras que resumen la conciliación, con la salvedad que las hace
 * honestas: la columna de Treinta es un PISO.
 *
 * La salvedad va pegada al número y no en una nota al pie porque es lo que
 * decide si la diferencia se puede usar para actuar. Sin ella, "+47" se lee
 * como "hay 47 cuentas que no facturamos" cuando en realidad es el techo de la
 * brecha: adentro están las que ya se pagaron y por eso no vienen en el archivo.
 */
function Cifra({
  etiqueta,
  valor,
  detalle,
  tono = "neutro",
}: {
  etiqueta: string;
  valor: string;
  detalle: string;
  tono?: "neutro" | "acento";
}) {
  return (
    <Card className="p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{etiqueta}</p>
      <p
        className={cn(
          "mt-1 text-3xl font-bold tabular-nums",
          tono === "acento" ? "text-tactical-400" : "text-white",
        )}
      >
        {valor}
      </p>
      <p className="mt-1 text-xs text-slate-400">{detalle}</p>
    </Card>
  );
}

export function TableroPadron({ resumen }: { resumen: ResumenPadron }) {
  return (
    <section aria-labelledby="tablero-padron" className="space-y-3">
      <h2 id="tablero-padron" className="text-sm font-semibold uppercase tracking-wide text-slate-400">
        Las cifras
      </h2>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Cifra
          etiqueta="Cuentas en el portal"
          valor={String(resumen.cuentasPortal)}
          detalle={`${resumen.titularesPortal} titulares, sin contar las cuentas dadas de baja.`}
        />
        <Cifra
          etiqueta="Cuentas con deuda en Treinta"
          valor={String(resumen.cuentasTreinta)}
          detalle={`${resumen.contactosTreinta} contactos. Es un PISO: el que ya pagó no está en la planilla.`}
        />
        <Cifra
          etiqueta="Diferencia"
          valor={conSigno(resumen.diferencia)}
          tono="acento"
          detalle="Positivo = el portal tiene más cuentas de las que figuran adeudadas. Es un techo, no la brecha real."
        />
      </div>

      {/*
        "Altas pendientes" tiene contador propio y no queda archivado entre los
        resueltos: decidir "hay que darlo de alta" cierra la pregunta de la
        conciliación pero abre una tarea en el portal. Sin este número, el
        tablero decía "para decidir: 0" y la conciliación se daba por terminada
        con clientes que Treinta factura y el portal no conoce.
      */}
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[
          { t: "Para decidir", v: resumen.aResolver, d: "contactos esperando que digas quién es quién" },
          { t: "Ya resueltos", v: resumen.resueltos, d: "decisiones tuyas guardadas" },
          {
            t: "Altas pendientes",
            v: resumen.altasPendientes,
            d: "los cerraste como «falta darlo de alta»: hay que crearlos en el portal",
            alerta: resumen.altasPendientes > 0,
          },
          {
            t: "No cuadran en cuentas",
            v: resumen.titularesConDiferencia,
            d: "clientes ya identificados a los que les falta o les sobra alguna cuenta",
            alerta: resumen.titularesConDiferencia > 0,
          },
          { t: "Sin candidato", v: resumen.sinCandidato, d: "no se parecen a nadie del portal" },
          { t: "Titulares sin contacto", v: resumen.titularesSinContacto, d: "no aparecen en esta planilla" },
        ].map((item) => (
          <Card
            key={item.t}
            muted
            className={cn("px-4 py-3", item.alerta && "border-amber-700/60 bg-amber-950/25")}
          >
            <dt
              className={cn(
                "text-xs font-semibold uppercase tracking-wide",
                item.alerta ? "text-amber-200" : "text-slate-400",
              )}
            >
              {item.t}
            </dt>
            <dd
              className={cn(
                "mt-0.5 text-xl font-bold tabular-nums",
                item.alerta ? "text-amber-100" : "text-white",
              )}
            >
              {item.v}
            </dd>
            <dd className={cn("mt-0.5 text-xs", item.alerta ? "text-amber-200/90" : "text-slate-400")}>
              {item.d}
            </dd>
          </Card>
        ))}
      </dl>
    </section>
  );
}

export default TableroPadron;
