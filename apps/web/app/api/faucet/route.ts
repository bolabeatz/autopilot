import { z } from "zod";
import { Address, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { buildInvoke, FRIENDBOT_URL, submitSigned } from "@autopilot/sdk";
import {
  adminSecret,
  errorMessage,
  getDeployment,
  getServer,
  isDemoRequest,
} from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  address: z.string().regex(/^G[A-Z2-7]{55}$/, "address must be an account address (G...)"),
  asset: z.enum(["xlm", "tusdc"]),
});

const TUSDC_AMOUNT = 500n * 10_000_000n; // 500 TUSDC (test token), 7 decimals

/** Testnet-only demo faucet: Friendbot XLM for fees, or mint test TUSDC as the issuer. */
export async function POST(req: Request) {
  if (!isDemoRequest(req)) {
    return Response.json(
      { error: "faucet is local-only. Use localhost or set DEMO_TICK_TOKEN and send x-demo-tick-token." },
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

    if (asset === "xlm") {
      const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(address)}`);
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
      "mint",
      [
        Address.fromString(address).toScVal(),
        nativeToScVal(TUSDC_AMOUNT, { type: "i128" }),
      ],
    );
    tx.sign(admin);
    const result = await submitSigned(server, tx);
    if (result.status !== "SUCCESS") {
      return Response.json(
        {
          error: `mint failed (does the wallet have the TUSDC trustline?): ${result.error ?? result.status}`,
        },
        { status: 400 },
      );
    }
    return Response.json({
      ok: true,
      hash: result.hash,
      message: "Minted 500 test TUSDC (test token, no value)",
    });
  } catch (err) {
    return Response.json({ error: errorMessage(err, 300) }, { status: 400 });
  }
}
