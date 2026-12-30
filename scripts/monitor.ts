import "dotenv/config";
import { evaluateMonitor, loadMonitorRows } from "../apps/web/lib/monitor.js";
import { postAlert } from "../apps/web/lib/monitor-alert.js";
import { openStore } from "../apps/keeper/src/db.js";

/**
 * Missed-fill and stuck-pending monitor.
 *
 * Reads the cache store (shared Postgres when DATABASE_URL is set, else local
 * SQLite), prints a JSON summary, and exits 1 when any error finding exists
 * (missed fill, stuck pending tx, stale keeper). If ALERT_WEBHOOK_URL is set,
 * posts the summary to that webhook when a problem exists. The webhook URL is
 * a secret: keep it in the environment, never in the repo.
 */
async function main(): Promise<void> {
  const dataDir = process.env.DATA_DIR ?? "./data";
  const now = Math.floor(Date.now() / 1000);
  const db = await openStore({
    dataDir,
    databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  });
  let rows;
  try {
    rows = await loadMonitorRows(db);
  } finally {
    await db.close();
  }
  const summary = evaluateMonitor(rows, now, {
    graceSecs: Number(process.env.MONITOR_GRACE_SECS ?? "120"),
    pendingTimeoutSecs: Number(process.env.MONITOR_PENDING_TIMEOUT_SECS ?? "300"),
    staleKeeperSecs: Number(process.env.MONITOR_STALE_KEEPER_SECS ?? "900"),
  });

  console.log(JSON.stringify(summary, null, 2));

  if (!summary.ok && process.env.ALERT_WEBHOOK_URL) {
    const result = await postAlert(process.env.ALERT_WEBHOOK_URL, summary);
    if (!result.ok) console.error(`alert webhook failed: ${result.error ?? result.status}`);
  }

  process.exit(summary.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(`[monitor] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
