import {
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
  const env = tx.toEnvelope();
  if (env.type !== "envelopeTypeTx") return false;
  const ext = env.v1.tx.ext;
  if (ext.type !== "sorobanData") return false;
  const resourceFee = BigInt(ext.sorobanData.resourceFee.toString());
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
