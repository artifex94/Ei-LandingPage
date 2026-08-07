import type { Metadata } from "next";
import { MorosidadVista } from "@/components/tesoreria/MorosidadVista";

// Gate: `app/cobros/layout.tsx` ya exige ADMIN o empleado con `puede_facturar`.
export const metadata: Metadata = { title: "Morosidad" };

export default async function CobrosMorosidadPage() {
  return <MorosidadVista audiencia="COBROS" />;
}
