import { describe, expect, it } from "vitest";
import { TESTNET_USDC_SAC, TESTNET_XLM_SAC } from "@autopilot/sdk";
import { fillFromEvent, summarizeKeepers, type KeeperFill } from "../keepers";

const deployment = {
  xlm: TESTNET_XLM_SAC,
  quoteAsset: { code: "USDC", issuer: "G", sac: TESTNET_USDC_SAC },
};

function fill(overrides: Partial<KeeperFill>): KeeperFill {
  return {
    txHash: "tx",
    ledger: 1,
    at: 1,
    vault: "C",
    orderId: 1n,
    tokenIn: TESTNET_USDC_SAC,
    tokenOut: TESTNET_XLM_SAC,
    amountIn: 100_000_000n,
    amountOut: 972_750_946n,
    fee: 2_437_972n,
    keeper: null,
    networkFee: null,
    ...overrides,
  };
}

describe("fillFromEvent", () => {
  it("decodes an order_executed event with fee and token amounts", () => {
    const row = fillFromEvent(
      {
        name: "order_executed",
        topics: [1n],
        data: {
          token_in: TESTNET_USDC_SAC,
          token_out: TESTNET_XLM_SAC,
          amount_in: 100_000_000n,
          amount_out: 972_750_946n,
          fee: 2_437_972n,
        },
        txHash: "abc",
        ledger: 6520025,
        ledgerClosedAt: "2026-12-30T09:43:07Z",
      },
      "CBOK",
    );
    expect(row).toMatchObject({
      txHash: "abc",
      ledger: 6520025,
      orderId: 1n,
      fee: 2_437_972n,
      amountOut: 972_750_946n,
      vault: "CBOK",
    });
    expect(row?.at).toBe(1798623787);
  });

  it("ignores events that are not order_executed", () => {
    expect(
      fillFromEvent(
        { name: "order_created", topics: [1n], data: {}, txHash: "abc", ledger: 1 },
        "CBOK",
      ),
    ).toBeNull();
  });
});

describe("summarizeKeepers", () => {
  it("separates project testnet keeper key fills and fees by output token", () => {
    const keeper2 = "GCXM2DAD32ONLW7OQAFHCB4MIAD6T4IMQKLEZXQT3KZQOMUULNKUNL6B";
    const keeper3 = "GB23QFKBSYW5XVL7O74V4IMHLCNEFF5BUJMZGXU7SSXZMQ73TX5OM3SZ";
    const rows = [
      fill({ txHash: "a", keeper: keeper2, fee: 3_375_009n, networkFee: "108098" }),
      fill({ txHash: "b", keeper: keeper3, fee: 2_437_972n, networkFee: "76471" }),
      fill({
        txHash: "c",
        keeper: keeper3,
        tokenIn: TESTNET_XLM_SAC,
        tokenOut: TESTNET_USDC_SAC,
        fee: 226_604n,
        networkFee: "89453",
      }),
    ];
    const summary = summarizeKeepers(rows, deployment);
    expect(summary.totalFills).toBe(3);
    expect(summary.projectKeys).toBe(2);
    expect(summary.projectFills).toBe(3);
    expect(summary.totalFeesXlm).toBe(5_812_981n);
    expect(summary.totalFeesUsdc).toBe(226_604n);
    const row2 = summary.keepers.find((k) => k.address === keeper2);
    const row3 = summary.keepers.find((k) => k.address === keeper3);
    expect(row2).toMatchObject({ label: "Project testnet key 2", fills: 1, kind: "project" });
    expect(row2?.feesXlm).toBe(3_375_009n);
    expect(row3?.feesXlm).toBe(2_437_972n);
    expect(row3?.feesUsdc).toBe(226_604n);
    expect(row3?.networkXlm).toBe(165_924n);
  });

  it("labels an unknown signer as a testnet account, not a project keeper key", () => {
    const summary = summarizeKeepers([fill({ keeper: "GUNKNOWN" })], deployment);
    expect(summary.keepers[0]).toMatchObject({ label: "Testnet account", kind: "other" });
    expect(summary.projectKeys).toBe(0);
  });
});
