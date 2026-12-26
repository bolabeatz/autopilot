import { factoryNextSalt, factoryVaultId, getConfig } from "@autopilot/sdk";
import type { Db, VaultRow } from "./db.js";
import {
  getKv,
  getVaultByContractId,
  setKv,
  touchVaultSync,
  upsertOrder,
  upsertVault,
} from "./db.js";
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

const MAX_NEW_VAULTS_PER_RUN = 25;

/**
 * Find vaults the factory deployed (salts 0 .. next_salt - 1) and add them to the local cache.
 * The factory address and salt give each vault a fixed address, so no event index is needed.
 * Only salts after the last checked one are read. A failed read stops the run for a retry next tick.
 */
export async function discoverVaults(
  db: Db,
  chain: ChainCtx,
  factory: string,
  opts: { maxNew?: number; now?: () => number } = {},
): Promise<number> {
  const source = chain.keeper.publicKey();
  const nextSalt = await factoryNextSalt(chain.server, chain.networkPassphrase, source, factory);
  const key = `discovered_salts:${factory}`;
  const stored = Number(getKv(db, key) ?? "0");
  const start = Number.isSafeInteger(stored) && stored > 0 && stored <= nextSalt ? stored : 0;
  const end = Math.min(nextSalt, start + (opts.maxNew ?? MAX_NEW_VAULTS_PER_RUN));
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  let added = 0;
  for (let salt = start; salt < end; salt += 1) {
    const contractId = factoryVaultId(factory, salt, chain.networkPassphrase);
    const config = await getConfig(chain.server, chain.networkPassphrase, source, contractId);
    const existed = getVaultByContractId(db, contractId);
    upsertVault(db, { contractId, owner: config.owner, now: now() });
    if (!existed) added += 1;
    setKv(db, key, String(salt + 1));
  }
  return added;
}
