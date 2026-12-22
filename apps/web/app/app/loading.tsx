import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { ListSkeleton, LoadingStatus, PriceCardSkeleton, VaultSkeleton } from "@/components/Skeletons";

export default function Loading() {
  return (
    <div className="min-h-screen">
      <NetworkBadge />
      <SiteHeader>
        <span className="nb-label text-muted">Stellar testnet</span>
      </SiteHeader>
      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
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
