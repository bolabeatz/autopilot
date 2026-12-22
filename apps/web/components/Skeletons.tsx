export function Sk({ className }: { className: string }) {
  return <div aria-hidden="true" className={`nb-skeleton ${className}`} />;
}

/** Compact loading card with a ticket runner. Used on route loading screens. */
export function LoadingStatus({ label }: { label: string }) {
  return (
    <div
      className="nb-card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-3">
        <span className="nb-tag nb-tag-ticket">Loading</span>
        <p className="font-bold tracking-tight">{label}</p>
      </div>
      <div className="nb-runner-track w-full sm:w-44" aria-hidden="true">
        <span className="nb-runner" />
      </div>
    </div>
  );
}

export function PriceCardSkeleton() {
  return (
    <div className="nb-card-flat p-4 sm:p-5" aria-hidden="true">
      <Sk className="h-3 w-44 max-w-full" />
      <Sk className="mt-3 h-6 w-48 max-w-full" />
      <Sk className="mt-2 h-3 w-24" />
    </div>
  );
}

export function VaultSkeleton() {
  return (
    <section className="nb-card p-5 sm:p-6" aria-hidden="true">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="w-full max-w-md">
          <Sk className="h-7 w-48 max-w-full" />
          <Sk className="mt-3 h-4 w-full" />
          <Sk className="mt-2 h-3 w-3/4" />
        </div>
        <Sk className="h-8 w-32" />
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div className="nb-inset p-4">
          <Sk className="h-3 w-24" />
          <Sk className="mt-3 h-7 w-36 max-w-full" />
          <Sk className="mt-4 h-8 w-32" />
        </div>
        <div className="nb-inset p-4">
          <Sk className="h-3 w-28" />
          <Sk className="mt-3 h-7 w-36 max-w-full" />
          <Sk className="mt-4 h-8 w-32" />
        </div>
      </div>
    </section>
  );
}

export function ListSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <section className="nb-card p-5 sm:p-6" aria-hidden="true">
      <Sk className="h-3 w-28" />
      <div className="mt-2 flex items-center justify-between gap-4">
        <Sk className="h-7 w-36 max-w-full" />
        <Sk className="h-6 w-20" />
      </div>
      <div className="mt-4 space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="nb-inset p-4">
            <Sk className="h-4 w-52 max-w-full" />
            <Sk className="mt-2 h-3 w-full max-w-xl" />
          </div>
        ))}
      </div>
    </section>
  );
}
