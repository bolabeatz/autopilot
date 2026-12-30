import { z } from "zod";
import { Transaction, TransactionBuilder, scValToNative, type FeeBumpTransaction } from "@stellar/stellar-sdk";
import {
  checkFeeBumpPolicy,
  checkSponsorQuota,
  needsFeeBump,
  recordSponsorUse,
  wrapFeeBump,
  type SponsorQuotaState,
} from "@/lib/fee-bump";
import { deploySecret, errorMessage, getDb, getDeployment, getServer, nowSecs } from "@/lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ xdr: z.string().min(10) });

/** Sponsor use per server instance (in memory). */
const sponsorStore = globalThis as unknown as { __autopilotSponsor?: SponsorQuotaState };
const sponsorState: SponsorQuotaState = (sponsorStore.__autopilotSponsor ??= {
  perAddress: new Map(),
  day: [],
});

const TX_RESULT_TEXT: Record<string, string> = {
  txTooEarly: "transaction is not valid yet; check the device clock",
  txTooLate: "transaction expired before it was submitted; try again",
  txBadSeq: "account sequence number is out of date; reload and try again",
  txBadAuth: "the wallet signature is not valid for this account",
  txInsufficientBalance: "the account needs more test XLM to pay the network fee",
  txNoAccount: "the account does not exist yet; get test XLM first",
  txInsufficientFee: "the network fee is too low",
  txMalformed: "the transaction is malformed",
  txFailed: "the transaction failed on-chain (a vault check or the swap failed)",
};

/** Turn the RPC TransactionResult into a short, plain message. Never show raw XDR to the user. */
function submitErrorText(errorResult: unknown): string {
  const type =
    errorResult && typeof errorResult === "object"
      ? (errorResult as { result?: { type?: unknown } }).result?.type
      : undefined;
  if (typeof type === "string") {
    return TX_RESULT_TEXT[type] ?? `transaction rejected by the network (${type})`;
  }
  return "transaction rejected by the network";
}

/** Submit a wallet-signed transaction and wait for the ledger result. */
export async function POST(req: Request) {
  try {
    const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return Response.json({ error: "xdr is required" }, { status: 400 });

    const deployment = getDeployment();
    const passphrase = deployment.networkPassphrase;
    const server = getServer(deployment);
    const decoded = TransactionBuilder.fromXDR(parsed.data.xdr, passphrase);
    if (!(decoded instanceof Transaction)) {
      return Response.json({ error: "fee-bump transactions are not supported" }, { status: 400 });
    }
    if (decoded.signatures.length === 0) {
      return Response.json({ error: "transaction is not signed" }, { status: 400 });
    }

    let submitTx: Transaction | FeeBumpTransaction = decoded;
    if (needsFeeBump(decoded)) {
      const db = await getDb();
      const allowed = await checkFeeBumpPolicy(decoded, {
        factory: deployment.factory,
        vaultOwner: async (contractId) => (await db.getVaultByContractId(contractId))?.owner ?? null,
      });
      if (!allowed.ok) {
        return Response.json({ error: `fee bump rejected: ${allowed.reason}` }, { status: 400 });
      }
      const sponsorSecret = deploySecret();
      if (!sponsorSecret) {
        return Response.json(
          { error: "the testnet fee sponsor is not set; add DEPLOY_SECRET to .env" },
          { status: 400 },
        );
      }
      const nowMs = Date.now();
      const quota = checkSponsorQuota(sponsorState, decoded.source, nowMs);
      if (!quota.ok) {
        return Response.json({ error: `fee bump rejected: ${quota.reason}` }, { status: 429 });
      }
      submitTx = wrapFeeBump(decoded, sponsorSecret, passphrase);
      recordSponsorUse(sponsorState, decoded.source, nowMs);
    }

    const sent = await server.sendTransaction(submitTx);
    if (sent.status === "ERROR") {
      return Response.json(
        { hash: sent.hash, status: "FAILED", error: submitErrorText(sent.errorResult) },
        { status: 200 },
      );
    }

    let final;
    try {
      final = await server.pollTransaction(sent.hash, { attempts: 25 });
    } catch {
      return Response.json({ hash: sent.hash, status: "PENDING", error: "not confirmed yet" });
    }
    if (final.status === "FAILED") {
      return Response.json({ hash: sent.hash, status: "FAILED", error: "transaction failed" });
    }
    if (final.status !== "SUCCESS") {
      return Response.json({ hash: sent.hash, status: "PENDING", error: "not confirmed yet" });
    }

    const full = await server.getTransaction(sent.hash);
    const returnValue = full.status === "SUCCESS" && full.returnValue ? scValToNative(full.returnValue) : null;
    let vault: string | null = null;
    if (
      typeof returnValue === "string" &&
      /^C[A-Z2-7]{55}$/.test(returnValue) &&
      /^G[A-Z2-7]{55}$/.test(decoded.source)
    ) {
      // factory.create_vault returned the new vault address: cache it for the owner.
      vault = returnValue;
      const db = await getDb();
      await db.upsertVault({ contractId: vault, owner: decoded.source, now: nowSecs() });
    }
    return Response.json({ hash: sent.hash, status: "SUCCESS", vault });
  } catch (err) {
    return Response.json({ error: errorMessage(err, 300) }, { status: 400 });
  }
}
