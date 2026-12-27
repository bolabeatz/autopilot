import { describe, expect, it } from "vitest";
import {
  applySlippageDown,
  computeOracleFloor,
  expectedOut,
  keeperFee,
  minOutFor,
  netAfterKeeperFee,
  normalizePrice,
} from "../math.js";

describe("normalizePrice", () => {
  it("normalizes the measured Reflector XLM/USD price from 14 to 7 decimals", () => {
    // spike S3: raw 11158471646884 with 14 decimals -> 0.1115847 USD
    expect(normalizePrice(11_158_471_646_884n, 14)).toBe(1_115_847n);
  });

  it("rounds down when reducing decimals", () => {
    expect(normalizePrice(99_983_887_556_396n, 14)).toBe(9_998_388n);
    expect(normalizePrice(19_999_999n, 8)).toBe(1_999_999n);
  });

  it("scales up when the feed has fewer than 7 decimals", () => {
    expect(normalizePrice(12345n, 5)).toBe(1_234_500n);
    expect(normalizePrice(1n, 7)).toBe(1n);
  });

  it("rejects a non-positive price", () => {
    expect(() => normalizePrice(0n, 14)).toThrow();
    expect(() => normalizePrice(-1n, 14)).toThrow();
  });
});

describe("expectedOut", () => {
  const PRICE7 = 1_000_000n; // 0.1 quote per XLM

  it("sells XLM: amount * price7 / 1e7", () => {
    // 10 XLM at 0.10 = 1 TUSDC
    expect(expectedOut(100_000_000n, PRICE7, true)).toBe(10_000_000n);
  });

  it("buys XLM: amount * 1e7 / price7", () => {
    // 1 TUSDC at 0.10 = 10 XLM
    expect(expectedOut(10_000_000n, PRICE7, false)).toBe(100_000_000n);
  });

  it("rounds down", () => {
    expect(expectedOut(3n, PRICE7, true)).toBe(0n);
    expect(expectedOut(1n, 9_999_999n, true)).toBe(0n);
    // 1 raw quote at price 3e6 -> 3.333... XLM -> 3 (round down)
    expect(expectedOut(1n, 3_000_000n, false)).toBe(3n);
  });

  it("rejects non-positive inputs", () => {
    expect(() => expectedOut(0n, PRICE7, true)).toThrow();
    expect(() => expectedOut(10n, 0n, true)).toThrow();
  });
});

describe("applySlippageDown / computeOracleFloor", () => {
  it("applies default and max slippage, rounding down", () => {
    expect(applySlippageDown(10_000_000n, 100)).toBe(9_900_000n);
    expect(applySlippageDown(10_000_000n, 200)).toBe(9_800_000n);
    expect(applySlippageDown(10_000_000n, 0)).toBe(10_000_000n);
    expect(applySlippageDown(999n, 100)).toBe(989n);
  });

  it("rejects slippage above the 200 bps hard cap", () => {
    expect(() => applySlippageDown(10_000_000n, 201)).toThrow();
    expect(() => applySlippageDown(10_000_000n, -1)).toThrow();
  });

  it("computes the sell-XLM floor", () => {
    expect(computeOracleFloor(100_000_000n, 1_000_000n, true, 100)).toBe(9_900_000n);
  });

  it("computes the buy-XLM floor with the inverted price", () => {
    // 1 TUSDC -> 10 XLM -> floor at 100 bps = 9.9 XLM
    expect(computeOracleFloor(10_000_000n, 1_000_000n, false, 100)).toBe(99_000_000n);
  });
});

describe("minOutFor", () => {
  it("returns the larger of quote output and oracle floor", () => {
    expect(minOutFor(9_950_000n, 9_900_000n)).toBe(9_950_000n);
    expect(minOutFor(9_800_000n, 9_900_000n)).toBe(9_900_000n);
    expect(minOutFor(9_900_000n, 9_900_000n)).toBe(9_900_000n);
  });
});

describe("keeperFee / netAfterKeeperFee", () => {
  it("takes the fee share from the output, rounding down", () => {
    expect(keeperFee(10_000_000n, 25)).toBe(25_000n);
    expect(netAfterKeeperFee(10_000_000n, 25)).toBe(9_975_000n);
    expect(keeperFee(10_000_000n, 100)).toBe(100_000n);
    expect(keeperFee(999n, 25)).toBe(2n);
    expect(keeperFee(10_000_000n, 0)).toBe(0n);
  });

  it("rejects a fee above the 100 bps hard cap", () => {
    expect(() => keeperFee(10_000_000n, 101)).toThrow();
    expect(() => keeperFee(10_000_000n, -1)).toThrow();
  });
});
