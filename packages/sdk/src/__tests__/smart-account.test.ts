import { readFileSync } from "node:fs";
import {
  Account,
  Address,
  Keypair,
  Transaction,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";
import type { rpc } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  TESTNET_PASSPHRASE,
  TESTNET_ROUTER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
  buildOpenZeppelinAuthPayload,
  buildOpenZeppelinFeeTransferAuthEntry,
  buildOpenZeppelinSwapAuthEntry,
  buildSmartAccountFeeTransferTx,
  buildSmartAccountSwapTx,
} from "../index.js";

const SMART_ACCOUNT = "CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE";
const FEE_RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SWAP_CHAIN_XDR = xdr.ScVal.scvBytes(Buffer.from("01020304", "hex")).toXDR("base64");
// Shared with the Rust test that decodes it with the contract's AuthPayload type.
const PAYLOAD_RULE_2 = readFileSync(
  new URL(
    "../../../../contracts/policy/testdata/openzeppelin-auth-payload-rule-2.b64",
    import.meta.url,
  ),
  "utf8",
).trim();

const SWAP_PARAMS = {
  smartAccount: SMART_ACCOUNT,
  contextRuleId: 7,
  nonce: 42n,
  signatureExpirationLedger: 123456,
  router: TESTNET_ROUTER,
  tokenIn: TESTNET_XLM_SAC,
  swapChainXdr: SWAP_CHAIN_XDR,
  inAmount: 100_000_000n,
  minOut: 9_900_000n,
};

const FEE_PARAMS = {
  smartAccount: SMART_ACCOUNT,
  contextRuleId: 3,
  nonce: 43n,
  signatureExpirationLedger: 123457,
  token: TESTNET_USDC_SAC,
  recipient: FEE_RECIPIENT,
  amount: 25_000n,
};

function addressCreds(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials {
  expect(entry.credentials.type).toBe("sorobanCredentialsAddress");
  return (entry.credentials as unknown as { address: xdr.SorobanAddressCredentials }).address;
}

function contractFn(entry: xdr.SorobanAuthorizationEntry): xdr.InvokeContractArgs {
  expect(entry.rootInvocation.subInvocations).toHaveLength(0);
  expect(entry.rootInvocation.function.type).toBe("sorobanAuthorizedFunctionTypeContractFn");
  return (entry.rootInvocation.function as unknown as { contractFn: xdr.InvokeContractArgs })
    .contractFn;
}

function fakeServer(): {
  keeper: Keypair;
  server: rpc.Server;
  prepared: () => Transaction;
} {
  const keeper = Keypair.random();
  let prepared: Transaction | undefined;
  const server = {
    getAccount: async () => new Account(keeper.publicKey(), "1"),
    prepareTransaction: async (tx: Transaction) => {
      prepared = tx;
      return tx;
    },
  } as unknown as rpc.Server;
  return {
    keeper,
    server,
    prepared: () => {
      if (!prepared) throw new Error("prepareTransaction was not called");
      return prepared;
    },
  };
}

describe("OpenZeppelin auth payload", () => {
  it("encodes context_rule_ids and an empty signers map in the OpenZeppelin layout", () => {
    const payload = buildOpenZeppelinAuthPayload(2);
    expect(payload.toXDR("base64")).toBe(PAYLOAD_RULE_2);
    expect(payload.type).toBe("scvMap");
    const entries = (payload as unknown as { map: xdr.ScMapEntry[] }).map;
    expect(entries.map((entry) => (entry.key as unknown as { sym: { toString(): string } }).sym.toString())).toEqual([
      "context_rule_ids",
      "signers",
    ]);
    expect((entries[0]!.val as unknown as { vec: xdr.ScVal[] }).vec[0]!.toXDR("base64")).toBe(
      xdr.ScVal.scvU32(2).toXDR("base64"),
    );
    expect((entries[1]!.val as unknown as { map: unknown[] }).map).toEqual([]);
  });

  it("rejects a rule ID outside u32", () => {
    expect(() => buildOpenZeppelinAuthPayload(-1)).toThrow(/u32/);
    expect(() => buildOpenZeppelinAuthPayload(1.5)).toThrow(/u32/);
    expect(() => buildOpenZeppelinAuthPayload(0x1_0000_0000)).toThrow(/u32/);
  });
});

describe("OpenZeppelin auth entries", () => {
  it("builds the router swap entry with five swap_chained arguments and the swap rule", () => {
    const entry = buildOpenZeppelinSwapAuthEntry(SWAP_PARAMS);
    const roundTrip = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR("base64"), "base64");
    expect(roundTrip.toXDR("base64")).toBe(entry.toXDR("base64"));

    const creds = addressCreds(entry);
    expect(Address.fromScAddress(creds.address).toString()).toBe(SMART_ACCOUNT);
    expect(creds.nonce).toBe(42n);
    expect(creds.signatureExpirationLedger).toBe(123456);
    expect(creds.signature.toXDR("base64")).toBe(buildOpenZeppelinAuthPayload(7).toXDR("base64"));

    const fn = contractFn(entry);
    expect(Address.fromScAddress(fn.contractAddress).toString()).toBe(TESTNET_ROUTER);
    expect(fn.functionName.toString()).toBe("swap_chained");
    expect(fn.args.map((arg) => arg.toXDR("base64"))).toEqual([
      Address.fromString(SMART_ACCOUNT).toScVal().toXDR("base64"),
      xdr.ScVal.fromXDR(SWAP_CHAIN_XDR, "base64").toXDR("base64"),
      Address.fromString(TESTNET_XLM_SAC).toScVal().toXDR("base64"),
      nativeToScVal(100_000_000n, { type: "u128" }).toXDR("base64"),
      nativeToScVal(9_900_000n, { type: "u128" }).toXDR("base64"),
    ]);
  });

  it("builds the separate fee transfer entry with three transfer arguments and the fee rule", () => {
    const entry = buildOpenZeppelinFeeTransferAuthEntry(FEE_PARAMS);
    const creds = addressCreds(entry);
    expect(Address.fromScAddress(creds.address).toString()).toBe(SMART_ACCOUNT);
    expect(creds.nonce).toBe(43n);
    expect(creds.signatureExpirationLedger).toBe(123457);
    expect(creds.signature.toXDR("base64")).toBe(buildOpenZeppelinAuthPayload(3).toXDR("base64"));

    const fn = contractFn(entry);
    expect(Address.fromScAddress(fn.contractAddress).toString()).toBe(TESTNET_USDC_SAC);
    expect(fn.functionName.toString()).toBe("transfer");
    expect(fn.args.map((arg) => arg.toXDR("base64"))).toEqual([
      Address.fromString(SMART_ACCOUNT).toScVal().toXDR("base64"),
      Address.fromString(FEE_RECIPIENT).toScVal().toXDR("base64"),
      nativeToScVal(25_000n, { type: "i128" }).toXDR("base64"),
    ]);
  });

  it("rejects bad addresses, swap chain shape, amounts, nonce and expiration", () => {
    expect(() =>
      buildOpenZeppelinSwapAuthEntry({ ...SWAP_PARAMS, router: FEE_RECIPIENT }),
    ).toThrow(/router must be a contract/);
    expect(() =>
      buildOpenZeppelinSwapAuthEntry({ ...SWAP_PARAMS, smartAccount: FEE_RECIPIENT }),
    ).toThrow(/smartAccount must be a contract/);
    expect(() =>
      buildOpenZeppelinSwapAuthEntry({ ...SWAP_PARAMS, swapChainXdr: "not-xdr" }),
    ).toThrow(/Base64 ScVal/);
    expect(() =>
      buildOpenZeppelinSwapAuthEntry({
        ...SWAP_PARAMS,
        swapChainXdr: xdr.ScVal.scvU32(1).toXDR("base64"),
      }),
    ).toThrow(/ScVal bytes/);
    expect(() => buildOpenZeppelinSwapAuthEntry({ ...SWAP_PARAMS, minOut: 0n })).toThrow(/minOut/);
    expect(() => buildOpenZeppelinSwapAuthEntry({ ...SWAP_PARAMS, nonce: 0n })).toThrow(/nonce/);
    expect(() =>
      buildOpenZeppelinSwapAuthEntry({ ...SWAP_PARAMS, signatureExpirationLedger: 0 }),
    ).toThrow(/signatureExpirationLedger/);
    expect(() =>
      buildOpenZeppelinFeeTransferAuthEntry({ ...FEE_PARAMS, recipient: SMART_ACCOUNT }),
    ).toThrow(/recipient must not be the smart account/);
    expect(() =>
      buildOpenZeppelinFeeTransferAuthEntry({ ...FEE_PARAMS, amount: -1n }),
    ).toThrow(/amount/);
  });
});

describe("smart-account transaction builders", () => {
  it("attaches the swap auth entry and is testnet-only", async () => {
    const { keeper, server, prepared } = fakeServer();
    const tx = await buildSmartAccountSwapTx(
      server,
      TESTNET_PASSPHRASE,
      keeper.publicKey(),
      SWAP_PARAMS,
    );
    expect(tx).toBe(prepared());
    expect(tx.operations).toHaveLength(1);
    const op = tx.operations[0] as unknown as {
      type: string;
      func: { invokeContract: xdr.InvokeContractArgs };
      auth: xdr.SorobanAuthorizationEntry[];
    };
    expect(op.type).toBe("invokeHostFunction");
    expect(Address.fromScAddress(op.func.invokeContract.contractAddress).toString()).toBe(
      TESTNET_ROUTER,
    );
    expect(op.func.invokeContract.functionName.toString()).toBe("swap_chained");
    expect(op.auth).toHaveLength(1);
    expect(addressCreds(op.auth[0]!).signature.toXDR("base64")).toBe(
      buildOpenZeppelinAuthPayload(7).toXDR("base64"),
    );
    await expect(
      buildSmartAccountSwapTx(server, "Public Global Stellar Network ; September 2015", keeper.publicKey(), SWAP_PARAMS),
    ).rejects.toThrow(/testnet-only/);
  });

  it("attaches the separate fee transfer auth entry and is testnet-only", async () => {
    const { keeper, server, prepared } = fakeServer();
    const tx = await buildSmartAccountFeeTransferTx(
      server,
      TESTNET_PASSPHRASE,
      keeper.publicKey(),
      FEE_PARAMS,
    );
    expect(tx).toBe(prepared());
    const op = tx.operations[0] as unknown as {
      type: string;
      func: { invokeContract: xdr.InvokeContractArgs };
      auth: xdr.SorobanAuthorizationEntry[];
    };
    expect(Address.fromScAddress(op.func.invokeContract.contractAddress).toString()).toBe(
      TESTNET_USDC_SAC,
    );
    expect(op.func.invokeContract.functionName.toString()).toBe("transfer");
    expect(op.auth).toHaveLength(1);
    expect(addressCreds(op.auth[0]!).signature.toXDR("base64")).toBe(
      buildOpenZeppelinAuthPayload(3).toXDR("base64"),
    );
    await expect(
      buildSmartAccountFeeTransferTx(
        server,
        "Public Global Stellar Network ; September 2015",
        keeper.publicKey(),
        FEE_PARAMS,
      ),
    ).rejects.toThrow(/testnet-only/);
  });
});
