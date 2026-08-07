export default function MisPedidosLoading() {
  return (
    <section aria-busy="true" aria-label="Cargando tus pedidos…" className="space-y-7">
      <div className="h-10 w-56 animate-pulse rounded-lg bg-slate-700" />
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="h-24 animate-pulse rounded-xl border border-industrial-700 bg-industrial-800"
          />
        ))}
      </div>
    </section>
  );
}
