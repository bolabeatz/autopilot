export const BPS_DENOM = 10_000n;
export const PRICE_DECIMALS = 7;
export const PRICE_SCALE = 10_000_000n; // 10^7
export const MAX_SLIPPAGE_BPS = 200;
export const MAX_KEEPER_FEE_BPS = 100;

function pow10(exp: number): bigint {
  if (!Number.isInteger(exp) || exp < 0 || exp > 38) {
    throw new Error(`invalid exponent: ${exp}`);
  }
  return 10n ** BigInt(exp);
}

/** Convert a raw oracle price to 7 decimals, rounding down. */
export function normalizePrice(rawPrice: bigint, decimals: number): bigint {
  if (rawPrice <= 0n) {
    throw new Error("raw price must be positive");
  }
  if (decimals >= PRICE_DECIMALS) {
    return rawPrice / pow10(decimals - PRICE_DECIMALS);
  }
  return rawPrice * pow10(PRICE_DECIMALS - decimals);
}

/**
 * Expected output at the oracle price, before slippage, rounding down.
 * Sell XLM: amountIn * price7 / 1e7.
 * Buy XLM: amountIn * 1e7 / price7.
 */
export function expectedOut(amountIn: bigint, price7: bigint, sellXlm: boolean): bigint {
  if (amountIn <= 0n) {
    throw new Error("amountIn must be positive");
  }
  if (price7 <= 0n) {
    throw new Error("price7 must be positive");
  }
  if (sellXlm) {
    return (amountIn * price7) / PRICE_SCALE;
  }
  return (amountIn * PRICE_SCALE) / price7;
}

/** Apply slippage and round the floor down. */
export function applySlippageDown(expected: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new Error(`invalid slippage bps: ${slippageBps}`);
  }
  const keep = BPS_DENOM - BigInt(slippageBps);
  return (expected * keep) / BPS_DENOM;
}

/** Lowest acceptable token_out for an order run, from the oracle price. */
export function computeOracleFloor(
  amountIn: bigint,
  price7: bigint,
  sellXlm: boolean,
  slippageBps: number,
): bigint {
  return applySlippageDown(expectedOut(amountIn, price7, sellXlm), slippageBps);
}

/** min_out = max(quote output, oracle floor). */
export function minOutFor(quoteOut: bigint, oracleFloor: bigint): bigint {
  return quoteOut > oracleFloor ? quoteOut : oracleFloor;
}

/** Keeper fee taken from the swap output, in bps, rounding down (same math as the vault). */
export function keeperFee(amountOut: bigint, feeBps: number): bigint {
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_KEEPER_FEE_BPS) {
    throw new Error(`invalid keeper fee bps: ${feeBps}`);
  }
  if (amountOut <= 0n) return 0n;
  return (amountOut * BigInt(feeBps)) / BPS_DENOM;
}

/** What the owner receives after the keeper fee is taken from the swap output. */
export function netAfterKeeperFee(amountOut: bigint, feeBps: number): bigint {
  return amountOut - keeperFee(amountOut, feeBps);
}
