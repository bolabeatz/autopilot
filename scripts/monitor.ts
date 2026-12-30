import "dotenv/config";
import { evaluateMonitor, loadMonitorRows } from "../apps/web/lib/monitor.js";
import { openDb } from "../apps/keeper/src/db.js";

/**
 * Missed-fill and stuck-pending monitor.
 *
 * Reads the local SQLite cache, prints a JSON summary, and exits 1 when any
 * error finding exists (missed fill, stuck pending tx, stale keeper). If
 * ALERT_WEBHOOK_URL is set, posts the summary to that webhook when a problem
 * exists. The webhook URL is a secret: keep it in the environment, never in
 * the repo.
 */
async function main(): Promise<void> {
  const dataDir = process.env.DATA_DIR ?? "./data";
  const now = Math.floor(Date.now() / 1000);
  const db = openDb(dataDir);
  const summary = evaluateMonitor(loadMonitorRows(db), now, {
    graceSecs: Number(process.env.MONITOR_GRACE_SECS ?? "120"),
    pendingTimeoutSecs: Number(process.env.MONITOR_PENDING_TIMEOUT_SECS ?? "300"),
    staleKeeperSecs: Number(process.env.MONITOR_STALE_KEEPER_SECS ?? "900"),
  });
  db.close();

  console.log(JSON.stringify(summary, null, 2));

  if (!summary.ok && process.env.ALERT_WEBHOOK_URL) {
    try {
      const res = await fetch(process.env.ALERT_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: `Autopilot monitor: ${summary.findings.length} finding(s), ${summary.missedFills} missed fill(s), ${summary.stuckPending} stuck pending`,
          content: `Autopilot monitor: ${summary.findings.length} finding(s), ${summary.missedFills} missed fill(s), ${summary.stuckPending} stuck pending`,
          summary,
        }),
      });
      if (!res.ok) console.error(`alert webhook answered HTTP ${res.status}`);
    } catch (err) {
      console.error(`alert webhook failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  process.exit(summary.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(`[monitor] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
