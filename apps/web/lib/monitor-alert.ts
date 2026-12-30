import type { MonitorSummary } from "./monitor";

export interface MonitorAlertPayload {
  text: string;
  content: string;
  summary: MonitorSummary;
}

export interface PostAlertResult {
  ok: boolean;
  status?: number;
  error?: string;
}

/** Payload shape for common webhooks: `text` (Slack-style) and `content` (Discord-style). */
export function alertPayload(summary: MonitorSummary): MonitorAlertPayload {
  const line = `Autopilot monitor: ${summary.findings.length} finding(s), ${summary.missedFills} missed fill(s), ${summary.stuckPending} stuck pending`;
  return { text: line, content: line, summary };
}

export function isHttpUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * POST an alert summary to a webhook URL. Never logs or returns the URL;
 * the URL is a secret that lives only in environment variables.
 */
export async function postAlert(
  webhookUrl: string,
  summary: MonitorSummary,
  fetchImpl: typeof fetch = fetch,
): Promise<PostAlertResult> {
  if (!isHttpUrl(webhookUrl)) {
    return { ok: false, error: "webhook URL is not a valid http(s) URL" };
  }
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(alertPayload(summary)),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `webhook answered HTTP ${res.status}` };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
