import { describe, expect, it } from "vitest";
import { computeOracleFloor, expectedOut as sdkExpectedOut } from "@autopilot/sdk";
import {
  expectedOut,
  formatUnits,
  MAX_SLIPPAGE_BPS,
  oracleFloorOut,
  parseUnits,
  POOL_FEE_BPS,
  poolQuoteOut,
} from "../format";

// The demo pool price and the Reflector price both sit at 0.1000 TUSDC per XLM here.
const PRICE7 = 1_000_000n;
const TEN_XLM = 100_000_000n;
const ONE_TUSDC = 10_000_000n;

describe("poolQuoteOut", () => {
  it("takes the 0.30% pool fee off the sell-XLM output and rounds down", () => {
    // 10 XLM at 0.1000 = 1 TUSDC gross; minus 0.30% = 0.997 TUSDC.
    expect(POOL_FEE_BPS).toBe(30);
    expect(poolQuoteOut(TEN_XLM, PRICE7, true)).toBe(9_970_000n);
    expect(formatUnits(poolQuoteOut(TEN_XLM, PRICE7, true))).toBe("0.997");
  });

  it("takes the 0.30% pool fee off the buy-XLM output and rounds down", () => {
    // 1 TUSDC at 0.1000 = 10 XLM gross; minus 0.30% = 9.97 XLM.
    expect(poolQuoteOut(ONE_TUSDC, PRICE7, false)).toBe(99_700_000n);
    expect(formatUnits(poolQuoteOut(ONE_TUSDC, PRICE7, false))).toBe("9.97");
  });

  it("rounds down when the fee leaves a fraction of a raw unit", () => {
    // 3 raw XLM at 0.1 = 0 raw TUSDC; the quote never rounds up.
    expect(poolQuoteOut(3n, PRICE7, true)).toBe(0n);
    // 100 raw TUSDC at 0.1 -> 1000 raw XLM gross; fee 3 raw units.
    expect(poolQuoteOut(100n, PRICE7, false)).toBe(997n);
  });

  it("rejects a zero amount or zero pool price (fail closed)", () => {
    expect(() => poolQuoteOut(0n, PRICE7, true)).toThrow();
    expect(() => poolQuoteOut(TEN_XLM, 0n, true)).toThrow();
  });
});

describe("oracleFloorOut", () => {
  it("applies default and max slippage on the sell-XLM side, rounding down", () => {
    // 10 XLM at 0.1000 = 1 TUSDC; 1.00% slippage floor = 0.99 TUSDC.
    expect(oracleFloorOut(TEN_XLM, PRICE7, true, 100)).toBe(9_900_000n);
    expect(oracleFloorOut(TEN_XLM, PRICE7, true, 50)).toBe(9_950_000n);
    expect(oracleFloorOut(TEN_XLM, PRICE7, true, MAX_SLIPPAGE_BPS)).toBe(9_800_000n);
    expect(oracleFloorOut(TEN_XLM, PRICE7, true, 0)).toBe(10_000_000n);
  });

  it("uses the inverted price on the buy-XLM side", () => {
    // 1 TUSDC at 0.1000 = 10 XLM; 1.00% slippage floor = 9.9 XLM.
    expect(oracleFloorOut(ONE_TUSDC, PRICE7, false, 100)).toBe(99_000_000n);
  });

  it("rejects slippage outside 0 to 200 bps, like the vault and the SDK", () => {
    expect(() => oracleFloorOut(TEN_XLM, PRICE7, true, -1)).toThrow(/slippage/);
    expect(() => oracleFloorOut(TEN_XLM, PRICE7, true, 201)).toThrow(/slippage/);
    expect(() => oracleFloorOut(TEN_XLM, PRICE7, true, 100.5)).toThrow(/slippage/);
  });
});

describe("fill preview decision (pool quote against the oracle floor)", () => {
  it("would fill when the pool price equals the oracle price at 1.00% slippage", () => {
    // Pool output 0.997 TUSDC is above the 0.99 TUSDC floor.
    const poolOut = poolQuoteOut(TEN_XLM, PRICE7, true);
    const floor = oracleFloorOut(TEN_XLM, PRICE7, true, 100);
    expect(poolOut > floor).toBe(true);
  });

  it("waits when the pool price is 1% low and slippage is 1.00%", () => {
    // Pool at 0.0990: gross 0.99 TUSDC, minus 0.30% = 0.98703 TUSDC; floor 0.99.
    const poolOut = poolQuoteOut(TEN_XLM, 990_000n, true);
    const floor = oracleFloorOut(TEN_XLM, PRICE7, true, 100);
    expect(poolOut).toBe(9_870_300n);
    expect(poolOut < floor).toBe(true);
  });

  it("would fill a buy after a 0.5% pool price rise at 1.00% slippage", () => {
    // Pool at 0.1005: 1 TUSDC buys 9.95 XLM gross, minus 0.30% = 9.92 XLM; floor 9.9.
    const poolOut = poolQuoteOut(ONE_TUSDC, 1_005_000n, false);
    const floor = oracleFloorOut(ONE_TUSDC, PRICE7, false, 100);
    expect(poolOut).toBe(99_203_979n);
    expect(poolOut > floor).toBe(true);
  });

  it("uses the parsed user amount (10 XLM is 100000000 raw units with 7 decimals)", () => {
    const raw = parseUnits("10");
    expect(raw).toBe(TEN_XLM);
    expect(poolQuoteOut(raw, PRICE7, true)).toBe(poolQuoteOut(TEN_XLM, PRICE7, true));
  });
});

describe("same math as the SDK", () => {
  const prices = [1_000_000n, 111_584n, 9_999_999n, 123_456_789n];
  const amounts = [1n, 7n, 99_999n, TEN_XLM, 123_456_789n];

  it("expectedOut matches the SDK expectedOut", () => {
    for (const price of prices) {
      for (const amount of amounts) {
        for (const sellXlm of [true, false]) {
          expect(expectedOut(amount, price, sellXlm), `amount ${amount} price ${price} sell ${sellXlm}`).toBe(
            sdkExpectedOut(amount, price, sellXlm),
          );
        }
      }
    }
  });

  it("oracleFloorOut matches the SDK computeOracleFloor", () => {
    for (const price of prices) {
      for (const amount of amounts) {
        for (const sellXlm of [true, false]) {
          for (const bps of [0, 50, 100, 200]) {
            expect(
              oracleFloorOut(amount, price, sellXlm, bps),
              `amount ${amount} price ${price} sell ${sellXlm} bps ${bps}`,
            ).toBe(computeOracleFloor(amount, price, sellXlm, bps));
          }
        }
      }
    }
  });
});
