import { z } from "zod";
import {
  computeOracleFloor,
  expectedOut,
  getAquariusQuote,
  isOracleFresh,
  MAX_ORACLE_AGE_SECS,
  minOutFor,
  readOraclePrice,
} from "@autopilot/sdk";
import { aquariusUrl, errorMessage, getDeployment, getServer, readSource } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  token_in: z.string().regex(/^C[A-Z2-7]{55}$/),
  token_out: z.string().regex(/^C[A-Z2-7]{55}$/),
  amount: z.string().regex(/^\d+$/),
  slippage_bps: z.coerce.number().int().min(0).max(200).default(100),
});

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const parsed = querySchema.safeParse({
      token_in: url.searchParams.get("token_in") ?? "",
      token_out: url.searchParams.get("token_out") ?? "",
      amount: url.searchParams.get("amount") ?? "",
      slippage_bps: url.searchParams.get("slippage_bps") ?? "100",
    });
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "bad query" }, { status: 400 });
    }
    const { token_in, token_out, slippage_bps } = parsed.data;
    const amount = BigInt(parsed.data.amount);
    if (amount <= 0n) return Response.json({ error: "amount must be positive" }, { status: 400 });

    const deployment = getDeployment();
    const { xlm } = deployment;
    const quoteAsset = deployment.quoteAsset.sac;
    const pairOk =
      (token_in === xlm && token_out === quoteAsset) || (token_in === quoteAsset && token_out === xlm);
    if (!pairOk) {
      return Response.json({ error: `only the XLM / ${deployment.quoteAsset.code} pair is supported` }, { status: 400 });
    }

    const server = getServer(deployment);
    const source = readSource(deployment);
    const now = Math.floor(Date.now() / 1000);
    const price = await readOraclePrice(server, deployment.oracle, source, {
      networkPassphrase: deployment.networkPassphrase,
    });
    const sellXlm = token_in === xlm;
    const expected = expectedOut(amount, price.price7, sellXlm);
    const floor = computeOracleFloor(amount, price.price7, sellXlm, slippage_bps);
    const quote = await getAquariusQuote(token_in, token_out, amount, { apiUrl: aquariusUrl() });

    return Response.json({
      oracle: {
        price7: price.price7.toString(),
        updatedAt: price.updatedAt,
        ageSecs: now - price.updatedAt,
        fresh: isOracleFresh(price.updatedAt, now, MAX_ORACLE_AGE_SECS),
      },
      amountIn: amount.toString(),
      sellXlm,
      slippageBps: slippage_bps,
      expectedOut: expected.toString(),
      oracleFloor: floor.toString(),
      quote: {
        success: quote.success,
        amount: quote.amount.toString(),
        amountWithFee: quote.amountWithFee.toString(),
      },
      minOut: quote.success ? minOutFor(quote.amountWithFee, floor).toString() : null,
      priceOffMarket: quote.success ? floor > quote.amountWithFee : null,
    });
  } catch (err) {
    return Response.json({ error: errorMessage(err) }, { status: 500 });
  }
}
