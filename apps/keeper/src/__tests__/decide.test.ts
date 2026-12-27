import { describe, expect, it } from "vitest";
import type { AquariusQuote, Order, OraclePrice } from "@autopilot/sdk";
import {
  decideOrder,
  isPendingBlocking,
  shouldRecordWaiting,
  triggerConditionMet,
} from "../decide.js";

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const QUOTE = "CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ";

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 1n,
    kind: "dca",
    tokenIn: XLM,
    tokenOut: QUOTE,
    amountIn: 100_000_000n, // 10 XLM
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

const NOW = 1_000_060;
const PRICE: OraclePrice = {
  price7: 1_000_000n, // 0.10
  updatedAt: NOW,
  rawPrice: 10_000_000_000_000n,
  decimals: 14,
};

function makeQuote(overrides: Partial<AquariusQuote> = {}): AquariusQuote {
  return {
    success: true,
    swapChainXdr: "AAAA",
    amount: 10_000_000n,
    amountWithFee: 9_970_000n,
    pools: ["CAOY"],
    tokensAddresses: [XLM, QUOTE],
    ...overrides,
  };
}

describe("decideOrder - DCA", () => {
  it("returns not_due before next_run_at", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW - 1,
      price: PRICE,
      quote: makeQuote(),
      xlmToken: XLM,
    });
    expect(decision).toEqual({ action: "not_due", orderId: 1n });
  });

  it("executes when due with min_out = max(quote, floor)", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: PRICE,
      quote: makeQuote(),
      xlmToken: XLM,
    });
    // quote 9_970_000 > floor 9_900_000
    expect(decision).toEqual({
      action: "execute",
      orderId: 1n,
      minOut: 9_970_000n,
      swapChainXdr: "AAAA",
    });
  });

  it("waits with price_off_market when the quote is below the oracle floor", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: PRICE,
      quote: makeQuote({ amountWithFee: 9_000_000n }),
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({
      action: "skip",
      reason: "price_off_market",
    });
  });

  it("waits when the keeper fee would push the net output below the oracle floor", () => {
    // Quote 9_910_000 is above the 9_900_000 floor, but a 25 bps fee (24_775)
    // leaves 9_885_225, below the floor. The vault would revert, so wait.
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: PRICE,
      quote: makeQuote({ amountWithFee: 9_910_000n }),
      keeperFeeBps: 25,
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "skip", reason: "price_off_market" });
  });

  it("executes when the net output after the keeper fee stays above the floor", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: PRICE,
      quote: makeQuote({ amountWithFee: 9_950_000n }),
      keeperFeeBps: 25,
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "execute", minOut: 9_950_000n });
  });

  it("skips with stale_oracle when the price is older than 300 s", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: { ...PRICE, updatedAt: NOW - 301 },
      quote: makeQuote(),
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "skip", reason: "stale_oracle" });
  });

  it("skips with stale_oracle when the timestamp is too far in the future", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: { ...PRICE, updatedAt: NOW + 61 },
      quote: makeQuote(),
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "skip", reason: "stale_oracle" });
  });

  it("skips with no_route when there is no quote", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: PRICE,
      quote: makeQuote({ success: false, swapChainXdr: null }),
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "skip", reason: "no_route" });
  });

  it("skips with insufficient_balance when the vault lacks token_in", () => {
    const decision = decideOrder({
      order: makeOrder(),
      now: NOW,
      price: PRICE,
      quote: makeQuote(),
      tokenInBalance: 99_999_999n,
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "skip", reason: "insufficient_balance" });
  });

  it("enforces the DEMO_MAX_ORDER_XLM soft cap for sell-XLM orders", () => {
    const big = makeOrder({ amountIn: 21_000_000_000n, remainingIn: 21_000_000_000n });
    const decision = decideOrder({
      order: big,
      now: NOW,
      price: PRICE,
      quote: makeQuote(),
      maxOrderXlm: 20,
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "skip", reason: "order_too_large" });
  });

  it("uses the inverted floor for buy-XLM orders", () => {
    // Spend 1 TUSDC (10_000_000 raw) -> 10 XLM; floor 100 bps = 99_000_000 raw XLM.
    const order = makeOrder({
      tokenIn: QUOTE,
      tokenOut: XLM,
      amountIn: 10_000_000n,
      remainingIn: 30_000_000n,
    });
    const decision = decideOrder({
      order,
      now: NOW,
      price: PRICE,
      quote: makeQuote({ amountWithFee: 99_500_000n }),
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "execute", minOut: 99_500_000n });
  });
});

describe("decideOrder - trigger", () => {
  const trigger = (overrides: Partial<Order> = {}) =>
    makeOrder({ kind: "trigger", nextRunAt: 0, remainingIn: 100_000_000n, ...overrides });

  it("waits without an attempt row when the trigger is not met", () => {
    const decision = decideOrder({
      order: trigger({ triggerDir: "above", triggerPrice: 1_100_000n }),
      now: NOW,
      price: PRICE,
      quote: makeQuote(),
      xlmToken: XLM,
    });
    expect(decision).toEqual({ action: "wait_trigger", orderId: 1n });
  });

  it("executes a stop-loss when price <= target", () => {
    const decision = decideOrder({
      order: trigger({ triggerDir: "below", triggerPrice: 1_000_000n }),
      now: NOW,
      price: PRICE,
      quote: makeQuote(),
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "execute", minOut: 9_970_000n });
  });

  it("rejects an expired trigger", () => {
    const decision = decideOrder({
      order: trigger({ expiresAt: NOW - 1 }),
      now: NOW,
      price: PRICE,
      quote: makeQuote(),
      xlmToken: XLM,
    });
    expect(decision).toMatchObject({ action: "skip", reason: "expired" });
  });

  it("triggerConditionMet covers above and below", () => {
    expect(triggerConditionMet("above", 1_000_000n, 1_000_000n)).toBe(true);
    expect(triggerConditionMet("above", 999_999n, 1_000_000n)).toBe(false);
    expect(triggerConditionMet("below", 1_000_000n, 1_000_000n)).toBe(true);
    expect(triggerConditionMet("below", 1_000_001n, 1_000_000n)).toBe(false);
  });
});

describe("backoff and pending window", () => {
  it("does not record the same waiting reason within 60 s", () => {
    const last = { at: 1000, result: "waiting", reason: "stale_oracle" };
    expect(shouldRecordWaiting(last, "stale_oracle", 1030)).toBe(false);
    expect(shouldRecordWaiting(last, "no_route", 1030)).toBe(true);
    expect(shouldRecordWaiting(last, "stale_oracle", 1060)).toBe(true);
    expect(shouldRecordWaiting(null, "stale_oracle", 1000)).toBe(true);
  });

  it("does not suppress a waiting row after an ok or failed attempt", () => {
    expect(shouldRecordWaiting({ at: 1000, result: "ok", reason: null }, "no_route", 1001)).toBe(true);
    expect(shouldRecordWaiting({ at: 1000, result: "failed", reason: "tx_failed" }, "no_route", 1001)).toBe(true);
  });

  it("blocks resend while a pending hash is younger than 60 s", () => {
    expect(isPendingBlocking(1000, 1059)).toBe(true);
    expect(isPendingBlocking(1000, 1060)).toBe(false);
    expect(isPendingBlocking(null, 1000)).toBe(false);
  });
});
