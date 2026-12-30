import {
  Address,
  BASE_FEE,
  Keypair,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  xdr,
  rpc,
} from "@stellar/stellar-sdk";
import { assembleTransaction } from "@stellar/stellar-sdk/rpc";

const UINT32_MAX = 4294967295n;

/** Fixed cap for the testnet fee sponsor: 30,000 XLM in stroops. */
export const FEE_BUMP_MAX_OUTER_FEE_STROOPS = 300_000_000_000n;

/** Fee-sponsor limits (in memory, per server instance): small caps for a public host. */
export const SPONSOR_MAX_PER_ADDRESS_PER_HOUR = 10;
export const SPONSOR_MAX_PER_DAY = 200;

export interface SponsorQuotaState {
  perAddress: Map<string, number[]>;
  day: number[];
}

/** Fail closed when an address or the whole host uses too many fee bumps. */
export function checkSponsorQuota(
  state: SponsorQuotaState,
  source: string,
  nowMs: number,
): { ok: true } | { ok: false; reason: string } {
  const hourAgo = nowMs - 3_600_000;
  const dayAgo = nowMs - 86_400_000;
  state.day = state.day.filter((t) => t > dayAgo);
  if (state.day.length >= SPONSOR_MAX_PER_DAY) {
    return { ok: false, reason: "the testnet fee sponsor reached its daily limit; try again later" };
  }
  const mine = (state.perAddress.get(source) ?? []).filter((t) => t > hourAgo);
  state.perAddress.set(source, mine);
  if (mine.length >= SPONSOR_MAX_PER_ADDRESS_PER_HOUR) {
    return {
      ok: false,
      reason: `the testnet fee sponsor allows ${SPONSOR_MAX_PER_ADDRESS_PER_HOUR} fee bumps per address per hour; try again later`,
    };
  }
  return { ok: true };
}

/** Count one paid fee bump for this address. */
export function recordSponsorUse(state: SponsorQuotaState, source: string, nowMs: number): void {
  const mine = state.perAddress.get(source) ?? [];
  mine.push(nowMs);
  state.perAddress.set(source, mine);
  state.day.push(nowMs);
}

/** Contract calls the web app builds for wallet-signed user actions. */
const FACTORY_METHODS = new Set(["create_vault"]);
const VAULT_METHODS = new Set([
  "deposit",
  "withdraw",
  "create_dca",
  "create_trigger",
  "cancel_order",
  "set_paused",
]);

export interface FeeBumpPolicy {
  factory: string;
  /** Return the cached owner of a vault contract, or null when it is not a known vault. */
  vaultOwner: (contractId: string) => string | null | Promise<string | null>;
}

export type FeeBumpPolicyResult =
  | { ok: true; outerFeeStroops: bigint }
  | { ok: false; reason: string };

function resourceFeeOf(tx: Transaction): bigint {
  const env = tx.toEnvelope();
  if (env.type !== "envelopeTypeTx") return 0n;
  const ext = env.v1.tx.ext;
  if (ext.type !== "sorobanData") return 0n;
  return BigInt(ext.sorobanData.resourceFee.toString());
}

/** Total fee the sponsor pays for wrapping this inner transaction. */
export function feeBumpOuterFee(tx: Transaction): bigint {
  return resourceFeeOf(tx) + BigInt(BASE_FEE) * BigInt(tx.operations.length + 1);
}

/**
 * Decide if DEPLOY_SECRET may pay the fee for this wallet-signed inner transaction.
 * Allow only the single contract calls that /api/tx/build builds for the app, from
 * the owner of a known vault (or factory.create_vault), with an outer fee under the cap.
 */
export async function checkFeeBumpPolicy(
  tx: Transaction,
  policy: FeeBumpPolicy,
): Promise<FeeBumpPolicyResult> {
  if (tx.operations.length !== 1) {
    return { ok: false, reason: "the fee sponsor allows exactly one operation" };
  }
  const op = tx.operations[0];
  if (op.type !== "invokeHostFunction") {
    return { ok: false, reason: "the fee sponsor allows only contract calls" };
  }
  const func = op.func;
  if (!func || func.type !== "hostFunctionTypeInvokeContract") {
    return { ok: false, reason: "the fee sponsor allows only contract calls" };
  }
  const invoke = func.invokeContract;
  if (invoke.contractAddress.type !== "scAddressTypeContract") {
    return { ok: false, reason: "the fee sponsor allows only contract calls" };
  }
  const contractId = Address.fromScAddress(invoke.contractAddress).toString();
  const method = Buffer.from(invoke.functionName.bytes).toString("utf8");

  if (contractId === policy.factory) {
    if (!FACTORY_METHODS.has(method)) {
      return { ok: false, reason: "this factory call is not covered by the fee sponsor" };
    }
  } else {
    if (!VAULT_METHODS.has(method)) {
      return { ok: false, reason: "this contract call is not covered by the fee sponsor" };
    }
    const owner = await policy.vaultOwner(contractId);
    if (!owner || owner !== tx.source) {
      return { ok: false, reason: "only the vault owner can use the fee sponsor for this vault" };
    }
  }

  const outerFeeStroops = feeBumpOuterFee(tx);
  if (outerFeeStroops > FEE_BUMP_MAX_OUTER_FEE_STROOPS) {
    return { ok: false, reason: "the fee is above the testnet sponsor cap" };
  }
  return { ok: true, outerFeeStroops };
}

/** True when the SDK refuses a fee because the testnet rent spike pushes it past uint32. */
export function isFeeOverflow(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /maximum uint32/i.test(text);
}

/**
 * Build a wallet-ready inner transaction when the total fee is above uint32.
 * The inner fee stays at BASE_FEE so the wallet can sign it. The submit route
 * wraps the signed inner transaction in a fee-bump paid by the testnet sponsor.
 */
export async function prepareFeeBumpInner(server: rpc.Server, tx: Transaction): Promise<Transaction> {
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error);
  }
  if (!("transactionData" in sim)) {
    throw new Error("simulation did not return transaction data");
  }
  const resourceFee = BigInt(sim.minResourceFee);
  if (resourceFee <= UINT32_MAX) {
    throw new Error("fee fits in uint32; no fee bump needed");
  }
  const zeroFeeData = new SorobanDataBuilder(sim.transactionData.build()).setResourceFee(0);
  const assembled = assembleTransaction(tx, { ...sim, transactionData: zeroFeeData }).build();
  const env = assembled.toEnvelope();
  if (env.type !== "envelopeTypeTx") {
    throw new Error("unexpected transaction envelope type");
  }
  const body = env.v1.tx;
  const ext = body.ext;
  if (ext.type !== "sorobanData") {
    throw new Error("simulation returned no Soroban data");
  }
  const sorobanData = new xdr.SorobanTransactionData({
    resources: ext.sorobanData.resources,
    ext: ext.sorobanData.ext,
    resourceFee: xdr.Int64.fromString(resourceFee.toString()),
  });
  const patched = new xdr.Transaction({
    sourceAccount: body.sourceAccount,
    fee: body.fee,
    seqNum: body.seqNum,
    cond: body.cond,
    memo: body.memo,
    operations: body.operations,
    ext: xdr.TransactionExt.sorobanData(sorobanData),
  });
  const envelope = xdr.TransactionEnvelope.envelopeTypeTx(
    new xdr.TransactionV1Envelope({ tx: patched, signatures: [] }),
  );
  const inner = TransactionBuilder.fromXdr(envelope, tx.networkPassphrase);
  if (!(inner instanceof Transaction)) {
    throw new Error("could not rebuild the inner transaction");
  }
  return inner;
}

/**
 * Wrap a wallet-signed inner transaction in a fee-bump paid by the testnet sponsor.
 * Only the server adds the outer envelope; client-supplied fee-bump XDR is still rejected.
 */
export function wrapFeeBump(inner: Transaction, sponsorSecret: string, passphrase: string) {
  if (feeBumpOuterFee(inner) > FEE_BUMP_MAX_OUTER_FEE_STROOPS) {
    throw new Error("the fee is above the testnet sponsor cap");
  }
  const sponsor = Keypair.fromSecret(sponsorSecret);
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    sponsor.publicKey(),
    String(BASE_FEE),
    inner,
    passphrase,
  );
  feeBump.sign(sponsor);
  return feeBump;
}

/** True when a signed inner transaction needs the testnet sponsor to pay its resource fee. */
export function needsFeeBump(tx: Transaction): boolean {
  const resourceFee = resourceFeeOf(tx);
  return resourceFee > 0n && BigInt(tx.fee) < resourceFee + BigInt(BASE_FEE);
}

/** Add the fee-bump fallback to every SDK prepareTransaction call on this RPC server. */
export function withFeeBumpFallback(server: rpc.Server): rpc.Server {
  return new Proxy(server, {
    get(target, prop) {
      if (prop === "prepareTransaction") {
        return async (tx: Transaction) => {
          try {
            return await target.prepareTransaction(tx);
          } catch (err) {
            if (!isFeeOverflow(err)) throw err;
            return prepareFeeBumpInner(target, tx);
          }
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as rpc.Server;
}
