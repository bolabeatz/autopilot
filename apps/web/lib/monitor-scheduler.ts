import {
  DEFAULT_MISSED_GRACE_SECS,
  DEFAULT_PENDING_TIMEOUT_SECS,
  DEFAULT_STALE_KEEPER_SECS,
  evaluateMonitor,
  loadMonitorRows,
  type MonitorOptions,
  type MonitorOrderRow,
  type MonitorSummary,
} from "./monitor";
import { isHttpUrl, postAlert } from "./monitor-alert";

export const DEFAULT_MONITOR_INTERVAL_MS = 15 * 60 * 1000;
export const MIN_MONITOR_INTERVAL_MS = 10_000;
export const DEFAULT_MONITOR_INITIAL_DELAY_MS = 15_000;

function parsePositive(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/**
 * The in-process monitor schedule runs on the Railway web service by default
 * (Railway sets RAILWAY_ENVIRONMENT / RAILWAY_SERVICE_ID). Set
 * MONITOR_SCHEDULE=0 to turn it off, or MONITOR_SCHEDULE=1 to turn it on
 * elsewhere. Serverless hosts stay off unless forced.
 */
export type MonitorEnv = Record<string, string | undefined>;

export function monitorScheduleEnabled(env: MonitorEnv = process.env): boolean {
  if (env.MONITOR_SCHEDULE === "0") return false;
  if (env.MONITOR_SCHEDULE === "1") return true;
  if (env.VERCEL === "1" || env.NETLIFY === "true" || env.SITE_ID) return false;
  return Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_SERVICE_ID);
}

export function monitorIntervalMs(env: MonitorEnv = process.env): number {
  const parsed = parsePositive(env.MONITOR_INTERVAL_MS, DEFAULT_MONITOR_INTERVAL_MS);
  return Math.max(MIN_MONITOR_INTERVAL_MS, parsed);
}

export function monitorInitialDelayMs(env: MonitorEnv = process.env): number {
  if (env.MONITOR_INITIAL_DELAY_MS === "0") return 0;
  return parsePositive(env.MONITOR_INITIAL_DELAY_MS, DEFAULT_MONITOR_INITIAL_DELAY_MS);
}

export function monitorThresholds(env: MonitorEnv = process.env): MonitorOptions {
  return {
    graceSecs: parsePositive(env.MONITOR_GRACE_SECS, DEFAULT_MISSED_GRACE_SECS),
    pendingTimeoutSecs: parsePositive(
      env.MONITOR_PENDING_TIMEOUT_SECS,
      DEFAULT_PENDING_TIMEOUT_SECS,
    ),
    staleKeeperSecs: parsePositive(env.MONITOR_STALE_KEEPER_SECS, DEFAULT_STALE_KEEPER_SECS),
  };
}

export interface ScheduledCheckOptions {
  env?: MonitorEnv;
  log?: (line: string) => void;
  loadRows?: () => MonitorOrderRow[] | Promise<MonitorOrderRow[]>;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

/** Run one monitor check, log the result, and post to ALERT_WEBHOOK_URL on error findings. */
export async function runScheduledCheck(
  opts: ScheduledCheckOptions = {},
): Promise<MonitorSummary> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((line: string) => console.log(line));
  const now = opts.now ? opts.now() : Math.floor(Date.now() / 1000);

  let rows: MonitorOrderRow[];
  if (opts.loadRows) {
    rows = await opts.loadRows();
  } else {
    const { getDb } = await import("./server");
    rows = await loadMonitorRows(await getDb());
  }

  const summary = evaluateMonitor(rows, now, monitorThresholds(env));
  log(
    `[monitor] check: active=${summary.activeOrders} due=${summary.dueOrders} missed=${summary.missedFills} stuck=${summary.stuckPending} findings=${summary.findings.length} ok=${summary.ok}`,
  );
  for (const finding of summary.findings) {
    log(
      `[monitor] ${finding.severity}: ${finding.kind} vault=${finding.vault} order=${finding.orderId ?? "-"} ${finding.detail}`,
    );
  }

  if (!summary.ok) {
    const webhookUrl = env.ALERT_WEBHOOK_URL?.trim();
    if (!webhookUrl) {
      log("[monitor] alert not sent: ALERT_WEBHOOK_URL is not set");
    } else if (!isHttpUrl(webhookUrl)) {
      log("[monitor] alert not sent: ALERT_WEBHOOK_URL is not a valid http(s) URL");
    } else {
      const result = await postAlert(webhookUrl, summary, opts.fetchImpl);
      if (result.ok) {
        log(`[monitor] alert posted (HTTP ${result.status})`);
      } else {
        log(`[monitor] alert failed: ${result.error ?? "unknown error"}`);
      }
    }
  }
  return summary;
}

interface SchedulerState {
  started?: boolean;
  timer?: ReturnType<typeof setInterval>;
  initialTimer?: ReturnType<typeof setTimeout>;
  stop?: () => void;
}

const globalState = globalThis as unknown as { __autopilotMonitorScheduler?: SchedulerState };

/**
 * Start the in-process monitor schedule once per server process.
 * Returns a stop function, or null when the schedule is off or already started.
 */
export function startMonitorSchedule(
  env: MonitorEnv = process.env,
): (() => void) | null {
  const state = (globalState.__autopilotMonitorScheduler ??= {});
  if (state.started) return state.stop ?? null;
  if (!monitorScheduleEnabled(env)) return null;

  const intervalMs = monitorIntervalMs(env);
  const initialDelayMs = monitorInitialDelayMs(env);
  const log = (line: string) => console.log(line);
  state.started = true;
  log(
    `[monitor] schedule enabled: first check in ${initialDelayMs} ms, then every ${intervalMs} ms`,
  );

  const run = () => {
    void runScheduledCheck({ env, log }).catch((err) => {
      log(`[monitor] check failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  state.initialTimer = setTimeout(() => {
    run();
    state.timer = setInterval(run, intervalMs);
    state.timer.unref?.();
  }, initialDelayMs);
  state.initialTimer.unref?.();

  state.stop = () => {
    if (state.initialTimer) clearTimeout(state.initialTimer);
    if (state.timer) clearInterval(state.timer);
    state.started = false;
    state.timer = undefined;
    state.initialTimer = undefined;
  };
  return state.stop;
}
