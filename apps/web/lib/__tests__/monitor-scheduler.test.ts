import { describe, expect, it } from "vitest";
import type { MonitorOrderRow } from "../monitor";
import { postAlert } from "../monitor-alert";
import {
  monitorIntervalMs,
  monitorScheduleEnabled,
  runScheduledCheck,
} from "../monitor-scheduler";

function row(overrides: Partial<MonitorOrderRow> = {}): MonitorOrderRow {
  return {
    vault: "CVAULT",
    orderId: 1n,
    kind: "dca",
    status: "active",
    nextRunAt: 1_000,
    remainingIn: 200_000_000n,
    amountIn: 100_000_000n,
    intervalSecs: 60,
    expiresAt: 0,
    lastAttemptAt: null,
    lastAttemptResult: null,
    lastAttemptReason: null,
    lastOkAt: null,
    ...overrides,
  };
}

const SECRET_URL = "https://hooks.example.test/services/T000/B000/secret-path-xyz";

function fakeFetch(status = 204) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(status === 204 ? null : "error", { status });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

describe("monitor schedule settings", () => {
  it("turns on for Railway and stays off for serverless hosts unless forced", () => {
    expect(monitorScheduleEnabled({ RAILWAY_ENVIRONMENT: "production" })).toBe(true);
    expect(monitorScheduleEnabled({ RAILWAY_SERVICE_ID: "svc" })).toBe(true);
    expect(monitorScheduleEnabled({})).toBe(false);
    expect(monitorScheduleEnabled({ VERCEL: "1" })).toBe(false);
    expect(monitorScheduleEnabled({ NETLIFY: "true" })).toBe(false);
    expect(monitorScheduleEnabled({ SITE_ID: "site" })).toBe(false);
    expect(
      monitorScheduleEnabled({ RAILWAY_ENVIRONMENT: "production", MONITOR_SCHEDULE: "0" }),
    ).toBe(false);
    expect(monitorScheduleEnabled({ MONITOR_SCHEDULE: "1" })).toBe(true);
  });

  it("uses a 15 minute default and clamps short intervals", () => {
    expect(monitorIntervalMs({})).toBe(900_000);
    expect(monitorIntervalMs({ MONITOR_INTERVAL_MS: "60000" })).toBe(60_000);
    expect(monitorIntervalMs({ MONITOR_INTERVAL_MS: "1000" })).toBe(10_000);
    expect(monitorIntervalMs({ MONITOR_INTERVAL_MS: "not-a-number" })).toBe(900_000);
  });
});

describe("runScheduledCheck", () => {
  it("posts a missed-fill alert to the webhook and never logs the URL", async () => {
    const logs: string[] = [];
    const { calls, impl } = fakeFetch();
    const summary = await runScheduledCheck({
      env: { ALERT_WEBHOOK_URL: SECRET_URL, MONITOR_GRACE_SECS: "60" },
      log: (line) => logs.push(line),
      loadRows: () => [row()],
      now: () => 1_121,
      fetchImpl: impl,
    });
    expect(summary.ok).toBe(false);
    expect(summary.missedFills).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(SECRET_URL);
    expect(String(calls[0]?.body.text)).toContain("1 missed fill(s)");
    expect(calls[0]?.body.content).toBe(calls[0]?.body.text);
    expect(logs.join("\n")).not.toContain("secret-path-xyz");
    expect(logs.join("\n")).not.toContain("hooks.example.test");
    expect(logs.join("\n")).toContain("alert posted (HTTP 204)");
  });

  it("does not post when there are no error findings", async () => {
    const logs: string[] = [];
    const { calls, impl } = fakeFetch();
    const summary = await runScheduledCheck({
      env: { ALERT_WEBHOOK_URL: SECRET_URL },
      log: (line) => logs.push(line),
      loadRows: () => [],
      now: () => 5_000,
      fetchImpl: impl,
    });
    expect(summary.ok).toBe(true);
    expect(calls).toHaveLength(0);
    expect(logs.join("\n")).toContain("ok=true");
  });

  it("logs a clear message when the webhook variable is missing or invalid", async () => {
    const missingLogs: string[] = [];
    const { calls, impl } = fakeFetch();
    await runScheduledCheck({
      env: {},
      log: (line) => missingLogs.push(line),
      loadRows: () => [row()],
      now: () => 1_121,
      fetchImpl: impl,
    });
    expect(calls).toHaveLength(0);
    expect(missingLogs.join("\n")).toContain("ALERT_WEBHOOK_URL is not set");

    const invalidLogs: string[] = [];
    await runScheduledCheck({
      env: { ALERT_WEBHOOK_URL: "not-a-url" },
      log: (line) => invalidLogs.push(line),
      loadRows: () => [row()],
      now: () => 1_121,
      fetchImpl: impl,
    });
    expect(calls).toHaveLength(0);
    expect(invalidLogs.join("\n")).toContain("not a valid http(s) URL");
  });

  it("reports a webhook HTTP error without throwing", async () => {
    const logs: string[] = [];
    const { impl } = fakeFetch(500);
    const summary = await runScheduledCheck({
      env: { ALERT_WEBHOOK_URL: SECRET_URL },
      log: (line) => logs.push(line),
      loadRows: () => [row()],
      now: () => 1_121,
      fetchImpl: impl,
    });
    expect(summary.ok).toBe(false);
    expect(logs.join("\n")).toContain("alert failed: webhook answered HTTP 500");
    expect(logs.join("\n")).not.toContain(SECRET_URL);
  });

  it("postAlert rejects non-http URLs", async () => {
    const { calls, impl } = fakeFetch();
    const result = await postAlert("file:///tmp/hook", await runScheduledCheck({
      env: {},
      log: () => {},
      loadRows: () => [],
      now: () => 1,
      fetchImpl: impl,
    }), impl);
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
