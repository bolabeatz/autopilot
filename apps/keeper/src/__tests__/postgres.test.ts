import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Order } from "@autopilot/sdk";
import { openStore, type Store } from "../db.js";

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const QUOTE = "CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ";
const POLICY = "CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE";
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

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

// Run only when TEST_DATABASE_URL points at a dedicated test database; the test drops its tables.
const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe("postgres store", () => {
  const opened: Store[] = [];
  let admin: Pool;
  let dir = "";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "autopilot-pg-test-"));
    admin = new Pool({ connectionString: TEST_DATABASE_URL });
    await admin.query(
      "DROP TABLE IF EXISTS smart_account_ticks, attempts, orders, vaults, kv_locks, kv CASCADE",
    );
  });

  afterAll(async () => {
    for (const store of opened.splice(0)) await store.close().catch(() => {});
    await admin
      .query("DROP TABLE IF EXISTS smart_account_ticks, attempts, orders, vaults, kv_locks, kv CASCADE")
      .catch(() => {});
    await admin.end().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates the schema under one advisory lock and serves two services from one database", async () => {
    // Both services start together on an empty database: schema creation must serialize.
    const [web, keeper] = await Promise.all([
      openStore({ dataDir: dir, databaseUrl: TEST_DATABASE_URL }),
      openStore({ dataDir: dir, databaseUrl: TEST_DATABASE_URL }),
    ]);
    opened.push(web, keeper);
    expect(web.backend).toBe("postgres");
    expect(keeper.backend).toBe("postgres");

    const vault = await keeper.upsertVault({
      contractId: "CVAULT",
      owner: "GOWNER",
      now: 1000,
    });
    await keeper.upsertOrder(vault.id, order({ id: 2n, nextRunAt: 2000 }));
    await keeper.upsertOrder(vault.id, order({ id: 1n, nextRunAt: 1000 }));
    await keeper.upsertOrder(vault.id, order({ id: 3n, status: "completed" }));

    const active = await web.getActiveOrders();
    expect(active.map((c) => c.order.id)).toEqual([1n, 2n]);
    expect(active[0]?.vaultContractId).toBe("CVAULT");
    expect(active[0]?.order.remainingIn).toBe(300_000_000n);

    await web.upsertOrder(vault.id, order({ id: 1n, remainingIn: 200_000_000n, nextRunAt: 1060 }));
    expect((await keeper.getActiveOrders())[0]?.order.remainingIn).toBe(200_000_000n);

    // A fill written by one service is seen by the other and never inserted twice.
    const fill = {
      vaultId: vault.id,
      onchainId: 1n,
      at: 1000,
      result: "ok" as const,
      txHash: "HASH1",
      amountIn: 100_000_000n,
    };
    expect(await web.insertAttempt(fill)).toBe(true);
    expect(await keeper.insertAttempt({ ...fill, at: 1010 })).toBe(false);
    expect((await web.getOkAttempt(vault.id, 1n))?.at).toBe(1000);

    // Waiting and failed rows are not blocked by the partial unique index.
    expect(
      await keeper.insertAttempt({
        vaultId: vault.id,
        onchainId: 1n,
        at: 1020,
        result: "failed",
        txHash: "HASH1",
        reason: "OrderNotActive",
      }),
    ).toBe(true);
    expect(await web.getAttemptsByVault(vault.id)).toHaveLength(2);

    await web.setKv("shared-key", "from-web");
    expect(await keeper.getKv("shared-key")).toBe("from-web");

    expect(await web.acquireKvLock("shared-lock", "web", 1000, 300)).toBe(true);
    expect(await keeper.acquireKvLock("shared-lock", "keeper", 1010, 300)).toBe(false);
    expect(await keeper.acquireKvLock("shared-lock", "keeper", 1300, 300)).toBe(true);
    await web.releaseKvLock("shared-lock", "web");
    expect(await web.acquireKvLock("shared-lock", "web", 1301, 300)).toBe(false);
    await keeper.releaseKvLock("shared-lock", "keeper");
    expect(await web.acquireKvLock("shared-lock", "web", 1301, 300)).toBe(true);

    await keeper.insertSmartAccountTick({
      policy: "CPOLICY",
      smartAccount: "CACCOUNT",
      at: 1000,
      action: "done",
      swapHash: "SWAP1",
      feeHash: "FEE1",
      minOut: "99000000",
      feeAmount: "247500",
    });
    expect((await web.getSmartAccountTicks("CPOLICY"))[0]?.swap_hash).toBe("SWAP1");

    await web.close();
    await keeper.close();
    opened.length = 0;
  });

  it("lists smart-account tick rows from the temporary Postgres store through the CLI", async () => {
    const store = await openStore({ dataDir: dir, databaseUrl: TEST_DATABASE_URL });
    try {
      await store.insertSmartAccountTick({
        policy: POLICY,
        smartAccount: "CACCOUNT",
        at: 1000,
        action: "done",
        swapHash: "SWAP-PG",
        feeHash: "FEE-PG",
        minOut: "99000000",
        feeAmount: "247500",
      });
      await store.insertSmartAccountTick({
        policy: POLICY,
        smartAccount: "CACCOUNT",
        at: 1001,
        action: "waiting",
        reason: "stale_oracle",
      });
    } finally {
      await store.close();
    }

    const result = spawnSync(
      process.execPath,
      [
        resolve(ROOT, "node_modules/tsx/dist/cli.mjs"),
        resolve(ROOT, "scripts/smart-account-ticks.ts"),
        "--limit",
        "5",
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          DATABASE_URL: TEST_DATABASE_URL!,
          DATA_DIR: dir,
          SMART_ACCOUNT_POLICY: POLICY,
        },
        encoding: "utf8",
      },
    );
    expect(result.status, result.stderr).toBe(0);
    const lines = result.stdout.trim().split("\n");
    expect(lines[0]).toContain("testnet only, read-only store view (postgres)");
    expect(lines[1]).toContain(`policy ${POLICY}, 2 row(s) (newest first)`);
    expect(lines[2]).toContain("waiting reason=stale_oracle");
    expect(lines[3]).toContain(
      "done reason=- swap=SWAP-PG fee=FEE-PG min_out=99000000 fee_amount=247500",
    );
  });
});
