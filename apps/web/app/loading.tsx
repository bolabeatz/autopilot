import NetworkBadge from "@/components/NetworkBadge";
import SiteHeader from "@/components/SiteHeader";
import { ListSkeleton, LoadingStatus, PriceCardSkeleton, VaultSkeleton } from "@/components/Skeletons";

/** Route loading screen. The server prepares page data while this shows; no top bar is used. */
export default function Loading() {
  return (
    <div className="min-h-screen bg-page">
      <NetworkBadge />
      <SiteHeader />
      <main id="main-content" className="mx-auto max-w-[1120px] px-5 pb-20 pt-10 sm:px-6 sm:pt-12">
        <LoadingStatus label="Preparing your vault" />
        <div className="mt-5 space-y-5" aria-hidden="true">
          <PriceCardSkeleton />
          <VaultSkeleton />
          <ListSkeleton rows={2} />
        </div>
      </main>
    </div>
  );
}
