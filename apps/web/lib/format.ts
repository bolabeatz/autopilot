export const DECIMALS = 7;
export const RAW = 10_000_000n;
export const QUOTE_CODE = "USDC";
export const XLM_CODE = "XLM";
export const TX_EXPLORER = "https://stellar.expert/explorer/testnet/tx/";
export const CONTRACT_EXPLORER = "https://stellar.expert/explorer/testnet/contract/";
/** Testnet demo vault from the 2026-12-28 live-site walkthrough; used for the one-click read-only view. */
export const DEMO_VAULT = "CCPRLNVCSEPCJFBHB3DZD4INQZWBQJ7FLA5HAHFFLUCKYPU3JCTCWOP4";

/** Parse a decimal string (max 7 decimals) into raw units. No floating point for money. */
export function parseUnits(value: string, decimals = DECIMALS): bigint {
  const text = value.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error(`invalid amount: ${value}`);
  const [whole, frac = ""] = text.split(".");
  if (frac.length > decimals) throw new Error(`too many decimals (max ${decimals})`);
  return BigInt(whole + frac.padEnd(decimals, "0"));
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Expected output at the oracle price, before slippage, rounding down (same math as the vault). */
export function expectedOut(amountIn: bigint, price7: bigint, sellXlm: boolean): bigint {
  if (amountIn <= 0n) throw new Error("amountIn must be positive");
  if (price7 <= 0n) throw new Error("price7 must be positive");
  return sellXlm ? (amountIn * price7) / RAW : (amountIn * RAW) / price7;
}

/** Fee of the demo concentrated Aquarius pool (0.10%), same as the pool seed setting. */
export const POOL_FEE_BPS = 10;
/** Hard cap for order slippage (2.00%), same as the vault and the SDK. */
export const MAX_SLIPPAGE_BPS = 200;

/** Pool output estimate: expected output at the pool price minus the 0.10% demo pool fee, rounding down. */
export function poolQuoteOut(amountIn: bigint, poolPrice7: bigint, sellXlm: boolean): bigint {
  const gross = expectedOut(amountIn, poolPrice7, sellXlm);
  return (gross * BigInt(10_000 - POOL_FEE_BPS)) / 10_000n;
}

/** Oracle floor for one order run: expected output at the oracle price minus slippage, rounding down. */
export function oracleFloorOut(
  amountIn: bigint,
  price7: bigint,
  sellXlm: boolean,
  slippageBps: number,
): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new Error(`invalid slippage bps: ${slippageBps}`);
  }
  const expected = expectedOut(amountIn, price7, sellXlm);
  return (expected * BigInt(10_000 - slippageBps)) / 10_000n;
}

/** Format raw units as a decimal string with at most `maxFrac` decimals. */
export function formatUnits(raw: bigint | string, decimals = DECIMALS, maxFrac = 4): string {
  const value = typeof raw === "bigint" ? raw : BigInt(raw);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const text = abs.toString().padStart(decimals + 1, "0");
  const whole = text.slice(0, text.length - decimals);
  let frac = text.slice(text.length - decimals).slice(0, maxFrac).replace(/0+$/, "");
  if (frac.length === 0) frac = "0";
  return `${negative ? "-" : ""}${groupThousands(whole)}.${frac}`;
}

/** Format a 7-decimal price as "0.1000 USDC per XLM". */
export function formatPrice(price7: bigint | string): string {
  return `${formatUnits(price7, DECIMALS, 4)} ${QUOTE_CODE} per XLM`;
}

export function formatSigned(price7: bigint | string): string {
  return `${formatUnits(price7, DECIMALS, 4)} ${QUOTE_CODE} per XLM`;
}

export function shortAddr(addr: string, left = 4, right = 4): string {
  if (addr.length <= left + right + 3) return addr;
  return `${addr.slice(0, left)}…${addr.slice(-right)}`;
}

export function shortHash(hash: string): string {
  return hash.length <= 14 ? hash : `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}

export function timeText(unixSecs: number): string {
  if (!unixSecs) return "—";
  return new Date(unixSecs * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

/** Plain words for keeper attempt reasons. */
export function reasonText(reason: string | null): string {
  if (!reason) return "";
  const map: Record<string, string> = {
    stale_oracle: "waiting: oracle price is stale",
    no_route: "waiting: no swap route",
    price_off_market: "waiting: pool price is off market",
    expired: "expired",
    insufficient_balance: "waiting: add funds to the vault",
    simulation_failed: "waiting: simulation failed",
    send_failed: "waiting: send failed",
    rpc_error: "waiting: network error",
    pending_timeout: "pending: not confirmed yet",
    pending: "pending: not confirmed yet",
    order_too_large: "skipped: order is above the demo size limit",
    dry_run: "dry run: nothing was sent",
    tx_failed: "failed: transaction failed",
  };
  return map[reason] ?? reason.replace(/_/g, " ");
}

export function isContractId(value: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(value);
}

export function isAccountId(value: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(value);
}

/** Plain message from an Error or an error-like object (some wallets throw plain objects). */
export function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return fallback;
}
