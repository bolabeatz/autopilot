import type { AttemptResult, Db } from "@autopilot/keeper/db";

/** Default grace after a DCA run time before the run counts as a missed fill. */
export const DEFAULT_MISSED_GRACE_SECS = 120;
/** A pending tx older than this is reported as stuck. */
export const DEFAULT_PENDING_TIMEOUT_SECS = 300;
/** An active due order with no attempt in this window reports a stale keeper. */
export const DEFAULT_STALE_KEEPER_SECS = 900;

export interface MonitorOrderRow {
  vault: string;
  orderId: bigint;
  kind: "dca" | "trigger";
  status: "active" | "cancelled" | "completed";
  nextRunAt: number;
  remainingIn: bigint;
  amountIn: bigint;
  intervalSecs: number;
  expiresAt: number;
  lastAttemptAt: number | null;
  lastAttemptResult: AttemptResult | null;
  lastAttemptReason: string | null;
  lastOkAt: number | null;
}

export interface MonitorOptions {
  graceSecs?: number;
  pendingTimeoutSecs?: number;
  staleKeeperSecs?: number;
}

export interface MonitorFinding {
  kind: "missed_fill" | "stuck_pending" | "stale_keeper" | "expired_trigger";
  severity: "warn" | "error";
  vault: string;
  orderId: string | null;
  detail: string;
}

export interface MonitorSummary {
  ok: boolean;
  checkedAt: number;
  activeOrders: number;
  dueOrders: number;
  missedFills: number;
  stuckPending: number;
  findings: MonitorFinding[];
}

/**
 * Pure missed-fill check over cached active orders.
 *
 * - A due DCA run is a missed fill when it is past `nextRunAt + grace` and no
 *   successful fill is recorded at or after `nextRunAt`. A waiting row does not
 *   hide a missed fill; a fill row does.
 * - A pending attempt older than `pendingTimeoutSecs` is a stuck pending tx.
 * - A due order with no attempt for `staleKeeperSecs` reports a stale keeper.
 * - An active trigger past its expiry is a stale cache row (the chain marks it
 *   expired on the next keeper refresh; it is not a missed fill).
 */
export function evaluateMonitor(
  rows: MonitorOrderRow[],
  now: number,
  opts: MonitorOptions = {},
): MonitorSummary {
  const grace = opts.graceSecs ?? DEFAULT_MISSED_GRACE_SECS;
  const pendingTimeout = opts.pendingTimeoutSecs ?? DEFAULT_PENDING_TIMEOUT_SECS;
  const staleKeeper = opts.staleKeeperSecs ?? DEFAULT_STALE_KEEPER_SECS;
  const findings: MonitorFinding[] = [];
  let activeOrders = 0;
  let dueOrders = 0;
  let missedFills = 0;
  let stuckPending = 0;

  for (const row of rows) {
    if (row.status !== "active") continue;
    activeOrders += 1;
    const orderId = row.orderId.toString();

    if (row.kind === "trigger" && row.expiresAt !== 0 && now > row.expiresAt) {
      findings.push({
        kind: "expired_trigger",
        severity: "warn",
        vault: row.vault,
        orderId,
        detail: `trigger expired at ${row.expiresAt}; waiting for the next keeper refresh`,
      });
    }

    if (row.lastAttemptResult === "pending" && row.lastAttemptAt !== null) {
      const age = now - row.lastAttemptAt;
      if (age > pendingTimeout) {
        stuckPending += 1;
        findings.push({
          kind: "stuck_pending",
          severity: "error",
          vault: row.vault,
          orderId,
          detail: `pending attempt is ${age} s old (limit ${pendingTimeout} s)`,
        });
      }
    }

    if (row.kind !== "dca") continue;
    if (row.remainingIn < row.amountIn) continue;
    if (now < row.nextRunAt) continue;
    dueOrders += 1;

    const overdue = now - row.nextRunAt;
    const filledThisRun = row.lastOkAt !== null && row.lastOkAt >= row.nextRunAt;
    if (overdue > grace && !filledThisRun) {
      missedFills += 1;
      const last = row.lastAttemptAt === null
        ? "no attempt recorded"
        : `last attempt ${row.lastAttemptResult}${row.lastAttemptReason ? ` (${row.lastAttemptReason})` : ""} at ${row.lastAttemptAt}`;
      findings.push({
        kind: "missed_fill",
        severity: "error",
        vault: row.vault,
        orderId,
        detail: `DCA run due at ${row.nextRunAt} is ${overdue} s overdue with no fill; ${last}`,
      });
    }

    const lastSeen = row.lastAttemptAt ?? 0;
    if (overdue > staleKeeper && (lastSeen === 0 || now - lastSeen > staleKeeper)) {
      findings.push({
        kind: "stale_keeper",
        severity: "error",
        vault: row.vault,
        orderId,
        detail:
          lastSeen === 0
            ? `DCA run due at ${row.nextRunAt} has no keeper attempt`
            : `no keeper attempt for ${now - lastSeen} s (limit ${staleKeeper} s)`,
      });
    }
  }

  return {
    ok: findings.every((f) => f.severity !== "error"),
    checkedAt: now,
    activeOrders,
    dueOrders,
    missedFills,
    stuckPending,
    findings,
  };
}

/** Load active cached orders with their latest attempt and latest ok fill. */
export async function loadMonitorRows(db: Db): Promise<MonitorOrderRow[]> {
  const candidates = await db.getActiveOrders();
  return Promise.all(
    candidates.map(async ({ vaultContractId, vaultDbId, order }) => {
      const [last, ok] = await Promise.all([
        db.getLastAttempt(vaultDbId, order.id),
        db.getOkAttempt(vaultDbId, order.id),
      ]);
      return {
        vault: vaultContractId,
        orderId: order.id,
        kind: order.kind,
        status: order.status,
        nextRunAt: order.nextRunAt,
        remainingIn: order.remainingIn,
        amountIn: order.amountIn,
        intervalSecs: order.intervalSecs,
        expiresAt: order.expiresAt,
        lastAttemptAt: last?.at ?? null,
        lastAttemptResult: last?.result ?? null,
        lastAttemptReason: last?.reason ?? null,
        lastOkAt: ok?.at ?? null,
      };
    }),
  );
}
