export function Sk({ className }: { className: string }) {
  return <div aria-hidden="true" className={`skeleton ${className}`} />;
}

/** Compact loading card with a runner bar. Used on route loading screens. */
export function LoadingStatus({ label }: { label: string }) {
  return (
    <div
      className="card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-3">
        <span className="pill pill-info">Loading</span>
        <p className="font-semibold tracking-[-0.02em]">{label}</p>
      </div>
      <div className="runner-track w-full sm:w-44" aria-hidden="true">
        <span className="runner" />
      </div>
    </div>
  );
}

export function PriceCardSkeleton() {
  return (
    <div className="card p-5" aria-hidden="true">
      <Sk className="h-3 w-44 max-w-full" />
      <Sk className="mt-4 h-7 w-48 max-w-full" />
      <Sk className="mt-3 h-3 w-24" />
    </div>
  );
}

export function VaultSkeleton() {
  return (
    <section className="card p-5 sm:p-7" aria-hidden="true">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="w-full max-w-md">
          <Sk className="h-8 w-48 max-w-full" />
          <Sk className="mt-4 h-4 w-full" />
          <Sk className="mt-2 h-3 w-3/4" />
        </div>
        <Sk className="h-9 w-32" />
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="inset p-5">
          <Sk className="h-3 w-24" />
          <Sk className="mt-4 h-8 w-36 max-w-full" />
          <Sk className="mt-5 h-8 w-32" />
        </div>
        <div className="inset p-5">
          <Sk className="h-3 w-28" />
          <Sk className="mt-4 h-8 w-36 max-w-full" />
          <Sk className="mt-5 h-8 w-32" />
        </div>
      </div>
    </section>
  );
}

export function ListSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <section className="card p-5 sm:p-7" aria-hidden="true">
      <Sk className="h-3 w-28" />
      <div className="mt-3 flex items-center justify-between gap-4">
        <Sk className="h-8 w-36 max-w-full" />
        <Sk className="h-6 w-20 rounded-full" />
      </div>
      <div className="mt-5 space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="inset p-4">
            <Sk className="h-4 w-52 max-w-full" />
            <Sk className="mt-2.5 h-3 w-full max-w-xl" />
          </div>
        ))}
      </div>
    </section>
  );
}
