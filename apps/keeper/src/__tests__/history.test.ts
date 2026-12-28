import { describe, expect, it } from "vitest";
import type { DecodedEvent } from "@autopilot/sdk";
import { coldStartLedger, earliestOrderAt, executedRowsFromEvents } from "../history.js";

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

describe("earliestOrderAt", () => {
  it("returns the earliest createdAt and ignores missing times", () => {
    expect(earliestOrderAt([{ createdAt: 200 }, { createdAt: 0 }, { createdAt: 100 }])).toBe(100);
    expect(earliestOrderAt([])).toBeNull();
  });
});
