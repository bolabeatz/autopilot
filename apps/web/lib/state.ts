import {
  factoryNextSalt,
  factoryVaultId,
  getConfig,
  minOutFor,
  type Deployment,
} from "@autopilot/sdk";
import {
  getAttemptsByVault,
  getOrdersByVault,
  getVaultByContractId,
  getVaultByOwner,
  setKv,
  touchVaultSync,
  upsertOrder,
  upsertVault,
  type VaultRow,
} from "@autopilot/keeper/db";
import { readVaultSnapshot } from "@autopilot/keeper/chain";
import { earliestOrderAt, syncVaultHistory } from "@autopilot/keeper/history";
import {
  emptyState,
  serializeAttempt,
  serializeOrder,
  type StateResponse,
} from "./serialize";
import { getChain, getDb, getDeployment, nowSecs } from "./server";

/** Load a vault snapshot from the chain, update the SQLite cache, and return UI state. */
export async function loadState(params: {
  owner?: string;
  vault?: string;
}): Promise<StateResponse> {
  const deployment: Deployment = getDeployment();
  const db = getDb();
  const chain = getChain(deployment);
  const source = chain.keeper.publicKey();

  let row: VaultRow | null = null;
  if (params.vault) {
    if (!/^C[A-Z2-7]{55}$/.test(params.vault)) {
      throw new Error("vault must be a contract address (C...)");
    }
    row = getVaultByContractId(db, params.vault);
    if (!row) {
      // Read-only access to any vault: learn the owner from the chain and cache the row.
      const config = await getConfig(chain.server, chain.networkPassphrase, source, params.vault);
      row = upsertVault(db, {
        contractId: params.vault,
        owner: config.owner,
        now: nowSecs(),
      });
    }
  } else if (params.owner) {
    if (!/^G[A-Z2-7]{55}$/.test(params.owner)) {
      throw new Error("owner must be an account address (G...)");
    }
    row = getVaultByOwner(db, params.owner);
    if (!row) {
      // Cache miss (for example after a cold start on the public host): find the
      // owner's vaults from the factory on-chain. Every salt below next_salt is
      // a vault, so a refresh does not lose a vault that exists on-chain.
      const nextSalt = await factoryNextSalt(
        chain.server,
        chain.networkPassphrase,
        source,
        deployment.factory,
      );
      for (let salt = 0; salt < nextSalt; salt += 1) {
        const contractId = factoryVaultId(deployment.factory, salt, chain.networkPassphrase);
        try {
          const config = await getConfig(chain.server, chain.networkPassphrase, source, contractId);
          if (config.owner === params.owner) {
            // Salts grow in creation order, so the last match is the newest vault.
            row = upsertVault(db, { contractId, owner: config.owner, now: nowSecs() });
          }
        } catch {
          // Skip a vault that cannot be read now; the next request tries again.
        }
      }
      if (!row) return emptyState();
    }
  } else {
    throw new Error("owner or vault is required");
  }

  const snapshot = await readVaultSnapshot(chain, row.contract_id);
  for (const order of snapshot.orders) {
    upsertOrder(db, row.id, order);
  }
  const now = nowSecs();
  setKv(
    db,
    `balances:${row.contract_id}`,
    JSON.stringify({
      xlm: snapshot.balances.xlm.toString(),
      quote: snapshot.balances.quote.toString(),
      at: now,
    }),
  );
  touchVaultSync(db, row.id, now);
  if (snapshot.config.owner !== row.owner) {
    row = upsertVault(db, { contractId: row.contract_id, owner: snapshot.config.owner, now });
  }
  try {
    await syncVaultHistory(db, chain, row, { firstOrderAt: earliestOrderAt(snapshot.orders) });
  } catch {
    // Fills from chain events are best effort; cached rows still render.
  }

  return {
    vault: row.contract_id,
    owner: snapshot.config.owner,
    config: {
      owner: snapshot.config.owner,
      xlm: snapshot.config.xlm,
      quoteAsset: snapshot.config.quoteAsset,
      router: snapshot.config.router,
      oracle: snapshot.config.oracle,
      maxSlippageBps: snapshot.config.maxSlippageBps,
      maxOracleAgeSecs: snapshot.config.maxOracleAgeSecs,
      keeperFeeBps: snapshot.config.keeperFeeBps,
      paused: snapshot.config.paused,
    },
    balances: {
      xlm: snapshot.balances.xlm.toString(),
      quote: snapshot.balances.quote.toString(),
    },
    orders: snapshot.orders.map(serializeOrder),
    attempts: getAttemptsByVault(db, row.id, 20).map(serializeAttempt),
    syncedAt: now,
  };
}

export { minOutFor };
