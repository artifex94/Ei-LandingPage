import type { Metadata } from "next";
import { PagosVista } from "@/components/tesoreria/PagosVista";

// Gate: `app/cobros/layout.tsx` ya exige ADMIN o empleado con `puede_facturar`.
export const metadata: Metadata = { title: "Pagos" };

export default async function CobrosPagosPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string; anio?: string }>;
}) {
  const sp = await searchParams;
  return <PagosVista mes={Number(sp.mes)} anio={Number(sp.anio)} audiencia="COBROS" />;
}
