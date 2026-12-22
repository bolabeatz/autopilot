import type { Db, VaultRow } from "./db.js";
import { setKv, touchVaultSync, upsertOrder } from "./db.js";
import { readVaultSnapshot, type ChainCtx } from "./chain.js";

/** Refresh one vault's config, orders and balances from the chain into SQLite (cache only). */
export async function refreshVault(db: Db, chain: ChainCtx, vault: VaultRow): Promise<void> {
  const snapshot = await readVaultSnapshot(chain, vault.contract_id);
  for (const order of snapshot.orders) {
    upsertOrder(db, vault.id, order);
  }
  const now = Math.floor(Date.now() / 1000);
  setKv(
    db,
    `balances:${vault.contract_id}`,
    JSON.stringify({
      xlm: snapshot.balances.xlm.toString(),
      quote: snapshot.balances.quote.toString(),
      at: now,
    }),
  );
  touchVaultSync(db, vault.id, now);
}
