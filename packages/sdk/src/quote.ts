import { DEFAULT_AQUARIUS_API_URL } from "./addresses.js";
import type { AquariusQuote } from "./types.js";

type FetchLike = typeof fetch;

interface RawFindPath {
  success?: unknown;
  swap_chain_xdr?: unknown;
  amount?: unknown;
  amount_with_fee?: unknown;
  pools?: unknown;
  tokens_addresses?: unknown;
}

function toBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  throw new Error(`Aquarius quote: invalid ${field}`);
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

/**
 * Fetch a quote from the Aquarius external API v2 (`POST /find-path/`).
 * Returns `{ success: false }` when there is no route.
 */
export async function getAquariusQuote(
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
  options: { apiUrl?: string; fetchImpl?: FetchLike } = {},
): Promise<AquariusQuote> {
  const apiUrl = (options.apiUrl ?? DEFAULT_AQUARIUS_API_URL).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;

  const res = await fetchImpl(`${apiUrl}/find-path/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token_in_address: tokenIn,
      token_out_address: tokenOut,
      amount: amountIn.toString(),
    }),
  });
  if (!res.ok) {
    throw new Error(`Aquarius quote failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as RawFindPath;

  if (body.success !== true) {
    return {
      success: false,
      swapChainXdr: null,
      amount: 0n,
      amountWithFee: 0n,
      pools: [],
      tokensAddresses: [],
    };
  }

  if (typeof body.swap_chain_xdr !== "string" || body.swap_chain_xdr.length === 0) {
    throw new Error("Aquarius quote: missing swap_chain_xdr");
  }
  if (body.amount === undefined || body.amount_with_fee === undefined) {
    throw new Error("Aquarius quote: missing amount fields");
  }

  return {
    success: true,
    swapChainXdr: body.swap_chain_xdr,
    amount: toBigInt(body.amount, "amount"),
    amountWithFee: toBigInt(body.amount_with_fee, "amount_with_fee"),
    pools: toStringArray(body.pools),
    tokensAddresses: toStringArray(body.tokens_addresses),
  };
}
