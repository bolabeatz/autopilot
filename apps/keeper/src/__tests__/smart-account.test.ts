import {
  Account,
  Address,
  Keypair,
  Transaction,
  xdr,
} from "@stellar/stellar-sdk";
import type { rpc } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  TESTNET_PASSPHRASE,
  TESTNET_ROUTER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
} from "@autopilot/sdk";
import type { ChainCtx } from "../chain.js";
import {
  submitSmartAccountFeeTransfer,
  submitSmartAccountSwap,
  type SmartAccountFeeTransferRequest,
  type SmartAccountSwapRequest,
} from "../smart-account.js";

const SMART_ACCOUNT = "CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE";
const FEE_RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SWAP_CHAIN_XDR = xdr.ScVal.scvBytes(Buffer.from("01020304", "hex")).toXDR("base64");

const SWAP_REQUEST: SmartAccountSwapRequest = {
  smartAccount: SMART_ACCOUNT,
  swapRuleId: 7,
  router: TESTNET_ROUTER,
  tokenIn: TESTNET_XLM_SAC,
  swapChainXdr: SWAP_CHAIN_XDR,
  inAmount: 100_000_000n,
  minOut: 9_900_000n,
};

const FEE_REQUEST: SmartAccountFeeTransferRequest = {
  smartAccount: SMART_ACCOUNT,
  feeRuleId: 3,
  token: TESTNET_USDC_SAC,
  recipient: FEE_RECIPIENT,
  amount: 25_000n,
};

function fakeChain(options: { networkPassphrase?: string; latestLedger?: number } = {}): {
  chain: ChainCtx;
  prepared: () => Transaction;
  sent: () => Transaction;
  calls: { getAccount: number };
} {
  const keeper = Keypair.random();
  let prepared: Transaction | undefined;
  let sent: Transaction | undefined;
  const calls = { getAccount: 0 };
  const server = {
    getAccount: async () => {
      calls.getAccount += 1;
      return new Account(keeper.publicKey(), "1");
    },
    getLatestLedger: async () => ({ sequence: options.latestLedger ?? 500 }),
    prepareTransaction: async (tx: Transaction) => {
      prepared = tx;
      return tx;
    },
    sendTransaction: async (tx: Transaction) => {
      sent = tx;
      return { hash: "abc123", status: "PENDING" };
    },
    pollTransaction: async () => ({ status: "SUCCESS" }),
  } as unknown as rpc.Server;
  const chain: ChainCtx = {
    server,
    networkPassphrase: options.networkPassphrase ?? TESTNET_PASSPHRASE,
    keeper,
    rpcUrl: "https://rpc.test",
    aquariusUrl: "https://api.test",
  };
  return {
    chain,
    prepared: () => {
      if (!prepared) throw new Error("prepareTransaction was not called");
      return prepared;
    },
    sent: () => {
      if (!sent) throw new Error("sendTransaction was not called");
      return sent;
    },
    calls,
  };
}

function addressCreds(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials {
  expect(entry.credentials.type).toBe("sorobanCredentialsAddress");
  return (entry.credentials as unknown as { address: xdr.SorobanAddressCredentials }).address;
}

function invokeOf(tx: Transaction): {
  contract: string;
  fn: string;
  auth: xdr.SorobanAuthorizationEntry[];
  args: xdr.ScVal[];
} {
  const op = tx.operations[0] as unknown as {
    type: string;
    func: { invokeContract: xdr.InvokeContractArgs };
    auth: xdr.SorobanAuthorizationEntry[];
  };
  expect(op.type).toBe("invokeHostFunction");
  return {
    contract: Address.fromScAddress(op.func.invokeContract.contractAddress).toString(),
    fn: op.func.invokeContract.functionName.toString(),
    args: op.func.invokeContract.args,
    auth: op.auth,
  };
}

describe("keeper smart-account submission", () => {
  it("signs and submits the router swap with the policy-only swap rule", async () => {
    const { chain, prepared, sent } = fakeChain();
    const result = await submitSmartAccountSwap(chain, SWAP_REQUEST, {
      nonce: 99n,
      signatureExpirationLedger: 777,
    });
    expect(result).toEqual({ hash: "abc123", status: "SUCCESS" });
    expect(sent().signatures).toHaveLength(1);
    const call = invokeOf(prepared());
    expect(call.contract).toBe(TESTNET_ROUTER);
    expect(call.fn).toBe("swap_chained");
    expect(call.auth).toHaveLength(1);
    const creds = addressCreds(call.auth[0]!);
    expect(Address.fromScAddress(creds.address).toString()).toBe(SMART_ACCOUNT);
    expect(creds.nonce).toBe(99n);
    expect(creds.signatureExpirationLedger).toBe(777);
  });

  it("submits the fee transfer as a separate token transfer transaction", async () => {
    const { chain, prepared, sent } = fakeChain();
    const result = await submitSmartAccountFeeTransfer(chain, FEE_REQUEST, {
      nonce: 100n,
      signatureExpirationLedger: 778,
    });
    expect(result).toEqual({ hash: "abc123", status: "SUCCESS" });
    expect(sent().signatures).toHaveLength(1);
    const call = invokeOf(prepared());
    expect(call.contract).toBe(TESTNET_USDC_SAC);
    expect(call.fn).toBe("transfer");
    expect(call.args).toHaveLength(3);
    expect(call.auth).toHaveLength(1);
    const creds = addressCreds(call.auth[0]!);
    expect(Address.fromScAddress(creds.address).toString()).toBe(SMART_ACCOUNT);
    expect(creds.nonce).toBe(100n);
    expect(creds.signatureExpirationLedger).toBe(778);
  });

  it("uses latest ledger + 100 and a fresh positive nonce when auth options are omitted", async () => {
    const { chain, prepared } = fakeChain({ latestLedger: 500 });
    await submitSmartAccountSwap(chain, SWAP_REQUEST);
    const creds = addressCreds(invokeOf(prepared()).auth[0]!);
    expect(creds.signatureExpirationLedger).toBe(600);
    expect(typeof creds.nonce).toBe("bigint");
    expect(creds.nonce > 0n).toBe(true);
  });

  it("rejects a non-testnet chain before calling the server", async () => {
    const { chain, calls } = fakeChain({
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    });
    await expect(
      submitSmartAccountSwap(chain, SWAP_REQUEST, {
        nonce: 1n,
        signatureExpirationLedger: 10,
      }),
    ).rejects.toThrow(/testnet-only/);
    expect(calls.getAccount).toBe(0);
  });
});
