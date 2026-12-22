import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { LoadingStatus, Sk } from "@/components/Skeletons";

export default function Loading() {
  return (
    <div className="min-h-screen">
      <NetworkBadge />
      <SiteHeader>
        <span className="nb-label text-muted">Stellar testnet</span>
      </SiteHeader>
      <main className="mx-auto max-w-6xl space-y-10 px-4 py-10 sm:px-6">
        <LoadingStatus label="Loading Autopilot" />
        <div className="grid gap-10 lg:grid-cols-[1.15fr_0.85fr]">
          <div aria-hidden="true">
            <Sk className="h-7 w-64 max-w-full" />
            <Sk className="mt-6 h-14 w-full max-w-lg" />
            <Sk className="mt-3 h-14 w-4/5 max-w-md" />
            <Sk className="mt-6 h-4 w-full max-w-xl" />
            <Sk className="mt-2 h-4 w-11/12 max-w-lg" />
            <div className="mt-7 flex flex-wrap gap-3">
              <Sk className="h-10 w-36" />
              <Sk className="h-10 w-36" />
            </div>
          </div>
          <div className="nb-card-flat p-5" aria-hidden="true">
            <Sk className="h-5 w-32" />
            <Sk className="mt-4 h-4 w-full" />
            <Sk className="mt-3 h-4 w-full" />
            <Sk className="mt-3 h-4 w-full" />
            <Sk className="mt-3 h-4 w-3/4" />
            <Sk className="mt-6 h-24 w-full" />
          </div>
        </div>
      </main>
    </div>
  );
}
