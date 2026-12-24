import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { ListSkeleton, LoadingStatus, PriceCardSkeleton, VaultSkeleton } from "@/components/Skeletons";

export default function Loading() {
  return (
    <div className="min-h-screen bg-[#f7f8f8]">
      <NetworkBadge />
      <SiteHeader>
        <span className="pr-2 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-quiet">Stellar testnet</span>
      </SiteHeader>
      <main className="mx-auto max-w-[1120px] space-y-5 px-5 pb-20 pt-10 sm:px-6">
        <LoadingStatus label="Warming up the order desk" />
        <div className="grid gap-4 sm:grid-cols-2">
          <PriceCardSkeleton />
          <PriceCardSkeleton />
        </div>
        <VaultSkeleton />
        <ListSkeleton rows={2} />
        <ListSkeleton rows={3} />
      </main>
    </div>
  );
}
