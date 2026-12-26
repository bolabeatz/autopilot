/**
 * Netlify scheduled function: runs one keeper tick on the public host every minute.
 * It calls the site's own /api/keeper/tick route with the shared KEEPER_TICK_TOKEN.
 * Fails closed: with no token or no site URL it sends nothing.
 */
const TICK_PATH = "/api/keeper/tick";

export default async (req: Request): Promise<void> => {
  const { next_run: nextRun } = (await req.json().catch(() => ({}))) as { next_run?: string };
  const base = process.env.KEEPER_TICK_URL ?? process.env.URL ?? process.env.DEPLOY_PRIME_URL;
  const token = process.env.KEEPER_TICK_TOKEN;
  if (!base || !token) {
    console.error("[keeper-cron] KEEPER_TICK_TOKEN or site URL is missing; tick skipped");
    return;
  }
  try {
    const res = await fetch(new URL(TICK_PATH, base), {
      method: "POST",
      headers: { "content-type": "application/json", "x-keeper-tick-token": token },
      body: "{}",
      signal: AbortSignal.timeout(25_000),
    });
    const text = (await res.text()).slice(0, 400);
    console.log(`[keeper-cron] tick HTTP ${res.status}: ${text}`);
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 160) : "request failed";
    console.error(`[keeper-cron] tick request failed: ${message}`);
  }
  if (nextRun) console.log(`[keeper-cron] next run: ${nextRun}`);
};

export const config = { schedule: "* * * * *" };
