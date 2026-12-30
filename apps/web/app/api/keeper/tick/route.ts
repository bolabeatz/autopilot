import { createChainCtx } from "@autopilot/keeper/chain";
import { tick } from "@autopilot/keeper/loop";
import { discoverVaults } from "@autopilot/keeper/sync";
import {
  aquariusUrl,
  demoEndpointsEnabled,
  demoMaxOrderXlm,
  errorMessage,
  getDb,
  getDeployment,
  isDemoRequest,
  isKeeperTickRequest,
  keeperSecret,
} from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Run one keeper cycle now.
 * Local demo: needs the matching `x-demo-tick-token` header (DEMO_TICK_TOKEN).
 * Public host: the Netlify scheduled function sends `x-keeper-tick-token` (KEEPER_TICK_TOKEN).
 * Fails closed: with neither token the route answers 403.
 */
export async function POST(req: Request) {
  const demoOk = demoEndpointsEnabled() && isDemoRequest(req);
  const keeperOk = isKeeperTickRequest(req);
  if (!demoOk && !keeperOk) {
    return Response.json(
      {
        error: demoEndpointsEnabled()
          ? "keeper tick needs the demo token. Run `npm run demo` (it sets DEMO_TICK_TOKEN) or set DEMO_TICK_TOKEN and send x-demo-tick-token."
          : "keeper tick needs the keeper token. The scheduled keeper on this host sends x-keeper-tick-token.",
      },
      { status: 403 },
    );
  }
  try {
    const secret = keeperSecret();
    if (!secret) {
      return Response.json({ error: "KEEPER_SECRET is not set in .env" }, { status: 400 });
    }
    const deployment = getDeployment();
    const db = await getDb();
    const chain = createChainCtx({
      rpcUrl: deployment.rpcUrl,
      aquariusUrl: aquariusUrl(),
      networkPassphrase: deployment.networkPassphrase,
      keeperSecret: secret,
    });
    const logs: string[] = [];
    try {
      const added = await discoverVaults(db, chain, deployment.factory);
      if (added > 0) logs.push(`discovered ${added} vault(s) from the factory`);
    } catch (err) {
      logs.push(`vault discovery failed: ${errorMessage(err)}`);
    }
    const summary = await tick(db, chain, {
      maxOrderXlm: demoMaxOrderXlm(),
      dryRun: process.env.KEEPER_DRY_RUN === "1",
      log: (line) => logs.push(line),
    });
    return Response.json({ summary, logs });
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 500 });
  }
}
