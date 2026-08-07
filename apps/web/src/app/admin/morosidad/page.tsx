import type { Metadata } from "next";
import { MorosidadVista } from "@/components/tesoreria/MorosidadVista";

// Gate: `app/admin/layout.tsx` ya exige rol ADMIN (`requireAdmin`).
export const metadata: Metadata = { title: "Morosidad" };

export default async function MorosidadPage() {
  return <MorosidadVista audiencia="ADMIN" />;
}
