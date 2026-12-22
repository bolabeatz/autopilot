import { runHealthChecks } from "@/lib/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const result = await runHealthChecks();
    return Response.json(result, { status: 200 });
  } catch (err) {
    return Response.json(
      { ok: false, checks: [], error: err instanceof Error ? err.message : "health check failed" },
      { status: 500 },
    );
  }
}
