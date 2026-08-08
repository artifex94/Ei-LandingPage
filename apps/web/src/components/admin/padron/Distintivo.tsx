import {
  AlertTriangle,
  CheckCheck,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleSlash,
  MinusCircle,
  OctagonAlert,
  TriangleAlert,
  UserCheck,
  UserPlus,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import type { Distintivo as DatosDistintivo, IconoEstado } from "@/lib/padron/presentacion";

/**
 * Un estado dicho por los TRES canales a la vez: texto, ícono y color
 * (WCAG 2.2 AA, criterio 1.4.1 — el color nunca es el único portador).
 *
 * El texto va SIEMPRE visible, no en un `title` ni en un `aria-label`: quien no
 * distingue el verde del ámbar tiene que poder leer "Casi seguro" con los ojos,
 * no descubrirlo pasando el mouse. El ícono queda `aria-hidden` justamente
 * porque el texto de al lado ya lo dice todo y repetirlo satura al lector de
 * pantalla.
 */
const ICONOS: Record<IconoEstado, LucideIcon> = {
  resuelto: UserCheck,
  seguro: CheckCheck,
  casi: CircleCheck,
  revisar: CircleHelp,
  flojo: AlertTriangle,
  "sin-candidato": CircleSlash,
  alta: UserPlus,
  fuera: MinusCircle,
  // Los tres niveles de evidencia de la brecha llevan íconos de FORMA distinta
  // (octógono, triángulo, círculo) y no tres colores del mismo círculo: la forma
  // se distingue sin ver el color y sin leer el texto.
  "evidencia-fuerte": OctagonAlert,
  "evidencia-media": TriangleAlert,
  "evidencia-debil": CircleDashed,
};

export function Distintivo({ datos, titulo }: { datos: DatosDistintivo; titulo?: string }) {
  const Icono = ICONOS[datos.icono];
  return (
    <Badge variant={datos.variante} className="gap-1.5 whitespace-nowrap" title={titulo ?? datos.glosa}>
      <Icono className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
      {datos.etiqueta}
    </Badge>
  );
}

export default Distintivo;
