import Dashboard from "@/components/Dashboard";
import { loadPrices } from "@/lib/prices";
import { backgroundKeeperEnabled, demoEndpointsEnabled, demoToken, errorMessage } from "@/lib/server";
import { loadState } from "@/lib/state";
import type { StateResponse } from "@/lib/serialize";

export const dynamic = "force-dynamic";

/**
 * Dashboard page. The first vault snapshot, prices and demo-endpoint status are
 * prepared on the server, so the page arrives with data and needs no client skeleton.
 */
export default async function AppPage({
  searchParams,
}: {
  searchParams: Promise<{ vault?: string | string[] }>;
}) {
  const params = await searchParams;
  const vaultParam = typeof params.vault === "string" ? params.vault : null;

  let initialState: StateResponse | null = null;
  let initialError: string | null = null;
  if (vaultParam) {
    if (/^C[A-Z2-7]{55}$/.test(vaultParam)) {
      try {
        initialState = await loadState({ vault: vaultParam });
      } catch (err) {
        initialError = errorMessage(err, 300);
      }
    } else {
      initialError = "vault must be a contract address (C...)";
    }
  }

  const initialPrices = await loadPrices().catch(() => null);
  const demoOn = demoEndpointsEnabled();
  const initialDemo = {
    enabled: demoOn,
    token: demoOn ? demoToken() : null,
  };
  const initialKeeper = { background: backgroundKeeperEnabled() };

  return (
    <Dashboard
      vaultParam={vaultParam}
      initialState={initialState}
      initialError={initialError}
      initialPrices={initialPrices}
      initialDemo={initialDemo}
      initialKeeper={initialKeeper}
    />
  );
}
