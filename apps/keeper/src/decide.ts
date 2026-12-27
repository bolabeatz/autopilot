import {
  computeOracleFloor,
  isOracleFresh,
  MAX_ORACLE_AGE_SECS,
  minOutFor,
  netAfterKeeperFee,
  type AquariusQuote,
  type Order,
  type OraclePrice,
  type TriggerDir,
} from "@autopilot/sdk";

export type WaitReason =
  | "stale_oracle"
  | "no_route"
  | "price_off_market"
  | "expired"
  | "insufficient_balance"
  | "simulation_failed"
  | "send_failed"
  | "rpc_error"
  | "pending_timeout"
  | "order_too_large"
  | "dry_run";

export type Decision =
  | { action: "execute"; orderId: bigint; minOut: bigint; swapChainXdr: string }
  | { action: "skip"; orderId: bigint; reason: WaitReason; detail?: string }
  | { action: "not_due"; orderId: bigint }
  | { action: "wait_trigger"; orderId: bigint };

export interface DecideInput {
  order: Order;
  now: number;
  price: OraclePrice | null;
  maxOracleAgeSecs?: number;
  quote: AquariusQuote | null;
  tokenInBalance?: bigint;
  /** Soft guard in whole XLM, for sell-XLM orders. */
  maxOrderXlm?: number;
  /** Keeper fee share of the output in bps (from the vault config). */
  keeperFeeBps?: number;
  xlmToken: string;
}

export const WAITING_BACKOFF_SECS = 60;
export const PENDING_WINDOW_SECS = 60;
const RAW_PER_XLM = 10_000_000n;

export function isSellXlm(order: Order, xlmToken: string): boolean {
  return order.tokenIn === xlmToken;
}

export function triggerConditionMet(
  direction: TriggerDir,
  price7: bigint,
  target: bigint,
): boolean {
  return direction === "above" ? price7 >= target : price7 <= target;
}

/**
 * Pure decision for one order. No I/O.
 * Call with `quote: null` first to get `no_route` only after all pre-checks pass;
 * then fetch a fresh quote and call again.
 */
export function decideOrder(input: DecideInput): Decision {
  const { order, now, price, quote } = input;
  const orderId = order.id;

  if (order.status !== "active") {
    return { action: "skip", orderId, reason: "expired", detail: "order is not active" };
  }

  const sellXlm = isSellXlm(order, input.xlmToken);

  if (order.kind === "dca") {
    if (order.remainingIn < order.amountIn) {
      return { action: "skip", orderId, reason: "expired", detail: "budget used up" };
    }
    if (now < order.nextRunAt) {
      return { action: "not_due", orderId };
    }
    if (input.maxOrderXlm !== undefined && sellXlm) {
      const xlmUnits = order.amountIn / RAW_PER_XLM;
      if (xlmUnits > BigInt(input.maxOrderXlm)) {
        return {
          action: "skip",
          orderId,
          reason: "order_too_large",
          detail: `amount ${xlmUnits} XLM is above the soft cap ${input.maxOrderXlm} XLM`,
        };
      }
    }
  } else {
    if (order.expiresAt !== 0 && now > order.expiresAt) {
      return { action: "skip", orderId, reason: "expired" };
    }
  }

  if (!price || !isOracleFresh(price.updatedAt, now, input.maxOracleAgeSecs ?? MAX_ORACLE_AGE_SECS)) {
    return { action: "skip", orderId, reason: "stale_oracle" };
  }

  if (
    order.kind === "trigger" &&
    !triggerConditionMet(order.triggerDir, price.price7, order.triggerPrice)
  ) {
    return { action: "wait_trigger", orderId };
  }

  if (input.tokenInBalance !== undefined && input.tokenInBalance < order.amountIn) {
    return { action: "skip", orderId, reason: "insufficient_balance" };
  }

  if (!quote || !quote.success || !quote.swapChainXdr) {
    return { action: "skip", orderId, reason: "no_route" };
  }
  if (quote.amountWithFee <= 0n) {
    return { action: "skip", orderId, reason: "no_route", detail: "zero quote output" };
  }

  const oracleFloor = computeOracleFloor(
    order.amountIn,
    price.price7,
    sellXlm,
    order.maxSlippageBps,
  );
  const quoteOut = quote.amountWithFee;
  if (oracleFloor > quoteOut) {
    return {
      action: "skip",
      orderId,
      reason: "price_off_market",
      detail: `oracle floor ${oracleFloor} is above quote ${quoteOut}`,
    };
  }

  // The vault pays the keeper fee from the output, then requires the owner's
  // net amount to stay at or above the oracle floor. Wait if the quote fails that.
  const feeBps = input.keeperFeeBps ?? 0;
  const quoteNet = netAfterKeeperFee(quoteOut, feeBps);
  if (oracleFloor > quoteNet) {
    return {
      action: "skip",
      orderId,
      reason: "price_off_market",
      detail: `oracle floor ${oracleFloor} is above quote net ${quoteNet} after the ${feeBps} bps keeper fee`,
    };
  }

  return {
    action: "execute",
    orderId,
    minOut: minOutFor(quoteOut, oracleFloor),
    swapChainXdr: quote.swapChainXdr,
  };
}

export interface LastAttempt {
  at: number;
  result: string;
  reason: string | null;
}

/** No new attempt row for the same order and reason within 60 s. */
export function shouldRecordWaiting(
  last: LastAttempt | null,
  reason: string,
  now: number,
): boolean {
  if (!last) return true;
  if (last.result !== "waiting" || last.reason !== reason) return true;
  return now - last.at >= WAITING_BACKOFF_SECS;
}

/** True while a pending transaction hash is younger than 60 s. */
export function isPendingBlocking(lastPendingAt: number | null, now: number): boolean {
  if (lastPendingAt === null) return false;
  return now - lastPendingAt < PENDING_WINDOW_SECS;
}
