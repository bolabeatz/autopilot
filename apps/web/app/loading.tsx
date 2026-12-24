import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { LoadingStatus, Sk } from "@/components/Skeletons";

export default function Loading() {
  return (
    <div className="min-h-screen bg-white">
      <NetworkBadge />
      <SiteHeader>
        <span className="pr-2 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-quiet">Stellar testnet</span>
      </SiteHeader>
      <main className="mx-auto max-w-[860px] space-y-8 px-5 py-12">
        <LoadingStatus label="Loading Autopilot" />
        <div aria-hidden="true">
          <Sk className="h-3 w-28" />
          <Sk className="mt-4 h-12 w-full max-w-xl" />
          <Sk className="mt-3 h-12 w-4/5 max-w-lg" />
          <Sk className="mt-5 h-4 w-full max-w-xl" />
          <Sk className="mt-2.5 h-4 w-11/12 max-w-lg" />
          <div className="mt-7 flex flex-wrap gap-3">
            <Sk className="h-11 w-36" />
            <Sk className="h-11 w-36" />
          </div>
          <div className="mx-auto mt-12 h-64 w-full max-w-[520px] rounded-[26px]" />
        </div>
      </main>
    </div>
  );
}
