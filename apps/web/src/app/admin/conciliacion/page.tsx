import type { Metadata } from "next";
import { ConciliacionVista } from "@/components/tesoreria/ConciliacionVista";

// Gate: `app/admin/layout.tsx` ya exige rol ADMIN (`requireAdmin`).
export const metadata: Metadata = { title: "Conciliación bancaria" };

export default async function ConciliacionAdminPage() {
  return <ConciliacionVista audiencia="ADMIN" />;
}
