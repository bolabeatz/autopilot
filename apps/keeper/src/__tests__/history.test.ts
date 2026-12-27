import { describe, expect, it } from "vitest";
import type { DecodedEvent } from "@autopilot/sdk";
import { executedRowsFromEvents } from "../history.js";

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
