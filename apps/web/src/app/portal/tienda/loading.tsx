export default function TiendaLoading() {
  return (
    <section aria-busy="true" aria-label="Cargando la tienda…" className="space-y-7">
      <div className="h-10 w-48 animate-pulse rounded-lg bg-slate-700" />
      <div className="flex gap-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-11 w-24 animate-pulse rounded-xl bg-slate-700/70" />
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="h-80 animate-pulse rounded-2xl border border-industrial-700 bg-industrial-800"
          />
        ))}
      </div>
    </section>
  );
}
