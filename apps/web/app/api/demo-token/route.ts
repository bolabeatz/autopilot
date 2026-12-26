import { demoEndpointsEnabled, demoToken, errorMessage } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Give the local dashboard the demo token for the faucet and "Run keeper now" buttons.
 * Only answers the dashboard page itself (same-origin browser request); the token is
 * never returned to cross-site callers. On a public host the demo endpoints are off
 * by default and this route answers `{ enabled: false, token: null }`.
 */
export async function GET(req: Request) {
  try {
    if (!demoEndpointsEnabled()) {
      return Response.json({ enabled: false, token: null });
    }
    const token = demoToken();
    if (!token) {
      return Response.json(
        { error: "DEMO_TICK_TOKEN is not set. Run `npm run demo` to generate it." },
        { status: 503 },
      );
    }
    const site = (req.headers.get("sec-fetch-site") ?? "").toLowerCase();
    const origin = req.headers.get("origin");
    let sameOrigin = site === "same-origin";
    if (!sameOrigin && origin) {
      try {
        sameOrigin = new URL(origin).host.toLowerCase() === (req.headers.get("host") ?? "").toLowerCase();
      } catch {
        sameOrigin = false;
      }
    }
    if (!sameOrigin) {
      return Response.json({ error: "demo token is available to the local dashboard only" }, { status: 403 });
    }
    return Response.json({ enabled: true, token });
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 500 });
  }
}
