import { Check, Smartphone } from "lucide-react";
import { parseMetadataServicio } from "@/lib/constants/servicios";

/**
 * Ficha comercial de un servicio: qué incluye, para cuántos dispositivos y
 * quién lo opera. Sale del JSON de `Servicio.metadata`, que es editable desde
 * /admin/servicios sin tocar código.
 *
 * Degrada en silencio: si la metadata está vacía, rota o tiene un campo con un
 * tipo que no corresponde, `parseMetadataServicio` la descarta —no tira ni
 * devuelve nada que no se pueda renderizar— y el resto de la tarjeta —nombre,
 * precio, botón— sigue funcionando. Es un Server Component: una excepción acá
 * no rompe una tarjeta, devuelve 500 en /portal/servicios para todos los
 * clientes que tengan o puedan contratar ese servicio.
 */
export function FichaComercial({
  metadata,
  descripcion,
}: {
  metadata: string | null;
  descripcion?: string | null;
}) {
  const ficha = parseMetadataServicio(metadata);
  const items = [...(ficha.incluye ?? []), ...(ficha.funciones ?? []), ...(ficha.casos ?? [])];

  if (!descripcion && items.length === 0 && !ficha.dispositivos && !ficha.operado_por) {
    return null;
  }

  return (
    <div className="space-y-2">
      {descripcion && <p className="text-sm text-slate-300">{descripcion}</p>}

      {ficha.dispositivos !== undefined && (
        <p className="flex items-center gap-2 text-sm text-slate-300">
          <Smartphone className="h-4 w-4 flex-shrink-0 text-tactical-400" aria-hidden="true" strokeWidth={1.8} />
          Hasta {ficha.dispositivos} dispositivos
        </p>
      )}

      {items.length > 0 && (
        <ul className="space-y-1" role="list">
          {items.map((item) => (
            <li key={item} className="flex items-start gap-2 text-sm text-slate-400">
              <Check
                className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-400"
                aria-hidden="true"
                strokeWidth={2.4}
              />
              <span className="min-w-0">{item}</span>
            </li>
          ))}
        </ul>
      )}

      {ficha.operado_por && (
        <p className="text-xs text-slate-500">Lo opera {ficha.operado_por}.</p>
      )}
    </div>
  );
}
