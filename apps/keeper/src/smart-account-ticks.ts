import { Address } from "@stellar/stellar-sdk";
import type { SmartAccountTickRow } from "./db.js";

export interface SmartAccountTicksOptions {
  policy: string;
  limit: number;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 500;

function parsePolicy(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("--policy or SMART_ACCOUNT_POLICY is required");
  try {
    if (Address.fromString(trimmed).type === "contract") return trimmed;
  } catch {
    // Fall through to the address error below.
  }
  throw new Error("--policy must be a contract address (C...)");
}

function parseLimit(value: string): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error("--limit must be a positive integer");
  const limit = Number(trimmed);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error(`--limit must be between 1 and ${MAX_LIMIT}`);
  }
  return limit;
}

export function parseSmartAccountTicksArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): SmartAccountTicksOptions {
  let policyValue = env.SMART_ACCOUNT_POLICY ?? "";
  let limit = DEFAULT_LIMIT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--policy") policyValue = argv[++i] ?? "";
    else if (arg.startsWith("--policy=")) policyValue = arg.slice("--policy=".length);
    else if (arg === "--limit") limit = parseLimit(argv[++i] ?? "");
    else if (arg.startsWith("--limit=")) limit = parseLimit(arg.slice("--limit=".length));
    else throw new Error(`unknown argument: ${arg}`);
  }
  return { policy: parsePolicy(policyValue), limit };
}

export function formatSmartAccountTick(row: SmartAccountTickRow): string {
  return [
    new Date(row.at * 1000).toISOString(),
    row.action,
    `reason=${row.reason ?? "-"}`,
    `swap=${row.swap_hash ?? "-"}`,
    `fee=${row.fee_hash ?? "-"}`,
    `min_out=${row.min_out ?? "-"}`,
    `fee_amount=${row.fee_amount ?? "-"}`,
  ].join(" ");
}

export function formatSmartAccountTicks(
  policy: string,
  rows: SmartAccountTickRow[],
  backend: string,
): string[] {
  const lines = [
    `[smart-account ticks] testnet only, read-only store view (${backend})`,
    `[smart-account ticks] policy ${policy}, ${rows.length} row(s) (newest first)`,
  ];
  for (const row of rows) lines.push(formatSmartAccountTick(row));
  return lines;
}
