export default function ServiciosLoading() {
  return (
    <section aria-busy="true" aria-label="Cargando tus servicios…" className="space-y-8">
      <div className="h-8 w-56 animate-pulse rounded-lg bg-slate-700" />

      {Array.from({ length: 2 }).map((_, seccion) => (
        <div key={seccion} className="animate-pulse space-y-3">
          <div className="h-4 w-40 rounded bg-slate-700" />
          <div className="grid gap-3 sm:grid-cols-2">
            {Array.from({ length: 2 }).map((_, tarjeta) => (
              <div
                key={tarjeta}
                className="h-32 rounded-xl border border-industrial-700 bg-industrial-800"
              />
            ))}
          </div>
        </div>
      ))}

      <div className="h-24 animate-pulse rounded-xl border border-industrial-700 bg-industrial-800" />
    </section>
  );
}
