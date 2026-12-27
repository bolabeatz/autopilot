import { z } from "zod";
import { Address, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { buildInvoke, FRIENDBOT_URL, submitSigned } from "@autopilot/sdk";
import {
  adminSecret,
  demoEndpointsEnabled,
  errorMessage,
  getDeployment,
  getServer,
  isDemoRequest,
} from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  address: z.string().regex(/^G[A-Z2-7]{55}$/, "address must be an account address (G...)"),
  asset: z.enum(["xlm", "usdc"]),
});

const SEND_AMOUNT = 500n * 10_000_000n; // 500 testnet USDC, 7 decimals
/** Per-address limits for the demo faucet (in-memory, reset on server restart). */
const MAX_SEND_PER_ADDRESS = 2n * SEND_AMOUNT; // 1,000 testnet USDC per address
const SEND_COOLDOWN_SECS = 600;
const FRIENDBOT_COOLDOWN_SECS = 60;

interface FaucetState {
  sent: Map<string, { lastAt: number; total: bigint }>;
  friendbot: Map<string, number>;
}

const faucetStore = globalThis as unknown as { __autopilotFaucet?: FaucetState };
const faucetState: FaucetState = (faucetStore.__autopilotFaucet ??= {
  sent: new Map(),
  friendbot: new Map(),
});

/**
 * Testnet-only demo faucet: Friendbot XLM for fees, or send testnet USDC from the
 * faucet account. The official testnet USDC issuer key is not ours, so the faucet
 * cannot mint; `npm run seed` keeps the faucet account supplied with a USDC reserve.
 */
export async function POST(req: Request) {
  if (!demoEndpointsEnabled()) {
    return Response.json(
      { error: "demo endpoints are off on this host (public host or DEMO_ENDPOINTS=0)" },
      { status: 403 },
    );
  }
  if (!isDemoRequest(req)) {
    return Response.json(
      {
        error:
          "faucet needs the demo token. Run `npm run demo` (it sets DEMO_TICK_TOKEN) or set DEMO_TICK_TOKEN and send x-demo-tick-token.",
      },
      { status: 403 },
    );
  }
  try {
    const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "bad input" }, { status: 400 });
    }
    const { address, asset } = parsed.data;
    const deployment = getDeployment();
    const server = getServer(deployment);
    const quoteCode = deployment.quoteAsset.code;

    const now = Math.floor(Date.now() / 1000);

    if (asset === "xlm") {
      const last = faucetState.friendbot.get(address);
      if (last && now - last < FRIENDBOT_COOLDOWN_SECS) {
        return Response.json(
          { error: `Friendbot was already called for this address; wait ${FRIENDBOT_COOLDOWN_SECS - (now - last)} s` },
          { status: 429 },
        );
      }
      const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(address)}`);
      if (res.ok) faucetState.friendbot.set(address, now);
      if (!res.ok) {
        return Response.json({ error: `Friendbot failed with HTTP ${res.status}` }, { status: 502 });
      }
      for (let i = 0; i < 15; i += 1) {
        try {
          await server.getAccount(address);
          return Response.json({ ok: true, message: "Friendbot sent test XLM (testnet only)" });
        } catch {
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
      return Response.json({ ok: true, message: "Friendbot accepted the request; XLM may arrive shortly" });
    }

    const record = faucetState.sent.get(address);
    if (record) {
      if (now - record.lastAt < SEND_COOLDOWN_SECS) {
        return Response.json(
          { error: `testnet ${quoteCode} was already sent to this address; wait ${SEND_COOLDOWN_SECS - (now - record.lastAt)} s` },
          { status: 429 },
        );
      }
      if (record.total + SEND_AMOUNT > MAX_SEND_PER_ADDRESS) {
        return Response.json(
          { error: `this address reached the demo faucet limit of 1,000 testnet ${quoteCode}` },
          { status: 429 },
        );
      }
    }

    const secret = adminSecret();
    if (!secret) {
      return Response.json({ error: "ADMIN_SECRET is not set in .env" }, { status: 400 });
    }
    const admin = Keypair.fromSecret(secret);
    const tx = await buildInvoke(
      server,
      deployment.networkPassphrase,
      admin.publicKey(),
      deployment.quoteAsset.sac,
      "transfer",
      [
        Address.fromString(admin.publicKey()).toScVal(),
        Address.fromString(address).toScVal(),
        nativeToScVal(SEND_AMOUNT, { type: "i128" }),
      ],
    );
    tx.sign(admin);
    const result = await submitSigned(server, tx);
    if (result.status !== "SUCCESS") {
      return Response.json(
        {
          error: `transfer failed (does the wallet have the ${quoteCode} trustline, and is the faucet funded by npm run seed?): ${result.error ?? result.status}`,
        },
        { status: 400 },
      );
    }
    faucetState.sent.set(address, {
      lastAt: now,
      total: (record?.total ?? 0n) + SEND_AMOUNT,
    });
    return Response.json({
      ok: true,
      hash: result.hash,
      message: `Sent 500 testnet ${quoteCode} (no real value)`,
    });
  } catch (err) {
    return Response.json({ error: errorMessage(err, 300) }, { status: 400 });
  }
}
