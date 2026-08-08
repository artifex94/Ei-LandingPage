import type { Metadata } from "next";
import { TesoreriaVista } from "@/components/tesoreria/TesoreriaVista";

// Gate: `app/cobros/layout.tsx` ya exige ADMIN o empleado con `puede_facturar`.
export const metadata: Metadata = { title: "Tesorería" };

export default async function TesoreriaPage() {
  return <TesoreriaVista audiencia="COBROS" />;
}
