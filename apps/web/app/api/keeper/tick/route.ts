import { createChainCtx } from "@autopilot/keeper/chain";
import { tick } from "@autopilot/keeper/loop";
import {
  aquariusUrl,
  demoMaxOrderXlm,
  errorMessage,
  getDb,
  getDeployment,
  isDemoRequest,
  keeperSecret,
} from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Run one keeper cycle now. Local demo only: localhost or a matching `x-demo-tick-token` header. */
export async function POST(req: Request) {
  if (!isDemoRequest(req)) {
    return Response.json(
      { error: "keeper tick is local-only. Use localhost or set DEMO_TICK_TOKEN and send x-demo-tick-token." },
      { status: 403 },
    );
  }
  try {
    const secret = keeperSecret();
    if (!secret) {
      return Response.json({ error: "KEEPER_SECRET is not set in .env" }, { status: 400 });
    }
    const deployment = getDeployment();
    const db = getDb();
    const chain = createChainCtx({
      rpcUrl: deployment.rpcUrl,
      aquariusUrl: aquariusUrl(),
      networkPassphrase: deployment.networkPassphrase,
      keeperSecret: secret,
    });
    const logs: string[] = [];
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
