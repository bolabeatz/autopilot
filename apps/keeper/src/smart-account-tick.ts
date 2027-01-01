import { randomBytes } from "node:crypto";
import {
  TESTNET_PASSPHRASE,
  computeOracleFloor,
  getAquariusQuote,
  getSmartAccountPendingFee,
  getSmartAccountPolicyConfig,
  getSmartAccountPolicyRule,
  isOracleFresh,
  isSmartAccountPolicyPaused,
  keeperFee,
  minOutFor,
  netAfterKeeperFee,
  readOraclePrice,
  tokenBalance,
  type AquariusQuote,
  type OraclePrice,
  type SmartAccountPolicyConfig,
  type SmartAccountRule,
  type SubmitResult,
} from "@autopilot/sdk";
import { checkTx, type ChainCtx } from "./chain.js";
import type {
  InsertSmartAccountTickInput,
  SmartAccountTickAction,
  SmartAccountTickRow,
} from "./db.js";
import { WAITING_BACKOFF_SECS } from "./decide.js";
import type { SmartAccountEnv } from "./smart-account-env.js";
import {
  submitSmartAccountFeeTransfer,
  submitSmartAccountSwap,
  type SmartAccountAuthOptions,
} from "./smart-account.js";

/**
 * Testnet-only smart-account pass for the keeper tick loop.
 *
 * Runs only when `SMART_ACCOUNT_TICK_ENABLED=1` and the chain passphrase is the
 * testnet passphrase. It reads the policy config, rule and oracle views, runs
 * the same pre-checks as the vault path, then submits the router swap with the
 * swap rule and, after a confirmed swap, the separate token fee transfer with
 * the fee rule for the output token. It needs a deployed smart account, policy
 * contract and installed context rules.
 *
 * Before a new swap, a later tick checks any pending swap or fee transaction
 * hash saved in the keeper store, and reads the policy `get_pending_fee` view
 * to claim an unclaimed fee from an earlier run.
 */

const PENDING_TX_TIMEOUT_SECS = 300;
const SMART_ACCOUNT_LOCK_TTL_SECS = 300;

export interface SmartAccountTickStore {
  getKv(key: string): Promise<string | null>;
  setKv(key: string, value: string): Promise<void>;
  acquireKvLock(key: string, owner: string, now: number, ttlSecs: number): Promise<boolean>;
  releaseKvLock(key: string, owner: string): Promise<void>;
  insertSmartAccountTick(input: InsertSmartAccountTickInput): Promise<void>;
  getSmartAccountTicks(policy: string, limit?: number): Promise<SmartAccountTickRow[]>;
}

export interface SmartAccountTickOptions {
  config: SmartAccountEnv;
  policy: string;
  now?: () => number;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
  swapAuth?: SmartAccountAuthOptions;
  feeAuth?: SmartAccountAuthOptions;
  /** Keeper store for pending transaction state and tick result rows. */
  store?: SmartAccountTickStore;
}

export interface SmartAccountTickSummary {
  action: SmartAccountTickAction;
  reason?: string;
  swapHash?: string;
  feeHash?: string;
  minOut?: string;
  feeAmount?: string;
}

interface PendingTxState {
  hash: string;
  submittedAt: number;
  swapHash?: string;
  minOut?: string;
  feeAmount?: string;
}

interface PendingTxDetails {
  swapHash?: string;
  minOut?: string;
  feeAmount?: string;
}

function shortError(err: unknown, max = 160): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, max);
}

function decodePendingTx(raw: string | null): PendingTxState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.hash !== "string" || record.hash.length === 0) return null;
    if (
      typeof record.submittedAt !== "number" ||
      !Number.isFinite(record.submittedAt) ||
      record.submittedAt < 0
    ) {
      return null;
    }
    const state: PendingTxState = { hash: record.hash, submittedAt: record.submittedAt };
    for (const field of ["swapHash", "minOut", "feeAmount"] as const) {
      const value = record[field];
      if (value === undefined) continue;
      if (typeof value !== "string" || value.length === 0) return null;
      state[field] = value;
    }
    return state;
  } catch {
    return null;
  }
}

function pendingKey(kind: "swap" | "fee", policy: string): string {
  return `smart_account:pending_${kind}:${policy}`;
}

function lockKey(policy: string): string {
  return `smart_account:lock:${policy}`;
}

async function executeSmartAccountTick(
  chain: ChainCtx,
  options: SmartAccountTickOptions,
): Promise<SmartAccountTickSummary> {
  const { config, policy } = options;
  if (
    chain.networkPassphrase !== TESTNET_PASSPHRASE ||
    config.networkPassphrase !== TESTNET_PASSPHRASE
  ) {
    throw new Error("smart-account tick is testnet-only");
  }
  if (!config.tickEnabled) {
    return { action: "disabled", reason: "SMART_ACCOUNT_TICK_ENABLED is not 1" };
  }

  const log = options.log ?? (() => {});
  const now = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const source = chain.keeper.publicKey();
  const wait = (reason: string, detail?: string): SmartAccountTickSummary => {
    log(`${reason}${detail ? `: ${detail}` : ""}`);
    return { action: "waiting", reason };
  };
  if (config.policy !== policy) {
    return wait("config_mismatch", "SMART_ACCOUNT_POLICY does not match the policy argument");
  }

  const store = options.store;
  const swapKey = pendingKey("swap", policy);
  const feeKey = pendingKey("fee", policy);
  const readState = async (
    key: string,
    label: "swap" | "fee",
  ): Promise<PendingTxState | null> => {
    if (!store) return null;
    const raw = await store.getKv(key);
    if (!raw) return null;
    const state = decodePendingTx(raw);
    if (!state) throw new Error(`invalid pending ${label} state`);
    return state;
  };
  const saveState = async (
    key: string,
    hash: string,
    details: PendingTxDetails = {},
  ): Promise<boolean> => {
    if (!store) return true;
    try {
      const value: Record<string, string | number> = { hash, submittedAt: now };
      for (const field of ["swapHash", "minOut", "feeAmount"] as const) {
        const detail = details[field];
        if (detail) value[field] = detail;
      }
      await store.setKv(key, JSON.stringify(value));
      return true;
    } catch (err) {
      log(`pending state save failed: ${shortError(err)}`);
      return false;
    }
  };
  const clearState = async (key: string): Promise<boolean> => {
    if (!store) return true;
    try {
      await store.setKv(key, "");
      return true;
    } catch (err) {
      log(`pending state clear failed: ${shortError(err)}`);
      return false;
    }
  };

  const tickLockKey = lockKey(policy);
  let lockOwner: string | undefined;
  if (store) {
    lockOwner = randomBytes(8).toString("hex");
    let acquired: boolean;
    try {
      acquired = await store.acquireKvLock(
        tickLockKey,
        lockOwner,
        now,
        SMART_ACCOUNT_LOCK_TTL_SECS,
      );
    } catch (err) {
      return wait("rpc_error", shortError(err));
    }
    if (!acquired) {
      return wait("tick_locked", "another keeper holds the policy tick lock");
    }
  }
  try {
  let policyConfig: SmartAccountPolicyConfig;
  try {
    policyConfig = await getSmartAccountPolicyConfig(
      chain.server,
      chain.networkPassphrase,
      source,
      policy,
    );
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }
  if (
    policyConfig.account !== config.smartAccount ||
    policyConfig.router !== config.router ||
    policyConfig.xlm !== config.tokens.xlm ||
    policyConfig.quoteAsset !== config.tokens.usdc
  ) {
    return wait("config_mismatch", "env values do not match the policy config");
  }

  let pendingSwap: PendingTxState | null;
  let pendingFeeTx: PendingTxState | null;
  try {
    pendingSwap = await readState(swapKey, "swap");
    pendingFeeTx = await readState(feeKey, "fee");
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }

  let recoveredSwapHash: string | undefined;
  let recoveredSwapMinOut: string | undefined;
  let recoveredSwapFeeAmount: string | undefined;
  if (pendingSwap) {
    let txState: "SUCCESS" | "FAILED" | "NOT_FOUND";
    try {
      txState = await checkTx(chain, pendingSwap.hash);
    } catch (err) {
      return wait("rpc_error", shortError(err));
    }
    if (txState === "SUCCESS") {
      if (!(await clearState(swapKey))) {
        return wait("rpc_error", "could not clear pending swap state");
      }
      recoveredSwapHash = pendingSwap.hash;
      recoveredSwapMinOut = pendingSwap.minOut;
      recoveredSwapFeeAmount = pendingSwap.feeAmount;
      log(`pending swap ${pendingSwap.hash} confirmed`);
    } else if (txState === "FAILED") {
      if (!(await clearState(swapKey))) {
        return wait("rpc_error", "could not clear pending swap state");
      }
      return {
        action: "swap_failed",
        reason: "recovered_swap_failed",
        swapHash: pendingSwap.hash,
        minOut: pendingSwap.minOut,
        feeAmount: pendingSwap.feeAmount,
      };
    } else if (now - pendingSwap.submittedAt > PENDING_TX_TIMEOUT_SECS) {
      if (!(await clearState(swapKey))) {
        return wait("rpc_error", "could not clear pending swap state");
      }
      log(`pending swap ${pendingSwap.hash} timed out; clearing state`);
      return {
        action: "waiting",
        reason: "pending_swap_timeout",
        swapHash: pendingSwap.hash,
        minOut: pendingSwap.minOut,
        feeAmount: pendingSwap.feeAmount,
      };
    } else {
      return {
        action: "swap_pending",
        reason: "pending_swap",
        swapHash: pendingSwap.hash,
        minOut: pendingSwap.minOut,
        feeAmount: pendingSwap.feeAmount,
      };
    }
  }

  if (pendingFeeTx) {
    const feeSwapHash = pendingFeeTx.swapHash ?? recoveredSwapHash;
    const feeMinOut = pendingFeeTx.minOut ?? recoveredSwapMinOut;
    const feeAmount = pendingFeeTx.feeAmount ?? recoveredSwapFeeAmount;
    let txState: "SUCCESS" | "FAILED" | "NOT_FOUND";
    try {
      txState = await checkTx(chain, pendingFeeTx.hash);
    } catch (err) {
      return wait("rpc_error", shortError(err));
    }
    if (txState === "SUCCESS") {
      if (!(await clearState(feeKey))) {
        return wait("rpc_error", "could not clear pending fee state");
      }
      log(`pending fee ${pendingFeeTx.hash} confirmed`);
      return {
        action: "recovered",
        reason: "recovered_fee",
        swapHash: feeSwapHash,
        feeHash: pendingFeeTx.hash,
        minOut: feeMinOut,
        feeAmount,
      };
    } else if (txState === "FAILED") {
      if (!(await clearState(feeKey))) {
        return wait("rpc_error", "could not clear pending fee state");
      }
      log(`pending fee ${pendingFeeTx.hash} failed; clearing state`);
      return {
        action: "fee_failed",
        reason: "recovered_fee_failed",
        swapHash: feeSwapHash,
        feeHash: pendingFeeTx.hash,
        minOut: feeMinOut,
        feeAmount,
      };
    } else if (now - pendingFeeTx.submittedAt > PENDING_TX_TIMEOUT_SECS) {
      if (!(await clearState(feeKey))) {
        return wait("rpc_error", "could not clear pending fee state");
      }
      log(`pending fee ${pendingFeeTx.hash} timed out; clearing state`);
      return {
        action: "waiting",
        reason: "pending_fee_timeout",
        swapHash: feeSwapHash,
        feeHash: pendingFeeTx.hash,
        minOut: feeMinOut,
        feeAmount,
      };
    } else {
      return {
        action: "fee_pending",
        reason: "pending_fee",
        swapHash: feeSwapHash,
        feeHash: pendingFeeTx.hash,
        minOut: feeMinOut,
        feeAmount,
      };
    }
  }

  let pendingFee;
  try {
    pendingFee = await getSmartAccountPendingFee(
      chain.server,
      chain.networkPassphrase,
      source,
      policy,
    );
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }
  if (pendingFee) {
    if (pendingFee.recipient !== config.feeRecipient) {
      return wait(
        "config_mismatch",
        "pending fee recipient does not match SMART_ACCOUNT_FEE_RECIPIENT",
      );
    }
    let feeRuleId: number;
    if (pendingFee.token === config.tokens.xlm) {
      feeRuleId = config.feeRuleIds.xlm;
    } else if (pendingFee.token === config.tokens.usdc) {
      feeRuleId = config.feeRuleIds.usdc;
    } else {
      return wait("config_mismatch", "pending fee token is not a pinned testnet token");
    }

    let feeResult: SubmitResult;
    try {
      feeResult = await submitSmartAccountFeeTransfer(
        chain,
        {
          smartAccount: config.smartAccount,
          feeRuleId,
          token: pendingFee.token,
          recipient: config.feeRecipient,
          amount: pendingFee.maxAmount,
        },
        options.feeAuth ?? {},
      );
    } catch (err) {
      return {
        action: "fee_failed",
        reason: shortError(err),
        swapHash: recoveredSwapHash,
        minOut: recoveredSwapMinOut,
        feeAmount: pendingFee.maxAmount.toString(),
      };
    }
    if (feeResult.status === "FAILED") {
      return {
        action: "fee_failed",
        reason: feeResult.error ?? "fee transfer failed",
        swapHash: recoveredSwapHash,
        feeHash: feeResult.hash,
        minOut: recoveredSwapMinOut,
        feeAmount: pendingFee.maxAmount.toString(),
      };
    }
    if (feeResult.status !== "SUCCESS") {
      const feeAmount = pendingFee.maxAmount.toString();
      const saved = await saveState(feeKey, feeResult.hash, {
        swapHash: recoveredSwapHash,
        minOut: recoveredSwapMinOut,
        feeAmount,
      });
      return {
        action: "fee_pending",
        reason: saved ? "pending_fee" : "pending_state_save_failed",
        swapHash: recoveredSwapHash,
        feeHash: feeResult.hash,
        minOut: recoveredSwapMinOut,
        feeAmount,
      };
    }
    log(`recovered unclaimed fee in ${feeResult.hash}${recoveredSwapHash ? ` for swap ${recoveredSwapHash}` : ""}`);
    return {
      action: "recovered",
      reason: "recovered_fee",
      swapHash: recoveredSwapHash,
      feeHash: feeResult.hash,
      minOut: recoveredSwapMinOut,
      feeAmount: pendingFee.maxAmount.toString(),
    };
  }
  if (recoveredSwapHash) {
    return {
      action: "recovered",
      reason: "recovered_swap",
      swapHash: recoveredSwapHash,
      minOut: recoveredSwapMinOut,
      feeAmount: recoveredSwapFeeAmount,
    };
  }

  let rule: SmartAccountRule | null;
  try {
    rule = await getSmartAccountPolicyRule(chain.server, chain.networkPassphrase, source, policy);
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }
  if (!rule) return wait("no_rule");
  if (rule.remainingIn < rule.amountIn) return wait("budget_exhausted");

  let sellXlm: boolean;
  let feeRuleId: number;
  if (rule.tokenIn === config.tokens.xlm && rule.tokenOut === config.tokens.usdc) {
    sellXlm = true;
    feeRuleId = config.feeRuleIds.usdc;
  } else if (rule.tokenIn === config.tokens.usdc && rule.tokenOut === config.tokens.xlm) {
    sellXlm = false;
    feeRuleId = config.feeRuleIds.xlm;
  } else {
    return wait("unsupported_pair");
  }
  if (rule.keeperFeeTo !== config.feeRecipient) {
    return wait("config_mismatch", "SMART_ACCOUNT_FEE_RECIPIENT does not match the rule");
  }
  if (rule.status !== "active") return wait("rule_not_active");
  if (rule.expiresAt !== 0 && now > rule.expiresAt) return wait("expired");
  if (now < rule.nextRunAt) return wait("not_due");

  try {
    if (await isSmartAccountPolicyPaused(chain.server, chain.networkPassphrase, source, policy)) {
      return wait("paused");
    }
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }

  let price: OraclePrice;
  try {
    price = await readOraclePrice(chain.server, policyConfig.oracle, source, {
      networkPassphrase: chain.networkPassphrase,
    });
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }
  if (!isOracleFresh(price.updatedAt, now, policyConfig.maxOracleAgeSecs)) {
    return wait("stale_oracle");
  }

  let balance: bigint;
  try {
    balance = await tokenBalance(
      chain.server,
      chain.networkPassphrase,
      source,
      rule.tokenIn,
      config.smartAccount,
    );
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }
  if (balance < rule.amountIn) return wait("insufficient_balance");

  let quote: AquariusQuote;
  try {
    quote = await getAquariusQuote(rule.tokenIn, rule.tokenOut, rule.amountIn, {
      apiUrl: chain.aquariusUrl,
      fetchImpl: options.fetchImpl,
    });
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }
  if (!quote.success || !quote.swapChainXdr || quote.amountWithFee <= 0n) {
    return wait("no_route");
  }

  const floor = computeOracleFloor(
    rule.amountIn,
    price.price7,
    sellXlm,
    rule.maxSlippageBps,
  );
  if (floor > quote.amountWithFee) {
    return wait("price_off_market", `oracle floor ${floor} is above quote ${quote.amountWithFee}`);
  }
  const feeBps = policyConfig.keeperFeeBps;
  if (floor > netAfterKeeperFee(quote.amountWithFee, feeBps)) {
    return wait(
      "price_off_market",
      `oracle floor ${floor} is above quote net after the ${feeBps} bps keeper fee`,
    );
  }
  const minOut = minOutFor(quote.amountWithFee, floor);
  const feeAmount = keeperFee(minOut, feeBps);

  let swapResult: SubmitResult;
  try {
    swapResult = await submitSmartAccountSwap(
      chain,
      {
        smartAccount: config.smartAccount,
        swapRuleId: config.swapRuleId,
        router: config.router,
        tokenIn: rule.tokenIn,
        swapChainXdr: quote.swapChainXdr,
        inAmount: rule.amountIn,
        minOut,
      },
      options.swapAuth ?? {},
    );
  } catch (err) {
    return {
      action: "swap_failed",
      reason: shortError(err),
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    };
  }
  if (swapResult.status === "FAILED") {
    return {
      action: "swap_failed",
      reason: swapResult.error ?? "swap failed",
      swapHash: swapResult.hash,
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    };
  }
  if (swapResult.status !== "SUCCESS") {
    const saved = await saveState(swapKey, swapResult.hash, {
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    });
    return {
      action: "swap_pending",
      reason: saved ? "pending_swap" : "pending_state_save_failed",
      swapHash: swapResult.hash,
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    };
  }
  if (feeAmount <= 0n) {
    return {
      action: "done",
      reason: "no_fee",
      swapHash: swapResult.hash,
      minOut: minOut.toString(),
      feeAmount: "0",
    };
  }

  let feeResult: SubmitResult;
  try {
    feeResult = await submitSmartAccountFeeTransfer(
      chain,
      {
        smartAccount: config.smartAccount,
        feeRuleId,
        token: rule.tokenOut,
        recipient: config.feeRecipient,
        amount: feeAmount,
      },
      options.feeAuth ?? {},
    );
  } catch (err) {
    return {
      action: "fee_failed",
      reason: shortError(err),
      swapHash: swapResult.hash,
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    };
  }
  if (feeResult.status === "FAILED") {
    return {
      action: "fee_failed",
      reason: feeResult.error ?? "fee transfer failed",
      swapHash: swapResult.hash,
      feeHash: feeResult.hash,
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    };
  }
  if (feeResult.status !== "SUCCESS") {
    const saved = await saveState(feeKey, feeResult.hash, {
      swapHash: swapResult.hash,
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    });
    return {
      action: "fee_pending",
      reason: saved ? "pending_fee" : "pending_state_save_failed",
      swapHash: swapResult.hash,
      feeHash: feeResult.hash,
      minOut: minOut.toString(),
      feeAmount: feeAmount.toString(),
    };
  }
  log(`swap ${swapResult.hash} confirmed, fee ${feeResult.hash} confirmed`);
  return {
    action: "done",
    swapHash: swapResult.hash,
    feeHash: feeResult.hash,
    minOut: minOut.toString(),
    feeAmount: feeAmount.toString(),
  };
  } finally {
    if (store && lockOwner) {
      try {
        await store.releaseKvLock(tickLockKey, lockOwner);
      } catch (err) {
        log(`smart-account tick lock release failed: ${shortError(err)}`);
      }
    }
  }
}

const BACKOFF_ACTIONS: ReadonlySet<SmartAccountTickAction> = new Set([
  "waiting",
  "swap_pending",
  "fee_pending",
]);

function shouldSkipDuplicateTickRow(
  last: SmartAccountTickRow | undefined,
  summary: SmartAccountTickSummary,
  at: number,
): boolean {
  if (!last || summary.reason === undefined) return false;
  if (last.action !== summary.action || last.reason !== summary.reason) return false;
  if (summary.swapHash !== undefined && last.swap_hash !== summary.swapHash) return false;
  if (summary.feeHash !== undefined && last.fee_hash !== summary.feeHash) return false;
  return at - last.at < WAITING_BACKOFF_SECS;
}

async function recordSmartAccountTick(
  store: SmartAccountTickStore,
  options: SmartAccountTickOptions,
  summary: SmartAccountTickSummary,
): Promise<void> {
  const at = options.now ? options.now() : Math.floor(Date.now() / 1000);
  if (BACKOFF_ACTIONS.has(summary.action)) {
    const last = (await store.getSmartAccountTicks(options.policy, 1))[0];
    if (shouldSkipDuplicateTickRow(last, summary, at)) return;
  }
  await store.insertSmartAccountTick({
    policy: options.policy,
    smartAccount: options.config.smartAccount,
    at,
    action: summary.action,
    reason: summary.reason ?? null,
    swapHash: summary.swapHash ?? null,
    feeHash: summary.feeHash ?? null,
    minOut: summary.minOut ?? null,
    feeAmount: summary.feeAmount ?? null,
  });
}

export async function runSmartAccountTick(
  chain: ChainCtx,
  options: SmartAccountTickOptions,
): Promise<SmartAccountTickSummary> {
  const summary = await executeSmartAccountTick(chain, options);
  if (options.store) {
    try {
      await recordSmartAccountTick(options.store, options, summary);
    } catch (err) {
      const log = options.log ?? (() => {});
      log(`smart-account tick result save failed: ${shortError(err)}`);
    }
  }
  return summary;
}
