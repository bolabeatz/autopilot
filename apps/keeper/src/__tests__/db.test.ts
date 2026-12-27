import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getActiveOrders,
  getLastAttempt,
  getLastPendingAttempt,
  hasOkAttempt,
  insertAttempt,
  openDb,
  upsertOrder,
  upsertVault,
} from "../db.js";
import type { Order } from "@autopilot/sdk";

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const QUOTE = "CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ";

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "autopilot-db-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 1n,
    kind: "dca",
    tokenIn: XLM,
    tokenOut: QUOTE,
    amountIn: 100_000_000n,
    remainingIn: 300_000_000n,
    intervalSecs: 60,
    nextRunAt: 1_000_060,
    triggerPrice: 0n,
    triggerDir: "above",
    expiresAt: 0,
    maxSlippageBps: 100,
    status: "active",
    createdAt: 1_000_000,
    ...overrides,
  };
}

describe("keeper db", () => {
  it("stores vaults, orders and returns active candidates", () => {
    const db = openDb(tempDir());
    const vault = upsertVault(db, { contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    upsertOrder(db, vault.id, order({ id: 2n, nextRunAt: 2000 }));
    upsertOrder(db, vault.id, order({ id: 1n, nextRunAt: 1000 }));
    upsertOrder(db, vault.id, order({ id: 3n, status: "completed" }));

    const active = getActiveOrders(db);
    expect(active.map((c) => c.order.id)).toEqual([1n, 2n]);
    expect(active[0]?.vaultContractId).toBe("CVAULT");
    expect(active[0]?.order.remainingIn).toBe(300_000_000n);

    // Upsert updates the cached order (chain is the source of truth).
    upsertOrder(db, vault.id, order({ id: 1n, remainingIn: 200_000_000n, nextRunAt: 1060 }));
    const updated = getActiveOrders(db).find((c) => c.order.id === 1n);
    expect(updated?.order.remainingIn).toBe(200_000_000n);
    db.close();
  });

  it("finds the last attempt and last pending attempt", () => {
    const db = openDb(tempDir());
    const vault = upsertVault(db, { contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    insertAttempt(db, {
      vaultId: vault.id,
      onchainId: 1n,
      at: 1000,
      result: "waiting",
      reason: "stale_oracle",
    });
    insertAttempt(db, {
      vaultId: vault.id,
      onchainId: 1n,
      at: 1010,
      result: "pending",
      txHash: "HASH1",
    });

    expect(getLastAttempt(db, vault.id, 1n)?.reason).toBeNull();
    expect(getLastAttempt(db, vault.id, 1n)?.result).toBe("pending");
    expect(getLastPendingAttempt(db, vault.id, 1n)?.tx_hash).toBe("HASH1");
    db.close();
  });

  it("finds a filled attempt by tx hash so event sync does not add duplicates", () => {
    const db = openDb(tempDir());
    const vault = upsertVault(db, { contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    insertAttempt(db, {
      vaultId: vault.id,
      onchainId: 1n,
      at: 1000,
      result: "pending",
      txHash: "HASH1",
    });
    expect(hasOkAttempt(db, vault.id, "HASH1")).toBe(false);
    insertAttempt(db, {
      vaultId: vault.id,
      onchainId: 1n,
      at: 1010,
      result: "ok",
      txHash: "HASH1",
    });
    expect(hasOkAttempt(db, vault.id, "HASH1")).toBe(true);
    db.close();
  });
});
