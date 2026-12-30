import { describe, expect, it } from "vitest";
import { evaluateMonitor, type MonitorOrderRow } from "../monitor";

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

describe("evaluateMonitor", () => {
  it("reports a missed fill when a due DCA run has no fill past the grace window", () => {
    const result = evaluateMonitor([row()], 1_000 + 121);
    expect(result.ok).toBe(false);
    expect(result.dueOrders).toBe(1);
    expect(result.missedFills).toBe(1);
    expect(result.findings.map((f) => f.kind)).toContain("missed_fill");
  });

  it("does not report a missed fill inside the grace window or before the run is due", () => {
    expect(evaluateMonitor([row()], 1_000 + 120).missedFills).toBe(0);
    expect(evaluateMonitor([row()], 999).dueOrders).toBe(0);
  });

  it("accepts a run with an ok fill at or after nextRunAt, even if the cache still shows it active", () => {
    const result = evaluateMonitor(
      [row({ lastAttemptAt: 1_001, lastAttemptResult: "ok", lastOkAt: 1_001 })],
      1_000 + 600,
    );
    expect(result.missedFills).toBe(0);
    expect(result.ok).toBe(true);
  });

  it("counts a waiting row as not filled and still reports the missed fill", () => {
    const result = evaluateMonitor(
      [row({ lastAttemptAt: 1_050, lastAttemptResult: "waiting", lastAttemptReason: "stale_oracle" })],
      1_000 + 130,
    );
    expect(result.missedFills).toBe(1);
    expect(result.findings[0]?.detail).toContain("stale_oracle");
  });

  it("reports a stale keeper for a due order with no attempt in the window", () => {
    const result = evaluateMonitor([row()], 1_000 + 901);
    const kinds = result.findings.map((f) => f.kind);
    expect(kinds).toContain("stale_keeper");
    expect(result.ok).toBe(false);
  });

  it("reports a stuck pending transaction older than the timeout", () => {
    const result = evaluateMonitor(
      [row({ status: "active", nextRunAt: 2_000, lastAttemptAt: 1_000, lastAttemptResult: "pending" })],
      1_000 + 301,
    );
    expect(result.stuckPending).toBe(1);
    expect(result.findings.some((f) => f.kind === "stuck_pending" && f.severity === "error")).toBe(true);
  });

  it("does not report a fresh pending attempt as stuck", () => {
    const result = evaluateMonitor(
      [row({ nextRunAt: 2_000, lastAttemptAt: 1_000, lastAttemptResult: "pending" })],
      1_000 + 30,
    );
    expect(result.stuckPending).toBe(0);
    expect(result.ok).toBe(true);
  });

  it("ignores inactive orders and does not treat triggers as missed DCA fills", () => {
    const result = evaluateMonitor(
      [
        row({ status: "completed" }),
        row({ kind: "trigger", nextRunAt: 0 }),
      ],
      10_000,
    );
    expect(result.activeOrders).toBe(1);
    expect(result.missedFills).toBe(0);
    expect(result.ok).toBe(true);
  });

  it("warns on an active trigger past its expiry without failing the check", () => {
    const result = evaluateMonitor(
      [
        row({
          kind: "trigger",
          nextRunAt: 0,
          remainingIn: 10_000_000n,
          amountIn: 10_000_000n,
          expiresAt: 900,
        }),
      ],
      1_000,
    );
    expect(result.ok).toBe(true);
    expect(result.findings[0]?.kind).toBe("expired_trigger");
    expect(result.findings[0]?.severity).toBe("warn");
  });
});
