import {
  TESTNET_PASSPHRASE,
  computeOracleFloor,
  getAquariusQuote,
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
import type { ChainCtx } from "./chain.js";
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
 */

export type SmartAccountTickAction =
  | "disabled"
  | "waiting"
  | "swap_pending"
  | "swap_failed"
  | "fee_pending"
  | "fee_failed"
  | "done";

export interface SmartAccountTickOptions {
  config: SmartAccountEnv;
  policy: string;
  now?: () => number;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
  swapAuth?: SmartAccountAuthOptions;
  feeAuth?: SmartAccountAuthOptions;
}

export interface SmartAccountTickSummary {
  action: SmartAccountTickAction;
  reason?: string;
  swapHash?: string;
  feeHash?: string;
  minOut?: string;
  feeAmount?: string;
}

function shortError(err: unknown, max = 160): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, max);
}

export async function runSmartAccountTick(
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

  let rule: SmartAccountRule | null;
  try {
    rule = await getSmartAccountPolicyRule(chain.server, chain.networkPassphrase, source, policy);
  } catch (err) {
    return wait("rpc_error", shortError(err));
  }
  if (!rule) return wait("no_rule");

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
    return {
      action: "swap_pending",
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
    return {
      action: "fee_pending",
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
}
