import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import type { DecodedEvent } from "@autopilot/sdk";
import { getKv, openDb, upsertVault } from "../db.js";
import type { ChainCtx } from "../chain.js";
import {
  RESCAN_OVERLAP_LEDGERS,
  coldStartLedger,
  earliestOrderAt,
  executedRowsFromEvents,
  syncVaultHistory,
} from "../history.js";

function event(overrides: Partial<DecodedEvent> = {}): DecodedEvent {
  return {
    name: "order_executed",
    topics: [1n],
    data: {
      token_in: "CXLM",
      amount_in: 100_000_000n,
      token_out: "CQUOTE",
      amount_out: 9_975_000n,
      min_out: 9_900_000n,
      oracle_price: 1_000_000n,
      next_run_at: 1_000_120n,
      fee: 25_000n,
    },
    txHash: "a".repeat(64),
    ledger: 6_402_036,
    ledgerClosedAt: "2026-12-23T10:25:33Z",
    contractId: "CVAULT",
    ...overrides,
  };
}

describe("executedRowsFromEvents", () => {
  it("turns order_executed events into filled attempt rows", () => {
    const rows = executedRowsFromEvents([event()], 2_000);
    expect(rows).toEqual([
      {
        onchainId: 1n,
        at: Math.floor(Date.parse("2026-12-23T10:25:33Z") / 1000),
        txHash: "a".repeat(64),
        amountIn: 100_000_000n,
        amountOut: 9_975_000n,
        minOut: 9_900_000n,
        oraclePrice: 1_000_000n,
      },
    ]);
  });

  it("ignores other vault events and uses the fallback time when the close time is missing", () => {
    const rows = executedRowsFromEvents(
      [
        event({ name: "order_created", topics: [1n] }),
        event({ txHash: "b".repeat(64), ledgerClosedAt: undefined }),
      ],
      2_000,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.at).toBe(2_000);
    expect(rows[0]?.txHash).toBe("b".repeat(64));
  });
});

describe("coldStartLedger", () => {
  it("starts before the earliest order, with a safety margin", () => {
    // Order created 52,181 s before now (~10,436 ledgers at 5 s each) at latest ledger 6,483,323.
    const start = coldStartLedger(6_483_323, 1_798_440_276, 1_798_388_095);
    expect(start).toBe(6_483_323 - Math.ceil(52_181 / 5) - 1_000);
    expect(start).toBeLessThan(6_472_887);
  });

  it("stays inside the RPC event retention window and clamps", () => {
    expect(coldStartLedger(6_483_323, 1_798_440_276, 1_700_000_000)).toBe(6_483_323 - 119_000);
    expect(coldStartLedger(6_483_323, 1_798_440_276, 1_798_440_276)).toBe(6_483_323 - 1_000);
    expect(coldStartLedger(5, 1_798_440_276, 1_798_440_276)).toBe(1);
  });
});

/** Minimal raw contract event for decodeEvent -> order_executed. */
function rawFillEvent(ledger: number, txHash: string) {
  return {
    type: "contract",
    ledger,
    ledgerClosedAt: "2026-12-29T07:03:01Z",
    contractId: "CVAULT",
    id: `${ledger}-1`,
    pagingToken: `${ledger}-1`,
    inSuccessfulContractCall: true,
    txHash,
    topic: [nativeToScVal("order_executed", { type: "symbol" }), nativeToScVal(1n, { type: "i128" })],
    value: nativeToScVal({ amount_in: 100n, amount_out: 90n }),
  };
}

describe("syncVaultHistory late events", () => {
  it("finds a fill the RPC returns after the cursor passed its ledger, once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "autopilot-history-"));
    try {
      const db = openDb(dir);
      const row = upsertVault(db, { contractId: "CVAULT", owner: "GOWNER", now: 1_000 });
      const vault = { id: row.id, contract_id: "CVAULT", created_at: 1_000 };
      const calls: Array<{ start: number; end: number }> = [];
      let latest = 5_000;
      let available: unknown[] = [];
      const server = {
        getLatestLedger: async () => ({ sequence: latest }),
        getEvents: async (req: { startLedger: number; endLedger: number }) => {
          calls.push({ start: req.startLedger, end: req.endLedger });
          return { events: available };
        },
      };
      const chain = { server } as unknown as ChainCtx;
      const txHash = "a".repeat(64);

      // First tick: the fill at ledger 5,000 is not indexed yet. The cursor reaches 5,000.
      expect(await syncVaultHistory(db, chain, vault, { now: () => 1_500 })).toBe(0);
      expect(getKv(db, "history_ledger:CVAULT")).toBe("5000");

      // Second tick: the RPC now returns the ledger-5,000 event. The re-scan overlaps the cursor.
      latest = 5_005;
      available = [rawFillEvent(5_000, txHash)];
      expect(await syncVaultHistory(db, chain, vault, { now: () => 1_500 })).toBe(1);
      expect(calls[1]?.start).toBe(5_000 + 1 - RESCAN_OVERLAP_LEDGERS);
      expect(calls[1]?.end).toBe(5_005);
      const rows = db
        .prepare("SELECT onchain_id, result, tx_hash FROM attempts WHERE vault_id = ?")
        .all(vault.id);
      expect(rows).toEqual([{ onchain_id: 1, result: "ok", tx_hash: txHash }]);

      // Third tick: the same event is re-scanned but not added again.
      latest = 5_010;
      expect(await syncVaultHistory(db, chain, vault, { now: () => 1_500 })).toBe(0);
      expect(
        (
          db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE vault_id = ?").get(vault.id) as {
            n: number;
          }
        ).n,
      ).toBe(1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("earliestOrderAt", () => {
  it("returns the earliest createdAt and ignores missing times", () => {
    expect(earliestOrderAt([{ createdAt: 200 }, { createdAt: 0 }, { createdAt: 100 }])).toBe(100);
    expect(earliestOrderAt([])).toBeNull();
  });
});
