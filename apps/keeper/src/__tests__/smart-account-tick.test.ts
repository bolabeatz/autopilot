import {
  Account,
  Address,
  Keypair,
  Transaction,
  nativeToScVal,
  scValToNative,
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
} from "@autopilot/sdk";
import type { ChainCtx } from "../chain.js";
import type { Db } from "../db.js";
import { tick } from "../loop.js";
import type { SmartAccountEnv } from "../smart-account-env.js";
import { runSmartAccountTick } from "../smart-account-tick.js";

const SMART_ACCOUNT = "CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE";
const FEE_RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const POLICY = Address.contract(Buffer.alloc(32, 9)).toString();
const ORACLE = Address.contract(Buffer.alloc(32, 8)).toString();
const SWAP_CHAIN_XDR = xdr.ScVal.scvBytes(Buffer.from("01020304", "hex")).toXDR("base64");
const NOW = 2_000_000_000;
const AMOUNT_IN = 100_000_000n;

const CONFIG: SmartAccountEnv = {
  networkPassphrase: TESTNET_PASSPHRASE,
  tickEnabled: true,
  policy: POLICY,
  smartAccount: SMART_ACCOUNT,
  swapRuleId: 0,
  feeRuleIds: { xlm: 1, usdc: 2 },
  router: TESTNET_ROUTER,
  tokens: { xlm: TESTNET_XLM_SAC, usdc: TESTNET_USDC_SAC },
  feeRecipient: FEE_RECIPIENT,
};

interface RuleState {
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  remainingIn: bigint;
  intervalSecs: number;
  nextRunAt: number;
  expiresAt: number;
  maxSlippageBps: number;
  keeperFeeTo: string;
  status: number;
}

const DEFAULT_RULE: RuleState = {
  tokenIn: TESTNET_XLM_SAC,
  tokenOut: TESTNET_USDC_SAC,
  amountIn: AMOUNT_IN,
  remainingIn: AMOUNT_IN * 3n,
  intervalSecs: 60,
  nextRunAt: NOW - 60,
  expiresAt: 0,
  maxSlippageBps: 200,
  keeperFeeTo: FEE_RECIPIENT,
  status: 0,
};

interface FakeState {
  networkPassphrase?: string;
  policyAccount?: string;
  policyRouter?: string;
  keeperFeeBps?: number;
  paused?: boolean;
  rule?: RuleState | null;
  oracleTimestamp?: number;
  balance?: bigint;
}

const addrVal = (value: string): xdr.ScVal => Address.fromString(value).toScVal();
const u32Val = (value: number): xdr.ScVal => nativeToScVal(value, { type: "u32" });
const u64Val = (value: number | bigint): xdr.ScVal => nativeToScVal(BigInt(value), { type: "u64" });
const i128Val = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "i128" });
const boolVal = (value: boolean): xdr.ScVal => nativeToScVal(value, { type: "bool" });
const mapVal = (entries: [string, xdr.ScVal][]): xdr.ScVal =>
  xdr.ScVal.scvMap(
    entries.map(
      ([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val }),
    ),
  );

interface InvokeCall {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
  auth: xdr.SorobanAuthorizationEntry[];
}

function invokeOf(tx: Transaction): InvokeCall {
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

function policyConfigResponse(state: FakeState): xdr.ScVal {
  return mapVal([
    ["account", addrVal(state.policyAccount ?? SMART_ACCOUNT)],
    ["xlm", addrVal(TESTNET_XLM_SAC)],
    ["quote_asset", addrVal(TESTNET_USDC_SAC)],
    ["router", addrVal(state.policyRouter ?? TESTNET_ROUTER)],
    ["oracle", addrVal(ORACLE)],
    ["max_slippage_bps", u32Val(200)],
    ["max_oracle_age_secs", u64Val(300)],
    ["keeper_fee_bps", u32Val(state.keeperFeeBps ?? 25)],
  ]);
}

function ruleResponse(rule: RuleState): xdr.ScVal {
  return mapVal([
    ["token_in", addrVal(rule.tokenIn)],
    ["token_out", addrVal(rule.tokenOut)],
    ["amount_in", i128Val(rule.amountIn)],
    ["remaining_in", i128Val(rule.remainingIn)],
    ["interval_secs", u64Val(rule.intervalSecs)],
    ["next_run_at", u64Val(rule.nextRunAt)],
    ["expires_at", u64Val(rule.expiresAt)],
    ["max_slippage_bps", u32Val(rule.maxSlippageBps)],
    ["keeper_fee_to", addrVal(rule.keeperFeeTo)],
    ["status", u32Val(rule.status)],
  ]);
}

function simulateResponse(call: InvokeCall, state: FakeState): xdr.ScVal {
  if (call.contract === POLICY) {
    if (call.fn === "get_config") return policyConfigResponse(state);
    if (call.fn === "get_rule") {
      const rule = state.rule === undefined ? DEFAULT_RULE : state.rule;
      return rule ? ruleResponse(rule) : xdr.ScVal.scvVoid();
    }
    if (call.fn === "is_paused") return boolVal(Boolean(state.paused));
  }
  if (call.contract === ORACLE) {
    if (call.fn === "decimals") return u32Val(7);
    if (call.fn === "lastprice") {
      return mapVal([
        ["price", i128Val(10_000_000n)],
        ["timestamp", u64Val(state.oracleTimestamp ?? NOW)],
      ]);
    }
  }
  if (call.contract === TESTNET_XLM_SAC || call.contract === TESTNET_USDC_SAC) {
    if (call.fn === "balance") return i128Val(state.balance ?? AMOUNT_IN * 100n);
  }
  throw new Error(`unexpected simulation call: ${call.contract} ${call.fn}`);
}

function fakeServer(
  state: FakeState = {},
  options: { sendStatus?: "ERROR" | "PENDING" } = {},
): {
  chain: ChainCtx;
  sent: Transaction[];
  calls: { getAccount: number; simulate: number; prepare: number; send: number };
} {
  const keeper = Keypair.random();
  const sent: Transaction[] = [];
  const calls = { getAccount: 0, simulate: 0, prepare: 0, send: 0 };
  const server = {
    getAccount: async () => {
      calls.getAccount += 1;
      return new Account(keeper.publicKey(), "1");
    },
    getLatestLedger: async () => ({ sequence: 500 }),
    simulateTransaction: async (tx: Transaction) => {
      calls.simulate += 1;
      return { result: { retval: simulateResponse(invokeOf(tx), state) } };
    },
    prepareTransaction: async (tx: Transaction) => {
      calls.prepare += 1;
      return tx;
    },
    sendTransaction: async (tx: Transaction) => {
      calls.send += 1;
      sent.push(tx);
      if (options.sendStatus === "ERROR") {
        return { hash: `hash-${calls.send}`, status: "ERROR", errorResult: "raw-error" };
      }
      return { hash: `hash-${calls.send}`, status: "PENDING" };
    },
    pollTransaction: async () => ({ status: "SUCCESS" }),
  } as unknown as rpc.Server;
  const chain: ChainCtx = {
    server,
    networkPassphrase: state.networkPassphrase ?? TESTNET_PASSPHRASE,
    keeper,
    rpcUrl: "https://rpc.test",
    aquariusUrl: "https://api.test",
  };
  return { chain, sent, calls };
}

function fakeQuoteFetch(
  seen?: Record<string, unknown>,
  amountWithFee = "99000000",
): typeof fetch {
  return (async (_url: string, init?: { body?: string }) => {
    if (seen && init?.body) Object.assign(seen, JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        swap_chain_xdr: SWAP_CHAIN_XDR,
        amount: amountWithFee,
        amount_with_fee: amountWithFee,
      }),
    };
  }) as unknown as typeof fetch;
}

function authPayloadOf(tx: Transaction): string {
  const entry = invokeOf(tx).auth[0];
  expect(entry).toBeDefined();
  expect(entry!.credentials.type).toBe("sorobanCredentialsAddress");
  const creds = (entry!.credentials as unknown as { address: xdr.SorobanAddressCredentials })
    .address;
  return creds.signature.toXDR("base64");
}

describe("smart-account tick pass", () => {
  it("runs one due rule and sends the swap then the fee with the env rules", async () => {
    const fake = fakeServer();
    const result = await runSmartAccountTick(fake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
    });

    expect(result.action).toBe("done");
    expect(result.minOut).toBe("99000000");
    expect(result.feeAmount).toBe("247500");
    expect(fake.calls.send).toBe(2);

    const swap = invokeOf(fake.sent[0]!);
    expect(swap.contract).toBe(TESTNET_ROUTER);
    expect(swap.fn).toBe("swap_chained");
    expect(swap.auth).toHaveLength(1);
    expect(authPayloadOf(fake.sent[0]!)).toBe(
      buildOpenZeppelinAuthPayload(0).toXDR("base64"),
    );

    const fee = invokeOf(fake.sent[1]!);
    expect(fee.contract).toBe(TESTNET_USDC_SAC);
    expect(fee.fn).toBe("transfer");
    expect(fee.args).toHaveLength(3);
    expect(scValToNative(fee.args[2]!)).toBe(247_500n);
    expect(fee.auth).toHaveLength(1);
    expect(authPayloadOf(fake.sent[1]!)).toBe(
      buildOpenZeppelinAuthPayload(2).toXDR("base64"),
    );
  });

  it("selects the XLM fee rule and token for a USDC -> XLM rule", async () => {
    const fake = fakeServer({
      rule: { ...DEFAULT_RULE, tokenIn: TESTNET_USDC_SAC, tokenOut: TESTNET_XLM_SAC },
    });
    const quoteBody: Record<string, unknown> = {};
    const result = await runSmartAccountTick(fake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(quoteBody),
    });

    expect(result.action).toBe("done");
    expect(quoteBody).toEqual({
      token_in_address: TESTNET_USDC_SAC,
      token_out_address: TESTNET_XLM_SAC,
      amount: AMOUNT_IN.toString(),
    });
    expect(fake.sent).toHaveLength(2);
    const fee = invokeOf(fake.sent[1]!);
    expect(fee.contract).toBe(TESTNET_XLM_SAC);
    expect(fee.fn).toBe("transfer");
    expect(authPayloadOf(fake.sent[1]!)).toBe(
      buildOpenZeppelinAuthPayload(1).toXDR("base64"),
    );
  });

  it("does not send when a rule, oracle, config or quote check fails", async () => {
    const cases: {
      name: string;
      state?: FakeState;
      config?: SmartAccountEnv;
      quote?: string;
      expected: string;
    }[] = [
      {
        name: "not due",
        state: { rule: { ...DEFAULT_RULE, nextRunAt: NOW + 60 } },
        expected: "not_due",
      },
      { name: "paused", state: { paused: true }, expected: "paused" },
      { name: "stale oracle", state: { oracleTimestamp: NOW - 301 }, expected: "stale_oracle" },
      { name: "expired", state: { rule: { ...DEFAULT_RULE, expiresAt: NOW - 1 } }, expected: "expired" },
      { name: "no rule", state: { rule: null }, expected: "no_rule" },
      { name: "low balance", state: { balance: AMOUNT_IN - 1n }, expected: "insufficient_balance" },
      { name: "off-market quote", quote: "97000000", expected: "price_off_market" },
      {
        name: "policy account mismatch",
        state: { policyAccount: Keypair.random().publicKey() },
        expected: "config_mismatch",
      },
      {
        name: "fee recipient mismatch",
        config: { ...CONFIG, feeRecipient: Keypair.random().publicKey() },
        expected: "config_mismatch",
      },
    ];

    for (const testCase of cases) {
      const fake = fakeServer(testCase.state);
      const result = await runSmartAccountTick(fake.chain, {
        config: testCase.config ?? CONFIG,
        policy: POLICY,
        now: () => NOW,
        fetchImpl: fakeQuoteFetch(undefined, testCase.quote),
      });
      expect(result.action, testCase.name).toBe("waiting");
      expect(result.reason, testCase.name).toBe(testCase.expected);
      expect(fake.calls.send, testCase.name).toBe(0);
    }
  });

  it("does not send the fee when the swap transaction fails", async () => {
    const fake = fakeServer({}, { sendStatus: "ERROR" });
    const result = await runSmartAccountTick(fake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
    });
    expect(result.action).toBe("swap_failed");
    expect(fake.calls.send).toBe(1);
  });

  it("is disabled unless the explicit flag is on and rejects a non-testnet chain", async () => {
    const off = fakeServer();
    const disabled = await runSmartAccountTick(off.chain, {
      config: { ...CONFIG, tickEnabled: false },
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
    });
    expect(disabled.action).toBe("disabled");
    expect(off.calls.getAccount).toBe(0);
    expect(off.calls.send).toBe(0);

    const mainnet = fakeServer({
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    });
    await expect(
      runSmartAccountTick(mainnet.chain, {
        config: CONFIG,
        policy: POLICY,
        now: () => NOW,
        fetchImpl: fakeQuoteFetch(),
      }),
    ).rejects.toThrow(/testnet-only/);
    expect(mainnet.calls.getAccount).toBe(0);
    expect(mainnet.calls.send).toBe(0);
  });

  it("runs from the tick loop only when the smart-account option is provided", async () => {
    const db = { getVaults: async () => [], getActiveOrders: async () => [] } as unknown as Db;

    const enabled = fakeServer();
    const summary = await tick(db, enabled.chain, {
      now: () => NOW,
      smartAccount: {
        config: CONFIG,
        policy: POLICY,
        fetchImpl: fakeQuoteFetch(),
      },
    });
    expect(summary.smartAccount?.action).toBe("done");
    expect(enabled.calls.send).toBe(2);

    const disabled = fakeServer();
    const off = await tick(db, disabled.chain, { now: () => NOW });
    expect(off.smartAccount).toBeUndefined();
    expect(disabled.calls.getAccount).toBe(0);
    expect(disabled.calls.send).toBe(0);
  });
});
