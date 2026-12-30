import {
  Account,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  FEE_BUMP_MAX_OUTER_FEE_STROOPS,
  checkFeeBumpPolicy,
  feeBumpOuterFee,
  wrapFeeBump,
} from "../fee-bump";

const OWNER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const FACTORY = "CBGZQSAP5OVSBDLPUOHVD3SDBPXTCDCYMEYNC6YTZI5KHPSXYVR335UQ";
const VAULT = "CDJGE5DRAJ74IOKGUWVKUF3LYPBSMX7FAXPAVE3VJOSFSBHOG23LQHWB";
const OTHER_CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

function policy(vaultOwner: string | null = OWNER) {
  return {
    factory: FACTORY,
    vaultOwner: (contractId: string) => (contractId === VAULT ? vaultOwner : null),
  };
}

/** Replace only the resource fee. The SDK builder blocks fees above uint32, like the real fallback path. */
function patchResourceFee(tx: Transaction, resourceFee: bigint): Transaction {
  const env = tx.toEnvelope();
  if (env.type !== "envelopeTypeTx") throw new Error("expected a v1 transaction");
  const body = env.v1.tx;
  const ext = body.ext;
  if (ext.type !== "sorobanData") throw new Error("expected Soroban data");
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
  return TransactionBuilder.fromXdr(envelope, Networks.TESTNET) as Transaction;
}

function callTx(input: {
  contract: string;
  method: string;
  source?: string;
  resourceFee?: bigint;
  extraOp?: boolean;
}): Transaction {
  const account = new Account(input.source ?? OWNER, "1");
  const data = new SorobanDataBuilder().setResourceFee(1).build();
  const builder = new TransactionBuilder(account, {
    fee: String(BASE_FEE),
    networkPassphrase: Networks.TESTNET,
    sorobanData: data,
  }).addOperation(
    new Contract(input.contract).call(input.method, nativeToScVal(1n, { type: "i128" })),
  );
  if (input.extraOp) {
    builder.addOperation(
      new Contract(input.contract).call(input.method, nativeToScVal(2n, { type: "i128" })),
    );
  }
  return patchResourceFee(builder.setTimeout(30).build(), input.resourceFee ?? 284_104_454_302n);
}

describe("checkFeeBumpPolicy", () => {
  it("allows factory.create_vault and reports the outer fee", async () => {
    const tx = callTx({ contract: FACTORY, method: "create_vault" });
    const result = await checkFeeBumpPolicy(tx, policy());
    expect(result).toEqual({ ok: true, outerFeeStroops: 284_104_454_502n });
    expect(feeBumpOuterFee(tx)).toBe(284_104_454_502n);
  });

  it("allows app vault actions for the vault owner", async () => {
    for (const method of ["deposit", "withdraw", "create_dca", "create_trigger", "cancel_order", "set_paused"]) {
      const result = await checkFeeBumpPolicy(callTx({ contract: VAULT, method }), policy());
      expect(result.ok, method).toBe(true);
    }
  });

  it("rejects more than one operation", async () => {
    const tx = callTx({ contract: VAULT, method: "deposit", extraOp: true });
    expect(await checkFeeBumpPolicy(tx, policy())).toMatchObject({ ok: false });
  });

  it("rejects non-contract operations", async () => {
    const account = new Account(OWNER, "1");
    const tx = new TransactionBuilder(account, { fee: String(BASE_FEE), networkPassphrase: Networks.TESTNET })
      .addOperation(
        Operation.payment({
          destination: OTHER,
          asset: Asset.native(),
          amount: "1",
        }),
      )
      .setTimeout(30)
      .build();
    expect(await checkFeeBumpPolicy(tx, policy())).toMatchObject({ ok: false });
  });

  it("rejects factory calls that are not create_vault", async () => {
    const tx = callTx({ contract: FACTORY, method: "set_wasm_hash" });
    expect(await checkFeeBumpPolicy(tx, policy())).toMatchObject({ ok: false });
  });

  it("rejects vault calls that the app does not build", async () => {
    const tx = callTx({ contract: VAULT, method: "execute" });
    expect(await checkFeeBumpPolicy(tx, policy())).toMatchObject({ ok: false });
  });

  it("rejects vault calls from a non-owner or on an unknown contract", async () => {
    const notOwner = callTx({ contract: VAULT, method: "deposit", source: OTHER });
    expect(await checkFeeBumpPolicy(notOwner, policy())).toMatchObject({ ok: false });

    const unknown = callTx({ contract: OTHER_CONTRACT, method: "deposit" });
    expect(await checkFeeBumpPolicy(unknown, policy())).toMatchObject({ ok: false });
  });

  it("rejects fees above the fixed sponsor cap", async () => {
    const atCap = callTx({
      contract: FACTORY,
      method: "create_vault",
      resourceFee: FEE_BUMP_MAX_OUTER_FEE_STROOPS - 200n,
    });
    expect((await checkFeeBumpPolicy(atCap, policy())).ok).toBe(true);

    const overCap = callTx({
      contract: FACTORY,
      method: "create_vault",
      resourceFee: FEE_BUMP_MAX_OUTER_FEE_STROOPS - 199n,
    });
    expect(await checkFeeBumpPolicy(overCap, policy())).toMatchObject({ ok: false });
  });
});

describe("wrapFeeBump", () => {
  it("refuses to wrap a transaction above the cap", () => {
    const tx = callTx({
      contract: FACTORY,
      method: "create_vault",
      resourceFee: FEE_BUMP_MAX_OUTER_FEE_STROOPS + 1n,
    });
    expect(() => wrapFeeBump(tx, Keypair.random().secret(), Networks.TESTNET)).toThrow(/cap/i);
  });
});
