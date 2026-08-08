import type { Metadata } from "next";
import { PagosVista } from "@/components/tesoreria/PagosVista";

// Gate: `app/admin/layout.tsx` ya exige rol ADMIN (`requireAdmin`).
export const metadata: Metadata = { title: "Pagos" };

export default async function PagosAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string; anio?: string }>;
}) {
  const sp = await searchParams;
  return <PagosVista mes={Number(sp.mes)} anio={Number(sp.anio)} audiencia="ADMIN" />;
}
