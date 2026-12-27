import { z } from "zod";
import {
  Asset,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  cancelOrder,
  createDca,
  createTrigger,
  createVault,
  deposit,
  setPaused,
  withdraw,
} from "@autopilot/sdk";
import { withFeeBumpFallback } from "@/lib/fee-bump";
import { errorMessage, getDeployment, getServer } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const gAddr = z.string().regex(/^G[A-Z2-7]{55}$/, "source must be an account address (G...)");
const cAddr = z.string().regex(/^C[A-Z2-7]{55}$/, "vault must be a contract address (C...)");
const amount = z.string().regex(/^\d+$/, "amount must be a whole number of raw units");
const token = z.string().regex(/^C[A-Z2-7]{55}$/, "token must be a contract address (C...)");
const bps = z.number().int().min(0).max(200);
const positive = (v: string) => BigInt(v) > 0n;

const schemas = {
  create_vault: z.object({
    action: z.literal("create_vault"),
    source: gAddr,
    maxSlippageBps: bps.default(100),
  }),
  trust_tusdc: z.object({
    action: z.literal("trust_tusdc"),
    source: gAddr,
  }),
  deposit: z.object({ action: z.literal("deposit"), source: gAddr, vault: cAddr, asset: token, amount }),
  withdraw: z.object({ action: z.literal("withdraw"), source: gAddr, vault: cAddr, asset: token, amount }),
  create_dca: z.object({
    action: z.literal("create_dca"),
    source: gAddr,
    vault: cAddr,
    tokenIn: token,
    tokenOut: token,
    amountPerRun: amount,
    totalBudget: amount,
    intervalSecs: z.number().int().min(60),
    maxSlippageBps: bps,
  }),
  create_trigger: z.object({
    action: z.literal("create_trigger"),
    source: gAddr,
    vault: cAddr,
    tokenIn: token,
    tokenOut: token,
    amountIn: amount,
    triggerPrice: amount,
    direction: z.enum(["above", "below"]),
    expiresAt: z.number().int().min(0),
    maxSlippageBps: bps,
  }),
  cancel_order: z.object({
    action: z.literal("cancel_order"),
    source: gAddr,
    vault: cAddr,
    orderId: amount,
  }),
  set_paused: z.object({
    action: z.literal("set_paused"),
    source: gAddr,
    vault: cAddr,
    paused: z.boolean(),
  }),
} as const;

type Action = keyof typeof schemas;

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { action?: string };
    const action = body.action as Action;
    if (!action || !(action in schemas)) {
      return Response.json({ error: "unknown action" }, { status: 400 });
    }
    const parsed = schemas[action].safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
      return Response.json({ error: `${where}${issue?.message ?? "bad input"}` }, { status: 400 });
    }
    const input = parsed.data;
    const deployment = getDeployment();
    const server = withFeeBumpFallback(getServer(deployment));
    const passphrase = deployment.networkPassphrase;
    const { xlm } = deployment;
    const quoteSac = deployment.quoteAsset.sac;

    const assertPair = (tokenIn: string, tokenOut: string) => {
      const ok = (tokenIn === xlm && tokenOut === quoteSac) || (tokenIn === quoteSac && tokenOut === xlm);
      if (!ok) throw new Error(`only the XLM / ${deployment.quoteAsset.code} pair is supported`);
    };
    const assertAsset = (asset: string) => {
      if (asset !== xlm && asset !== quoteSac) throw new Error(`asset must be XLM or ${deployment.quoteAsset.code}`);
    };

    let tx: Transaction;
    switch (input.action) {
      case "create_vault": {
        tx = await createVault(server, passphrase, input.source, deployment.factory, input.source, {
          maxSlippageBps: input.maxSlippageBps,
          maxOracleAgeSecs: 300,
        });
        break;
      }
      case "trust_tusdc": {
        const account = await server.getAccount(input.source);
        const built = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
          .addOperation(
            Operation.changeTrust({
              asset: new Asset(deployment.quoteAsset.code, deployment.quoteAsset.issuer),
            }),
          )
          .setTimeout(180)
          .build();
        return Response.json({ xdr: built.toXDR() });
      }
      case "deposit": {
        assertAsset(input.asset);
        if (!positive(input.amount)) throw new Error("amount must be positive");
        tx = await deposit(server, passphrase, input.source, input.vault, input.asset, BigInt(input.amount));
        break;
      }
      case "withdraw": {
        assertAsset(input.asset);
        if (!positive(input.amount)) throw new Error("amount must be positive");
        tx = await withdraw(server, passphrase, input.source, input.vault, input.asset, BigInt(input.amount));
        break;
      }
      case "create_dca": {
        assertPair(input.tokenIn, input.tokenOut);
        const perRun = BigInt(input.amountPerRun);
        const budget = BigInt(input.totalBudget);
        if (perRun <= 0n) throw new Error("amount per run must be positive");
        if (budget < perRun) throw new Error("total budget must be at least the amount per run");
        tx = await createDca(server, passphrase, input.source, input.vault, {
          tokenIn: input.tokenIn,
          tokenOut: input.tokenOut,
          amountPerRun: perRun,
          totalBudget: budget,
          intervalSecs: input.intervalSecs,
          maxSlippageBps: input.maxSlippageBps,
        });
        break;
      }
      case "create_trigger": {
        assertPair(input.tokenIn, input.tokenOut);
        const amountIn = BigInt(input.amountIn);
        const triggerPrice = BigInt(input.triggerPrice);
        if (amountIn <= 0n) throw new Error("amount must be positive");
        if (triggerPrice <= 0n) throw new Error("target price must be positive");
        tx = await createTrigger(server, passphrase, input.source, input.vault, {
          tokenIn: input.tokenIn,
          tokenOut: input.tokenOut,
          amountIn,
          triggerPrice,
          direction: input.direction,
          expiresAt: input.expiresAt,
          maxSlippageBps: input.maxSlippageBps,
        });
        break;
      }
      case "cancel_order": {
        const orderId = BigInt(input.orderId);
        if (orderId < 0n) throw new Error("bad order id");
        tx = await cancelOrder(server, passphrase, input.source, input.vault, orderId);
        break;
      }
      case "set_paused": {
        tx = await setPaused(server, passphrase, input.source, input.vault, input.paused);
        break;
      }
    }
    return Response.json({ xdr: tx.toXDR() });
  } catch (err) {
    return Response.json({ error: errorMessage(err, 300) }, { status: 400 });
  }
}
