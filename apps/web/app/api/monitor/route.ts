import { evaluateMonitor, loadMonitorRows } from "@/lib/monitor";
import { errorMessage, getDb } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Read-only missed-fill monitor for uptime checks and alert jobs. */
export async function GET() {
  try {
    const db = await getDb();
    const now = Math.floor(Date.now() / 1000);
    const summary = evaluateMonitor(await loadMonitorRows(db), now);
    return Response.json(summary, { status: summary.ok ? 200 : 503 });
  } catch (err) {
    return Response.json({ ok: false, error: errorMessage(err) }, { status: 500 });
  }
}
