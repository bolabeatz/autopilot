import { TESTNET_PASSPHRASE } from "@autopilot/sdk";
import type { SmartAccountTickRow, Store } from "@autopilot/keeper/db";
import { formatUnits, isContractId } from "./format";

export const DEFAULT_SMART_ACCOUNT_TICKS_LIMIT = 20;
export const MAX_SMART_ACCOUNT_TICKS_LIMIT = 100;

export interface SmartAccountTicksQuery {
  policy: string | null;
  limit: number;
}

function singleParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_SMART_ACCOUNT_TICKS_LIMIT;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`limit must be an integer from 1 to ${MAX_SMART_ACCOUNT_TICKS_LIMIT}`);
  }
  const limit = Number(text);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SMART_ACCOUNT_TICKS_LIMIT) {
    throw new Error(`limit must be an integer from 1 to ${MAX_SMART_ACCOUNT_TICKS_LIMIT}`);
  }
  return limit;
}

/** The operator view is testnet-only, like the smart-account policy path. */
export function assertTestnetTicksView(source: Record<string, string | undefined> = process.env): void {
  const network = source.STELLAR_NETWORK?.trim() || "testnet";
  if (network !== "testnet") {
    throw new Error("smart-account tick view is testnet-only");
  }
  const passphrase = source.NETWORK_PASSPHRASE?.trim() || TESTNET_PASSPHRASE;
  if (passphrase !== TESTNET_PASSPHRASE) {
    throw new Error("smart-account tick view is testnet-only");
  }
}

export function parseSmartAccountTicksQuery(
  input: { policy?: string | string[]; limit?: string | string[] },
  env: Record<string, string | undefined> = process.env,
): SmartAccountTicksQuery {
  assertTestnetTicksView(env);
  const limit = parseLimit(singleParam(input.limit));
  const policy =
    singleParam(input.policy)?.trim() || env.SMART_ACCOUNT_POLICY?.trim() || "";
  if (!policy) return { policy: null, limit };
  if (!isContractId(policy)) {
    throw new Error("policy must be a contract address (C...)");
  }
  return { policy, limit };
}

export async function loadSmartAccountTicks(
  db: Pick<Store, "getSmartAccountTicks">,
  policy: string,
  limit: number,
): Promise<SmartAccountTickRow[]> {
  return db.getSmartAccountTicks(policy, limit);
}

/** Format a stored raw integer amount with the 7 decimals used by the testnet pair. */
export function formatSmartAccountAmount(raw: string | null): string {
  if (raw === null || raw === "") return "—";
  if (raw === "0") return "0";
  try {
    return formatUnits(raw, 7, 7);
  } catch {
    return raw;
  }
}
