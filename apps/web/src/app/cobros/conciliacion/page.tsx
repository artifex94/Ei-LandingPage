import type { Metadata } from "next";
import { ConciliacionVista } from "@/components/tesoreria/ConciliacionVista";

// Gate: `app/cobros/layout.tsx` ya exige ADMIN o empleado con `puede_facturar`.
export const metadata: Metadata = { title: "Conciliación bancaria" };

export default async function ConciliacionBancariaPage() {
  return <ConciliacionVista audiencia="COBROS" />;
}
