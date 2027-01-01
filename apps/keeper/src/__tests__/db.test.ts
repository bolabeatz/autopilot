import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openStore, type Store } from "../db.js";
import type { Order } from "@autopilot/sdk";

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const QUOTE = "CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ";

const tempDirs: string[] = [];
const stores: Store[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "autopilot-db-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close().catch(() => {});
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

async function openSqlite(dir = tempDir()): Promise<Store> {
  const store = await openStore({ dataDir: dir });
  stores.push(store);
  return store;
}

describe("keeper store", () => {
  it("uses SQLite as the local fallback when DATABASE_URL is unset", async () => {
    const dir = tempDir();
    const db = await openStore({ dataDir: dir, databaseUrl: "" });
    stores.push(db);
    expect(db.backend).toBe("sqlite");
    expect(existsSync(join(dir, "autopilot.db"))).toBe(true);
  });

  it("fails closed when DATABASE_URL is set and the database is down", async () => {
    const dir = tempDir();
    let message = "";
    try {
      await openStore({
        dataDir: dir,
        databaseUrl: "postgres://testuser:super-secret-pass@127.0.0.1:1/autopilot_test",
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toMatch(/not reachable/i);
    expect(message).not.toContain("super-secret-pass");
    expect(existsSync(join(dir, "autopilot.db"))).toBe(false);
  });

  it("rejects a non-Postgres DATABASE_URL without falling back to SQLite", async () => {
    const dir = tempDir();
    await expect(
      openStore({ dataDir: dir, databaseUrl: "mysql://user:secret@127.0.0.1/db" }),
    ).rejects.toThrow(/must start with postgres/);
    expect(existsSync(join(dir, "autopilot.db"))).toBe(false);
  });

  it("stores vaults, orders and returns active candidates", async () => {
    const db = await openSqlite();
    const vault = await db.upsertVault({ contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    await db.upsertOrder(vault.id, order({ id: 2n, nextRunAt: 2000 }));
    await db.upsertOrder(vault.id, order({ id: 1n, nextRunAt: 1000 }));
    await db.upsertOrder(vault.id, order({ id: 3n, status: "completed" }));

    const active = await db.getActiveOrders();
    expect(active.map((c) => c.order.id)).toEqual([1n, 2n]);
    expect(active[0]?.vaultContractId).toBe("CVAULT");
    expect(active[0]?.order.remainingIn).toBe(300_000_000n);

    // Upsert updates the cached order (chain is the source of truth).
    await db.upsertOrder(vault.id, order({ id: 1n, remainingIn: 200_000_000n, nextRunAt: 1060 }));
    const updated = (await db.getActiveOrders()).find((c) => c.order.id === 1n);
    expect(updated?.order.remainingIn).toBe(200_000_000n);
  });

  it("finds the last attempt and last pending attempt", async () => {
    const db = await openSqlite();
    const vault = await db.upsertVault({ contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    await db.insertAttempt({
      vaultId: vault.id,
      onchainId: 1n,
      at: 1000,
      result: "waiting",
      reason: "stale_oracle",
    });
    await db.insertAttempt({
      vaultId: vault.id,
      onchainId: 1n,
      at: 1010,
      result: "pending",
      txHash: "HASH1",
    });

    expect((await db.getLastAttempt(vault.id, 1n))?.reason).toBeNull();
    expect((await db.getLastAttempt(vault.id, 1n))?.result).toBe("pending");
    expect((await db.getLastPendingAttempt(vault.id, 1n))?.tx_hash).toBe("HASH1");
  });

  it("adds an ok attempt after a pending row and rejects a second ok row for the same tx hash", async () => {
    const db = await openSqlite();
    const vault = await db.upsertVault({ contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    await db.insertAttempt({
      vaultId: vault.id,
      onchainId: 1n,
      at: 1000,
      result: "pending",
      txHash: "HASH1",
    });
    await db.insertAttempt({
      vaultId: vault.id,
      onchainId: 1n,
      at: 1010,
      result: "ok",
      txHash: "HASH1",
    });
    expect(
      await db.insertAttempt({
        vaultId: vault.id,
        onchainId: 1n,
        at: 1020,
        result: "ok",
        txHash: "HASH1",
      }),
    ).toBe(false);
    expect((await db.getOkAttempt(vault.id, 1n))?.tx_hash).toBe("HASH1");
  });

  it("migrates an existing SQLite cache to dedupe ok attempts and add the unique index", async () => {
    const dir = tempDir();
    const first = await openSqlite(dir);
    const vault = await first.upsertVault({ contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    await first.close();

    // Simulate an older local cache: no partial unique index and duplicate ok rows.
    const raw = new Database(join(dir, "autopilot.db"));
    raw.exec("DROP INDEX idx_attempts_ok_tx");
    const insert = raw.prepare(
      "INSERT INTO attempts (vault_id, onchain_id, at, result, tx_hash) VALUES (?, ?, ?, 'ok', ?)",
    );
    insert.run(vault.id, 1, 1000, "HASH1");
    insert.run(vault.id, 1, 1010, "HASH1");
    raw.close();

    const reopened = await openSqlite(dir);
    const rows = await reopened.getAttemptsByVault(vault.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.at).toBe(1000);
    expect(
      await reopened.insertAttempt({
        vaultId: vault.id,
        onchainId: 1n,
        at: 1020,
        result: "ok",
        txHash: "HASH1",
      }),
    ).toBe(false);
  });

  it("stores and lists smart-account tick results by policy", async () => {
    const db = await openSqlite();
    await db.insertSmartAccountTick({
      policy: "CPOLICY",
      smartAccount: "CACCOUNT",
      at: 1000,
      action: "waiting",
      reason: "stale_oracle",
    });
    await db.insertSmartAccountTick({
      policy: "CPOLICY",
      smartAccount: "CACCOUNT",
      at: 1010,
      action: "done",
      swapHash: "SWAP1",
      feeHash: "FEE1",
      minOut: "99000000",
      feeAmount: "247500",
    });
    await db.insertSmartAccountTick({
      policy: "CPOLICY",
      smartAccount: "CACCOUNT",
      at: 1020,
      action: "swap_failed",
      reason: "SlippageTooHigh",
      swapHash: "SWAP2",
    });
    await db.insertSmartAccountTick({
      policy: "COTHER",
      smartAccount: "COTHER",
      at: 1030,
      action: "fee_pending",
      feeHash: "FEE2",
    });

    const latest = await db.getSmartAccountTicks("CPOLICY", 2);
    expect(latest.map((row) => row.action)).toEqual(["swap_failed", "done"]);
    expect(latest[1]).toMatchObject({
      policy: "CPOLICY",
      smart_account: "CACCOUNT",
      at: 1010,
      reason: null,
      swap_hash: "SWAP1",
      fee_hash: "FEE1",
      min_out: "99000000",
      fee_amount: "247500",
    });

    const all = await db.getSmartAccountTicks("CPOLICY");
    expect(all.map((row) => [row.action, row.reason])).toEqual([
      ["swap_failed", "SlippageTooHigh"],
      ["done", null],
      ["waiting", "stale_oracle"],
    ]);
    expect((await db.getSmartAccountTicks("COTHER"))[0]?.fee_hash).toBe("FEE2");
  });

  it("dedupes successful attempts by vault and tx hash, but keeps waiting and failed rows", async () => {
    const db = await openSqlite();
    const vault = await db.upsertVault({ contractId: "CVAULT", owner: "GOWNER", now: 1000 });
    const ok = { vaultId: vault.id, onchainId: 1n, at: 1000, result: "ok" as const, txHash: "HASH1" };
    expect(await db.insertAttempt(ok)).toBe(true);
    expect(await db.insertAttempt({ ...ok, at: 1010 })).toBe(false);
    expect(await db.insertAttempt({ ...ok, onchainId: 2n })).toBe(false);
    expect(await db.insertAttempt({ ...ok, txHash: "HASH2" })).toBe(true);

    expect(
      await db.insertAttempt({
        vaultId: vault.id,
        onchainId: 1n,
        at: 1020,
        result: "failed",
        txHash: "HASH1",
        reason: "OrderNotActive",
      }),
    ).toBe(true);
    expect(await db.getAttemptsByVault(vault.id)).toHaveLength(3);
    expect((await db.getOkAttempt(vault.id, 1n))?.tx_hash).toBe("HASH2");
  });

  it("acquires and releases time-limited kv locks", async () => {
    const db = await openSqlite();
    expect(await db.acquireKvLock("lock", "one", 1000, 300)).toBe(true);
    expect(await db.acquireKvLock("lock", "two", 1100, 300)).toBe(false);
    expect(await db.acquireKvLock("lock", "two", 1300, 300)).toBe(true);

    await db.releaseKvLock("lock", "one");
    expect(await db.acquireKvLock("lock", "one", 1301, 300)).toBe(false);

    await db.releaseKvLock("lock", "two");
    expect(await db.acquireKvLock("lock", "one", 1301, 300)).toBe(true);
  });
});
