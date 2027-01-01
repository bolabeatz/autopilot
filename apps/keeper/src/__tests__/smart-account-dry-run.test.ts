import { Account, Address, Keypair, Transaction, xdr } from "@stellar/stellar-sdk";
import type { rpc } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  TESTNET_PASSPHRASE,
  TESTNET_ROUTER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
  buildOpenZeppelinAuthPayload,
} from "@autopilot/sdk";
import { buildSmartAccountDryRun } from "../smart-account-dry-run.js";
import type { SmartAccountEnv } from "../smart-account-env.js";

const SMART_ACCOUNT = "CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE";
const FEE_RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SWAP_CHAIN_XDR = xdr.ScVal.scvBytes(Buffer.from("01020304", "hex")).toXDR("base64");

const CONFIG: SmartAccountEnv = {
  networkPassphrase: TESTNET_PASSPHRASE,
  tickEnabled: false,
  policy: null,
  smartAccount: SMART_ACCOUNT,
  swapRuleId: 0,
  feeRuleIds: { xlm: 1, usdc: 2 },
  router: TESTNET_ROUTER,
  tokens: { xlm: TESTNET_XLM_SAC, usdc: TESTNET_USDC_SAC },
  feeRecipient: FEE_RECIPIENT,
};

function fakeServer(options: { networkPassphrase?: string } = {}): {
  server: rpc.Server;
  source: string;
  prepared: () => Transaction[];
  calls: { getAccount: number; send: number };
} {
  const source = Keypair.random().publicKey();
  const prepared: Transaction[] = [];
  const calls = { getAccount: 0, send: 0 };
  const server = {
    getAccount: async (id: string) => {
      calls.getAccount += 1;
      return new Account(id, "1");
    },
    getLatestLedger: async () => ({ sequence: 500 }),
    prepareTransaction: async (tx: Transaction) => {
      prepared.push(tx);
      return tx;
    },
    sendTransaction: async () => {
      calls.send += 1;
      throw new Error("sendTransaction must not be called");
    },
  } as unknown as rpc.Server;
  return { server, source, prepared: () => prepared, calls };
}

function fakeQuoteFetch(
  calls?: { tokenIn?: string; tokenOut?: string; amount?: string },
): typeof fetch {
  return (async (_url: string, init?: { body?: string }) => {
    if (calls && init?.body) {
      const body = JSON.parse(init.body) as {
        token_in_address?: string;
        token_out_address?: string;
        amount?: string;
      };
      calls.tokenIn = body.token_in_address;
      calls.tokenOut = body.token_out_address;
      calls.amount = body.amount;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        swap_chain_xdr: SWAP_CHAIN_XDR,
        amount: "1000000",
        amount_with_fee: "990000",
      }),
    };
  }) as unknown as typeof fetch;
}

function addressCreds(entry: xdr.SorobanAuthorizationEntry): xdr.SorobanAddressCredentials {
  expect(entry.credentials.type).toBe("sorobanCredentialsAddress");
  return (entry.credentials as unknown as { address: xdr.SorobanAddressCredentials }).address;
}

function invokeOf(tx: Transaction): {
  contract: string;
  fn: string;
  auth: xdr.SorobanAuthorizationEntry[];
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
    auth: op.auth,
  };
}

describe("smart-account dry run", () => {
  it("builds the swap and fee transactions for XLM -> USDC without signing or sending", async () => {
    const { server, source, prepared, calls } = fakeServer();
    const result = await buildSmartAccountDryRun({
      config: CONFIG,
      server,
      source,
      tokenIn: "XLM",
      amountIn: 100_000_000n,
      feeAmount: 25_000n,
      nonce: 42n,
      feeNonce: 43n,
      signatureExpirationLedger: 600,
      fetchImpl: fakeQuoteFetch(),
    });

    expect(result.tokenIn).toBe(TESTNET_XLM_SAC);
    expect(result.tokenOut).toBe(TESTNET_USDC_SAC);
    expect(result.minOut).toBe(990_000n);
    expect(result.swapRuleId).toBe(0);
    expect(result.feeRuleId).toBe(2);
    expect(prepared()).toHaveLength(2);
    expect(result.swapTx.signatures).toHaveLength(0);
    expect(result.feeTx.signatures).toHaveLength(0);
    expect(calls.send).toBe(0);

    const swap = invokeOf(result.swapTx);
    expect(swap.contract).toBe(TESTNET_ROUTER);
    expect(swap.fn).toBe("swap_chained");
    expect(swap.auth).toHaveLength(1);
    const swapCreds = addressCreds(swap.auth[0]!);
    expect(swapCreds.nonce).toBe(42n);
    expect(swapCreds.signatureExpirationLedger).toBe(600);
    expect(swapCreds.signature.toXDR("base64")).toBe(
      buildOpenZeppelinAuthPayload(0).toXDR("base64"),
    );

    const fee = invokeOf(result.feeTx);
    expect(fee.contract).toBe(TESTNET_USDC_SAC);
    expect(fee.fn).toBe("transfer");
    expect(fee.auth).toHaveLength(1);
    const feeCreds = addressCreds(fee.auth[0]!);
    expect(feeCreds.nonce).toBe(43n);
    expect(feeCreds.signatureExpirationLedger).toBe(600);
    expect(feeCreds.signature.toXDR("base64")).toBe(
      buildOpenZeppelinAuthPayload(2).toXDR("base64"),
    );
  });

  it("selects the XLM fee rule for USDC -> XLM and quotes the right tokens", async () => {
    const { server, source, calls } = fakeServer();
    const quoteCalls: { tokenIn?: string; tokenOut?: string; amount?: string } = {};
    const result = await buildSmartAccountDryRun({
      config: CONFIG,
      server,
      source,
      tokenIn: "USDC",
      amountIn: 50_000_000n,
      feeAmount: 25_000n,
      nonce: 7n,
      feeNonce: 8n,
      signatureExpirationLedger: 600,
      fetchImpl: fakeQuoteFetch(quoteCalls),
    });

    expect(quoteCalls).toEqual({
      tokenIn: TESTNET_USDC_SAC,
      tokenOut: TESTNET_XLM_SAC,
      amount: "50000000",
    });
    expect(result.tokenOut).toBe(TESTNET_XLM_SAC);
    expect(result.feeRuleId).toBe(1);
    const fee = invokeOf(result.feeTx);
    expect(fee.contract).toBe(TESTNET_XLM_SAC);
    expect(addressCreds(fee.auth[0]!).signature.toXDR("base64")).toBe(
      buildOpenZeppelinAuthPayload(1).toXDR("base64"),
    );
    expect(calls.send).toBe(0);
  });

  it("uses latest ledger + 100, random positive nonces, and rejects non-testnet before RPC calls", async () => {
    const { server, source, prepared, calls } = fakeServer();
    const result = await buildSmartAccountDryRun({
      config: CONFIG,
      server,
      source,
      amountIn: 10_000_000n,
      feeAmount: 10_000n,
      fetchImpl: fakeQuoteFetch(),
    });
    expect(result.signatureExpirationLedger).toBe(600);
    expect(result.swapNonce > 0n).toBe(true);
    expect(result.feeNonce > 0n).toBe(true);
    expect(result.feeNonce).not.toBe(result.swapNonce);
    expect(prepared()).toHaveLength(2);

    const mainnet = fakeServer();
    await expect(
      buildSmartAccountDryRun({
        config: CONFIG,
        server: mainnet.server,
        source: mainnet.source,
        networkPassphrase: "Public Global Stellar Network ; September 2015",
        amountIn: 10_000_000n,
        feeAmount: 10_000n,
        fetchImpl: fakeQuoteFetch(),
      }),
    ).rejects.toThrow(/testnet-only/);
    expect(mainnet.calls.getAccount).toBe(0);
    expect(mainnet.calls.send).toBe(0);

    const badConfig = fakeServer();
    await expect(
      buildSmartAccountDryRun({
        config: {
          ...CONFIG,
          networkPassphrase: "Public Global Stellar Network ; September 2015",
        },
        server: badConfig.server,
        source: badConfig.source,
        networkPassphrase: TESTNET_PASSPHRASE,
        amountIn: 10_000_000n,
        feeAmount: 10_000n,
        fetchImpl: fakeQuoteFetch(),
      }),
    ).rejects.toThrow(/testnet-only/);
    expect(badConfig.calls.getAccount).toBe(0);
    expect(calls.send).toBe(0);
  });
});
