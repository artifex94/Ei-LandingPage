import type { Metadata } from "next";
import { TesoreriaVista } from "@/components/tesoreria/TesoreriaVista";

// Gate: `app/admin/layout.tsx` ya exige rol ADMIN (`requireAdmin`).
export const metadata: Metadata = { title: "Tesorería" };

export default async function TesoreriaAdminPage() {
  return <TesoreriaVista audiencia="ADMIN" />;
}
