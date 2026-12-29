import { decodeEvent, type DecodedEvent } from "@autopilot/sdk";
import type { Db, VaultRow } from "./db.js";
import { getKv, hasOkAttempt, insertAttempt, setKv } from "./db.js";
import type { ChainCtx } from "./chain.js";

/**
 * Keeper history rebuilt from chain events.
 *
 * Every fill emits `order_executed` from the vault. Reading those events means
 * the attempts table survives a cold start or a lost SQLite file: the chain is
 * the source of truth, SQLite is only a cache. Waiting/failed rows stay local.
 */

/** Stellar testnet RPC scans at most about 10k ledgers from `startLedger` per call. */
const LEDGERS_PER_SCAN = 10_000;
/** Stay inside the RPC event retention window (about 120,960 ledgers on testnet). */
const HISTORY_WINDOW_LEDGERS = 119_000;
/** Cold start catch-up cap per call (about 7 days of ledgers in 12 scans). */
const MAX_SCANS_PER_CALL = 12;
/**
 * Re-scan this many ledgers behind the stored cursor on each call. The RPC can
 * return a ledger's events only after a later tick has already scanned that
 * ledger; without the overlap the cursor would move past the fill and the ok
 * attempt would never be added. About 10 minutes of ledgers at 5 s each.
 * Re-scanned fills are skipped by tx hash, so the overlap adds no duplicates.
 */
export const RESCAN_OVERLAP_LEDGERS = 120;

/** Earliest order creation time (unix seconds) from a list of orders, or null. */
export function earliestOrderAt(orders: Array<{ createdAt: number }>): number | null {
  let min: number | null = null;
  for (const order of orders) {
    if (order.createdAt > 0 && (min === null || order.createdAt < min)) min = order.createdAt;
  }
  return min;
}

/**
 * First ledger to scan when there is no stored cursor. Fills can only happen after
 * the vault's first order exists, so estimate from the earliest known activity time.
 * Stellar ledgers close about every 5 s; keep a 1,000-ledger safety margin and stay
 * inside the RPC event retention window.
 */
export function coldStartLedger(latestSeq: number, now: number, activeSince: number): number {
  const windowStart = Math.max(1, latestSeq - HISTORY_WINDOW_LEDGERS);
  const ageSecs = Math.max(0, now - activeSince);
  const estimate = latestSeq - Math.ceil(ageSecs / 5) - 1_000;
  return Math.max(windowStart, Math.min(latestSeq, estimate));
}

export interface ExecutedRow {
  onchainId: bigint;
  at: number;
  txHash: string;
  amountIn: bigint | null;
  amountOut: bigint | null;
  minOut: bigint | null;
  oraclePrice: bigint | null;
}

function bigOrNull(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" || typeof value === "string") {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

/** Pure: turn decoded vault events into filled-attempt rows (only `order_executed`). */
export function executedRowsFromEvents(events: DecodedEvent[], fallbackAt: number): ExecutedRow[] {
  const rows: ExecutedRow[] = [];
  for (const event of events) {
    if (event.name !== "order_executed") continue;
    const onchainId = bigOrNull(event.topics[0]);
    if (onchainId === null || !event.txHash) continue;
    const parsed = event.ledgerClosedAt ? Date.parse(event.ledgerClosedAt) : Number.NaN;
    const at = Number.isFinite(parsed) ? Math.floor(parsed / 1000) : fallbackAt;
    rows.push({
      onchainId,
      at,
      txHash: event.txHash,
      amountIn: bigOrNull(event.data.amount_in),
      amountOut: bigOrNull(event.data.amount_out),
      minOut: bigOrNull(event.data.min_out),
      oraclePrice: bigOrNull(event.data.oracle_price),
    });
  }
  return rows;
}

/**
 * Read `order_executed` events for one vault from RPC and add any fill that is
 * not already in the attempts table as an `ok` row. Best effort: callers catch
 * errors so a history read never blocks order execution.
 */
export async function syncVaultHistory(
  db: Db,
  chain: ChainCtx,
  vault: Pick<VaultRow, "id" | "contract_id" | "created_at">,
  opts: { now?: () => number; firstOrderAt?: number | null } = {},
): Promise<number> {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const latest = await chain.server.getLatestLedger();
  const latestSeq = latest.sequence;
  const key = `history_ledger:${vault.contract_id}`;
  const stored = Number(getKv(db, key) ?? "0");
  const windowStart = Math.max(1, latestSeq - HISTORY_WINDOW_LEDGERS);
  // On a cold start, do not scan ledgers from before the vault had any orders.
  // vault.created_at is the cache insert time, which can be much later than the
  // vault's first fill (for example on a host cold start); use the earliest order
  // creation time when it is known.
  const activityAt =
    opts.firstOrderAt && opts.firstOrderAt > 0
      ? Math.min(vault.created_at, opts.firstOrderAt)
      : vault.created_at;
  const firstStart = coldStartLedger(latestSeq, now(), activityAt);
  // Start a little behind the stored cursor so a fill event that the RPC
  // returned late is still found on the next tick.
  let start =
    Number.isSafeInteger(stored) && stored > 0
      ? Math.max(1, stored + 1 - RESCAN_OVERLAP_LEDGERS)
      : firstStart;
  if (start < windowStart) start = windowStart;

  let added = 0;
  let scans = 0;
  const seen = new Set<string>();
  while (start <= latestSeq && scans < MAX_SCANS_PER_CALL) {
    const end = Math.min(latestSeq, start + LEDGERS_PER_SCAN - 1);
    const res = await chain.server.getEvents({
      startLedger: start,
      endLedger: end,
      filters: [{ type: "contract", contractIds: [vault.contract_id] }],
      limit: 100,
    });
    const rows = executedRowsFromEvents(res.events.map(decodeEvent), now());
    for (const row of rows) {
      const dedupe = `${row.onchainId}:${row.txHash}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      if (hasOkAttempt(db, vault.id, row.txHash)) continue;
      insertAttempt(db, {
        vaultId: vault.id,
        onchainId: row.onchainId,
        at: row.at,
        result: "ok",
        txHash: row.txHash,
        amountIn: row.amountIn,
        amountOut: row.amountOut,
        minOut: row.minOut,
        oraclePrice: row.oraclePrice,
      });
      added += 1;
    }
    scans += 1;
    start = end + 1;
    setKv(db, key, String(end));
  }
  return added;
}
