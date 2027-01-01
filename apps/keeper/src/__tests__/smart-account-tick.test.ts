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
import type { Db, InsertSmartAccountTickInput, SmartAccountTickRow } from "../db.js";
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
  pendingFee?: { token: string; recipient: string; maxAmount: bigint } | null;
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
    if (call.fn === "get_pending_fee") {
      if (!state.pendingFee) return xdr.ScVal.scvVoid();
      return mapVal([
        ["token", addrVal(state.pendingFee.token)],
        ["recipient", addrVal(state.pendingFee.recipient)],
        ["max_amount", i128Val(state.pendingFee.maxAmount)],
      ]);
    }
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
  options: {
    sendStatus?: "ERROR" | "PENDING";
    pollStatus?:
      | "SUCCESS"
      | "FAILED"
      | "PENDING"
      | ((sendIndex: number) => "SUCCESS" | "FAILED" | "PENDING");
    txStatuses?: Record<string, "SUCCESS" | "FAILED" | "NOT_FOUND">;
  } = {},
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
    getTransaction: async (hash: string) => ({
      status: options.txStatuses?.[hash] ?? "NOT_FOUND",
      hash,
    }),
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
    pollTransaction: async () => ({
      status:
        typeof options.pollStatus === "function"
          ? options.pollStatus(calls.send)
          : options.pollStatus ?? "SUCCESS",
    }),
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

function fakeStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const locks = new Map<string, { owner: string; expiresAt: number }>();
  const ticks: InsertSmartAccountTickInput[] = [];
  const rows: SmartAccountTickRow[] = [];
  return {
    store: {
      getKv: async (key: string) => data.get(key) ?? null,
      setKv: async (key: string, value: string) => {
        data.set(key, value);
      },
      acquireKvLock: async (key: string, owner: string, now: number, ttlSecs: number) => {
        const current = locks.get(key);
        if (current && current.expiresAt > now) return false;
        locks.set(key, { owner, expiresAt: now + ttlSecs });
        return true;
      },
      releaseKvLock: async (key: string, owner: string) => {
        const current = locks.get(key);
        if (current?.owner === owner) locks.delete(key);
      },
      insertSmartAccountTick: async (input: InsertSmartAccountTickInput) => {
        ticks.push(input);
        rows.push({
          policy: input.policy,
          smart_account: input.smartAccount,
          at: input.at,
          action: input.action,
          reason: input.reason ?? null,
          swap_hash: input.swapHash ?? null,
          fee_hash: input.feeHash ?? null,
          min_out: input.minOut ?? null,
          fee_amount: input.feeAmount ?? null,
        });
      },
      getSmartAccountTicks: async (policy: string, limit = 20) =>
        rows
          .map((row, index) => ({ row, index }))
          .filter(({ row }) => row.policy === policy)
          .sort((a, b) => b.row.at - a.row.at || b.index - a.index)
          .slice(0, limit)
          .map(({ row }) => row),
    },
    ticks,
    locks,
    get: (key: string) => data.get(key) ?? null,
  };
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
      {
        name: "policy argument mismatch",
        config: { ...CONFIG, policy: ORACLE },
        expected: "config_mismatch",
      },
      {
        name: "budget exhausted",
        state: { rule: { ...DEFAULT_RULE, remainingIn: AMOUNT_IN - 1n } },
        expected: "budget_exhausted",
      },
      {
        name: "unknown rule status",
        state: { rule: { ...DEFAULT_RULE, status: 9 } },
        expected: "rpc_error",
      },
      {
        name: "invalid keeper fee bps",
        state: { keeperFeeBps: 101 },
        expected: "rpc_error",
      },
      {
        name: "pending fee recipient mismatch",
        state: {
          pendingFee: {
            token: TESTNET_USDC_SAC,
            recipient: Keypair.random().publicKey(),
            maxAmount: 25_000n,
          },
        },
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

  it("recovers a pending swap on a later tick and claims its unclaimed fee", async () => {
    const mem = fakeStore();
    const first = fakeServer(
      {},
      { pollStatus: (send) => (send === 1 ? "PENDING" : "SUCCESS") },
    );
    const firstResult = await runSmartAccountTick(first.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(firstResult.action).toBe("swap_pending");
    expect(firstResult.reason).toBe("pending_swap");
    expect(first.calls.send).toBe(1);
    expect(mem.get(`smart_account:pending_swap:${POLICY}`)).toContain("hash-1");

    const second = fakeServer(
      {
        pendingFee: {
          token: TESTNET_USDC_SAC,
          recipient: FEE_RECIPIENT,
          maxAmount: 247_500n,
        },
      },
      { txStatuses: { "hash-1": "SUCCESS" } },
    );
    const secondResult = await runSmartAccountTick(second.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(secondResult.action).toBe("recovered");
    expect(secondResult.reason).toBe("recovered_fee");
    expect(secondResult.swapHash).toBe("hash-1");
    expect(secondResult.feeAmount).toBe("247500");
    expect(second.calls.send).toBe(1);
    expect(mem.get(`smart_account:pending_swap:${POLICY}`)).toBe("");
    const fee = invokeOf(second.sent[0]!);
    expect(fee.contract).toBe(TESTNET_USDC_SAC);
    expect(scValToNative(fee.args[2]!)).toBe(247_500n);
    expect(authPayloadOf(second.sent[0]!)).toBe(
      buildOpenZeppelinAuthPayload(2).toXDR("base64"),
    );
  });

  it("waits on a still-pending swap and clears a failed one without sending", async () => {
    const swapKey = `smart_account:pending_swap:${POLICY}`;
    const waitingStore = fakeStore({
      [swapKey]: JSON.stringify({
        hash: "pending-swap",
        submittedAt: NOW - 10,
        minOut: "99000000",
        feeAmount: "247500",
      }),
    });
    const waiting = fakeServer({}, { txStatuses: { "pending-swap": "NOT_FOUND" } });
    const waitingResult = await runSmartAccountTick(waiting.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: waitingStore.store,
    });
    expect(waitingResult.action).toBe("swap_pending");
    expect(waitingResult.reason).toBe("pending_swap");
    expect(waitingResult.swapHash).toBe("pending-swap");
    expect(waitingResult.minOut).toBe("99000000");
    expect(waitingResult.feeAmount).toBe("247500");
    expect(waiting.calls.send).toBe(0);
    expect(waiting.calls.prepare).toBe(0);
    expect(waitingStore.get(swapKey)).toContain("pending-swap");

    const failedStore = fakeStore({
      [swapKey]: JSON.stringify({
        hash: "failed-swap",
        submittedAt: NOW - 10,
        minOut: "99000000",
        feeAmount: "247500",
      }),
    });
    const failed = fakeServer({}, { txStatuses: { "failed-swap": "FAILED" } });
    const failedResult = await runSmartAccountTick(failed.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: failedStore.store,
    });
    expect(failedResult.action).toBe("swap_failed");
    expect(failedResult.reason).toBe("recovered_swap_failed");
    expect(failedResult.swapHash).toBe("failed-swap");
    expect(failedResult.minOut).toBe("99000000");
    expect(failedResult.feeAmount).toBe("247500");
    expect(failed.calls.send).toBe(0);
    expect(failedStore.get(swapKey)).toBe("");
  });

  it("claims an unclaimed fee from an earlier run even when the rule is not due", async () => {
    const mem = fakeStore();
    const fake = fakeServer({
      rule: { ...DEFAULT_RULE, nextRunAt: NOW + 60 },
      pendingFee: {
        token: TESTNET_XLM_SAC,
        recipient: FEE_RECIPIENT,
        maxAmount: 247_500n,
      },
    });
    const result = await runSmartAccountTick(fake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(result.action).toBe("recovered");
    expect(result.reason).toBe("recovered_fee");
    expect(result.feeAmount).toBe("247500");
    expect(fake.calls.send).toBe(1);
    const fee = invokeOf(fake.sent[0]!);
    expect(fee.contract).toBe(TESTNET_XLM_SAC);
    expect(fee.fn).toBe("transfer");
    expect(scValToNative(fee.args[2]!)).toBe(247_500n);
    expect(authPayloadOf(fake.sent[0]!)).toBe(
      buildOpenZeppelinAuthPayload(1).toXDR("base64"),
    );
  });

  it("checks a pending fee transaction on a later tick", async () => {
    const mem = fakeStore();
    const first = fakeServer(
      {},
      { pollStatus: (send) => (send === 1 ? "SUCCESS" : "PENDING") },
    );
    const firstResult = await runSmartAccountTick(first.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(firstResult.action).toBe("fee_pending");
    expect(first.calls.send).toBe(2);
    expect(mem.get(`smart_account:pending_fee:${POLICY}`)).toContain("hash-2");
    expect(mem.get(`smart_account:pending_fee:${POLICY}`)).toContain("hash-1");
    expect(mem.get(`smart_account:pending_fee:${POLICY}`)).toContain('"feeAmount":"247500"');

    const pendingFee = {
      token: TESTNET_USDC_SAC,
      recipient: FEE_RECIPIENT,
      maxAmount: 247_500n,
    };
    const waiting = fakeServer({ pendingFee }, { txStatuses: { "hash-2": "NOT_FOUND" } });
    const waitingResult = await runSmartAccountTick(waiting.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(waitingResult.action).toBe("fee_pending");
    expect(waitingResult.swapHash).toBe("hash-1");
    expect(waitingResult.feeHash).toBe("hash-2");
    expect(waitingResult.minOut).toBe("99000000");
    expect(waitingResult.feeAmount).toBe("247500");
    expect(waiting.calls.send).toBe(0);

    const settled = fakeServer({ pendingFee }, { txStatuses: { "hash-2": "SUCCESS" } });
    const settledResult = await runSmartAccountTick(settled.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(settledResult.action).toBe("recovered");
    expect(settledResult.reason).toBe("recovered_fee");
    expect(settledResult.swapHash).toBe("hash-1");
    expect(settledResult.feeHash).toBe("hash-2");
    expect(settledResult.minOut).toBe("99000000");
    expect(settledResult.feeAmount).toBe("247500");
    expect(settled.calls.send).toBe(0);
    expect(mem.get(`smart_account:pending_fee:${POLICY}`)).toBe("");
  });

  it("retries an unclaimed fee after a failed recovery claim", async () => {
    const mem = fakeStore();
    const pendingFee = {
      token: TESTNET_USDC_SAC,
      recipient: FEE_RECIPIENT,
      maxAmount: 247_500n,
    };
    const failed = fakeServer({ pendingFee }, { sendStatus: "ERROR" });
    const failedResult = await runSmartAccountTick(failed.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(failedResult.action).toBe("fee_failed");
    expect(failed.calls.send).toBe(1);
    expect(mem.get(`smart_account:pending_fee:${POLICY}`)).toBeNull();

    const retry = fakeServer({ pendingFee });
    const retryResult = await runSmartAccountTick(retry.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(retryResult.action).toBe("recovered");
    expect(retryResult.reason).toBe("recovered_fee");
    expect(retry.calls.send).toBe(1);
  });

  it("records a failed pending fee transaction and retries the unclaimed fee on a later tick", async () => {
    const feeKey = `smart_account:pending_fee:${POLICY}`;
    const pendingFee = {
      token: TESTNET_USDC_SAC,
      recipient: FEE_RECIPIENT,
      maxAmount: 247_500n,
    };
    const mem = fakeStore({
      [feeKey]: JSON.stringify({
        hash: "pending-fee",
        submittedAt: NOW - 10,
        swapHash: "swap-1",
        minOut: "99000000",
        feeAmount: "247500",
      }),
    });
    const failed = fakeServer({ pendingFee }, { txStatuses: { "pending-fee": "FAILED" } });
    const failedResult = await runSmartAccountTick(failed.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(failedResult).toMatchObject({
      action: "fee_failed",
      reason: "recovered_fee_failed",
      swapHash: "swap-1",
      feeHash: "pending-fee",
      minOut: "99000000",
      feeAmount: "247500",
    });
    expect(failed.calls.send).toBe(0);
    expect(mem.get(feeKey)).toBe("");

    const retry = fakeServer({ pendingFee });
    const retryResult = await runSmartAccountTick(retry.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(retryResult.action).toBe("recovered");
    expect(retryResult.reason).toBe("recovered_fee");
    expect(retryResult.feeAmount).toBe("247500");
    expect(retry.calls.send).toBe(1);
  });

  it("clears timed-out pending swap and fee states without sending", async () => {
    const swapKey = `smart_account:pending_swap:${POLICY}`;
    const swapStore = fakeStore({
      [swapKey]: JSON.stringify({
        hash: "old-swap",
        submittedAt: NOW - 301,
        minOut: "99000000",
        feeAmount: "247500",
      }),
    });
    const swapFake = fakeServer({}, { txStatuses: { "old-swap": "NOT_FOUND" } });
    const swapResult = await runSmartAccountTick(swapFake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: swapStore.store,
    });
    expect(swapResult).toMatchObject({
      action: "waiting",
      reason: "pending_swap_timeout",
      swapHash: "old-swap",
      minOut: "99000000",
      feeAmount: "247500",
    });
    expect(swapFake.calls.send).toBe(0);
    expect(swapStore.get(swapKey)).toBe("");

    const feeKey = `smart_account:pending_fee:${POLICY}`;
    const feeStore = fakeStore({
      [feeKey]: JSON.stringify({
        hash: "old-fee",
        submittedAt: NOW - 301,
        swapHash: "swap-x",
        minOut: "99000000",
        feeAmount: "247500",
      }),
    });
    const feeFake = fakeServer({}, { txStatuses: { "old-fee": "NOT_FOUND" } });
    const feeResult = await runSmartAccountTick(feeFake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: feeStore.store,
    });
    expect(feeResult).toMatchObject({
      action: "waiting",
      reason: "pending_fee_timeout",
      swapHash: "swap-x",
      feeHash: "old-fee",
      minOut: "99000000",
      feeAmount: "247500",
    });
    expect(feeFake.calls.send).toBe(0);
    expect(feeStore.get(feeKey)).toBe("");
  });

  it("fails closed on corrupt pending state instead of sending a duplicate", async () => {
    for (const key of [
      `smart_account:pending_swap:${POLICY}`,
      `smart_account:pending_fee:${POLICY}`,
    ]) {
      const mem = fakeStore({ [key]: "{bad" });
      const fake = fakeServer();
      const result = await runSmartAccountTick(fake.chain, {
        config: CONFIG,
        policy: POLICY,
        now: () => NOW,
        fetchImpl: fakeQuoteFetch(),
        store: mem.store,
      });
      expect(result.action).toBe("waiting");
      expect(result.reason).toBe("rpc_error");
      expect(fake.calls.send).toBe(0);
      expect(mem.get(key)).toBe("{bad");
    }
  });

  it("reports a pending state save failure in the tick row", async () => {
    const mem = fakeStore();
    const store = {
      ...mem.store,
      setKv: async () => {
        throw new Error("kv write failed");
      },
    };
    const fake = fakeServer({}, { pollStatus: "PENDING" });
    const result = await runSmartAccountTick(fake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store,
    });
    expect(result.action).toBe("swap_pending");
    expect(result.reason).toBe("pending_state_save_failed");
    expect(result.swapHash).toBe("hash-1");
    expect(fake.calls.send).toBe(1);
    expect(mem.ticks).toHaveLength(1);
    expect(mem.ticks[0]).toMatchObject({
      action: "swap_pending",
      reason: "pending_state_save_failed",
      swapHash: "hash-1",
    });
  });

  it("records swap and fee hashes, waiting reasons, and failures in the store", async () => {
    const doneStore = fakeStore();
    const done = fakeServer();
    await runSmartAccountTick(done.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: doneStore.store,
    });
    expect(doneStore.ticks).toHaveLength(1);
    expect(doneStore.ticks[0]).toMatchObject({
      policy: POLICY,
      smartAccount: SMART_ACCOUNT,
      at: NOW,
      action: "done",
      reason: null,
      swapHash: "hash-1",
      feeHash: "hash-2",
      minOut: "99000000",
      feeAmount: "247500",
    });

    const waitingStore = fakeStore();
    const waiting = fakeServer({ oracleTimestamp: NOW - 301 });
    await runSmartAccountTick(waiting.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: waitingStore.store,
    });
    expect(waitingStore.ticks[0]).toMatchObject({
      action: "waiting",
      reason: "stale_oracle",
      swapHash: null,
      feeHash: null,
    });

    const failedStore = fakeStore();
    const failed = fakeServer({}, { sendStatus: "ERROR" });
    await runSmartAccountTick(failed.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: failedStore.store,
    });
    expect(failedStore.ticks[0]).toMatchObject({
      action: "swap_failed",
      swapHash: "hash-1",
      minOut: "99000000",
      feeAmount: "247500",
    });
    expect(failedStore.ticks[0]?.reason).toBeTruthy();
  });

  it("does not write the same waiting reason on every tick", async () => {
    const mem = fakeStore();
    const stale = fakeServer({ oracleTimestamp: NOW - 301 });
    const run = (now: number, fake = stale) =>
      runSmartAccountTick(fake.chain, {
        config: CONFIG,
        policy: POLICY,
        now: () => now,
        fetchImpl: fakeQuoteFetch(),
        store: mem.store,
      });

    await run(NOW);
    expect(mem.ticks).toHaveLength(1);
    await run(NOW + 30);
    expect(mem.ticks).toHaveLength(1);
    await run(NOW + 60);
    expect(mem.ticks).toHaveLength(2);
    expect(mem.ticks.map((row) => [row.reason, row.at])).toEqual([
      ["stale_oracle", NOW],
      ["stale_oracle", NOW + 60],
    ]);

    const paused = fakeServer({ paused: true });
    await run(NOW + 70, paused);
    expect(mem.ticks).toHaveLength(3);
    expect(mem.ticks[2]).toMatchObject({
      action: "waiting",
      reason: "paused",
      at: NOW + 70,
    });
  });

  it("backs off repeated swap_pending rows for the same hash but records a new hash", async () => {
    const mem = fakeStore();
    const swapKey = `smart_account:pending_swap:${POLICY}`;
    const run = (now: number, fake: ReturnType<typeof fakeServer>) =>
      runSmartAccountTick(fake.chain, {
        config: CONFIG,
        policy: POLICY,
        now: () => now,
        fetchImpl: fakeQuoteFetch(),
        store: mem.store,
      });

    const first = fakeServer(
      {},
      { pollStatus: (send) => (send === 1 ? "PENDING" : "SUCCESS") },
    );
    const firstResult = await run(NOW, first);
    expect(firstResult.action).toBe("swap_pending");
    expect(firstResult.swapHash).toBe("hash-1");
    expect(mem.ticks).toHaveLength(1);

    const same = fakeServer({}, { txStatuses: { "hash-1": "NOT_FOUND" } });
    const repeated = await run(NOW + 30, same);
    expect(repeated.action).toBe("swap_pending");
    expect(repeated.swapHash).toBe("hash-1");
    expect(same.calls.send).toBe(0);
    expect(mem.ticks).toHaveLength(1);

    await mem.store.setKv(
      swapKey,
      JSON.stringify({
        hash: "hash-3",
        submittedAt: NOW + 40,
        minOut: "99000000",
        feeAmount: "247500",
      }),
    );
    const changed = await run(
      NOW + 40,
      fakeServer({}, { txStatuses: { "hash-3": "NOT_FOUND" } }),
    );
    expect(changed.action).toBe("swap_pending");
    expect(changed.swapHash).toBe("hash-3");
    expect(mem.ticks).toHaveLength(2);

    const repeatedChanged = await run(
      NOW + 70,
      fakeServer({}, { txStatuses: { "hash-3": "NOT_FOUND" } }),
    );
    expect(repeatedChanged.swapHash).toBe("hash-3");
    expect(mem.ticks).toHaveLength(2);

    await run(NOW + 100, fakeServer({}, { txStatuses: { "hash-3": "NOT_FOUND" } }));
    expect(mem.ticks).toHaveLength(3);
    expect(mem.ticks.map((row) => [row.action, row.reason, row.at, row.swapHash])).toEqual([
      ["swap_pending", "pending_swap", NOW, "hash-1"],
      ["swap_pending", "pending_swap", NOW + 40, "hash-3"],
      ["swap_pending", "pending_swap", NOW + 100, "hash-3"],
    ]);
  });

  it("backs off repeated fee_pending rows for the same hash", async () => {
    const mem = fakeStore();
    const run = (now: number, fake: ReturnType<typeof fakeServer>) =>
      runSmartAccountTick(fake.chain, {
        config: CONFIG,
        policy: POLICY,
        now: () => now,
        fetchImpl: fakeQuoteFetch(),
        store: mem.store,
      });

    const first = fakeServer(
      {},
      { pollStatus: (send) => (send === 1 ? "SUCCESS" : "PENDING") },
    );
    const firstResult = await run(NOW, first);
    expect(firstResult.action).toBe("fee_pending");
    expect(firstResult.feeHash).toBe("hash-2");
    expect(mem.ticks).toHaveLength(1);

    const waiting = fakeServer({}, { txStatuses: { "hash-2": "NOT_FOUND" } });
    const repeated = await run(NOW + 30, waiting);
    expect(repeated.action).toBe("fee_pending");
    expect(repeated.feeHash).toBe("hash-2");
    expect(waiting.calls.send).toBe(0);
    expect(mem.ticks).toHaveLength(1);

    await run(NOW + 60, waiting);
    expect(mem.ticks).toHaveLength(2);
    expect(mem.ticks.map((row) => [row.action, row.reason, row.at, row.feeHash])).toEqual([
      ["fee_pending", "pending_fee", NOW, "hash-2"],
      ["fee_pending", "pending_fee", NOW + 60, "hash-2"],
    ]);
  });

  it("holds a per-policy lock so two keeper processes do not send twice", async () => {
    const mem = fakeStore();
    const first = fakeServer();
    const second = fakeServer();
    const options = (fake: ReturnType<typeof fakeServer>) => ({
      config: CONFIG,
      policy: POLICY,
      now: () => NOW,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    const [one, two] = await Promise.all([
      runSmartAccountTick(first.chain, options(first)),
      runSmartAccountTick(second.chain, options(second)),
    ]);
    expect([one.action, two.action].sort()).toEqual(["done", "waiting"]);
    const locked = one.action === "waiting" ? one : two;
    expect(locked.reason).toBe("tick_locked");
    expect(first.calls.send + second.calls.send).toBe(2);
    expect(mem.locks.size).toBe(0);
    expect(
      await mem.store.acquireKvLock(`smart_account:lock:${POLICY}`, "next", NOW, 300),
    ).toBe(true);
  });

  it("skips a held policy lock without making chain calls", async () => {
    const mem = fakeStore();
    expect(
      await mem.store.acquireKvLock(`smart_account:lock:${POLICY}`, "other-keeper", NOW, 300),
    ).toBe(true);
    const fake = fakeServer();
    const result = await runSmartAccountTick(fake.chain, {
      config: CONFIG,
      policy: POLICY,
      now: () => NOW + 10,
      fetchImpl: fakeQuoteFetch(),
      store: mem.store,
    });
    expect(result.action).toBe("waiting");
    expect(result.reason).toBe("tick_locked");
    expect(fake.calls.getAccount).toBe(0);
    expect(fake.calls.send).toBe(0);
  });

  it("runs from the tick loop only when the smart-account option is provided", async () => {
    const kv = new Map<string, string>();
    const locks = new Map<string, { owner: string; expiresAt: number }>();
    const db = {
      getVaults: async () => [],
      getActiveOrders: async () => [],
      getKv: async (key: string) => kv.get(key) ?? null,
      setKv: async (key: string, value: string) => {
        kv.set(key, value);
      },
      acquireKvLock: async (key: string, owner: string, now: number, ttlSecs: number) => {
        const current = locks.get(key);
        if (current && current.expiresAt > now) return false;
        locks.set(key, { owner, expiresAt: now + ttlSecs });
        return true;
      },
      releaseKvLock: async (key: string, owner: string) => {
        const current = locks.get(key);
        if (current?.owner === owner) locks.delete(key);
      },
      insertSmartAccountTick: async () => {},
      getSmartAccountTicks: async () => [],
    } as unknown as Db;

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
