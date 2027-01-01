import { randomBytes } from "node:crypto";
import type { Transaction, rpc } from "@stellar/stellar-sdk";
import {
  TESTNET_PASSPHRASE,
  buildSmartAccountFeeTransferTx,
  buildSmartAccountSwapTx,
  getAquariusQuote,
} from "@autopilot/sdk";
import type { SmartAccountEnv } from "./smart-account-env.js";

/**
 * Build both testnet smart-account policy transactions for inspection.
 *
 * This reads an Aquarius quote and uses RPC simulation through the SDK
 * transaction builders. It does not sign or send either transaction.
 */

const AUTH_ENTRY_LIFETIME_LEDGERS = 100;

export interface SmartAccountDryRunOptions {
  config: SmartAccountEnv;
  server: rpc.Server;
  /** Existing testnet account used as the transaction source. */
  source: string;
  networkPassphrase?: string;
  /** Input token. Default: XLM. The output token is the other pinned token. */
  tokenIn?: "XLM" | "USDC";
  amountIn: bigint;
  feeAmount: bigint;
  /** Test overrides; random positive nonces are generated when omitted. */
  nonce?: bigint;
  feeNonce?: bigint;
  signatureExpirationLedger?: number;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface SmartAccountDryRunResult {
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  minOut: bigint;
  feeAmount: bigint;
  swapRuleId: number;
  feeRuleId: number;
  swapNonce: bigint;
  feeNonce: bigint;
  signatureExpirationLedger: number;
  swapTx: Transaction;
  feeTx: Transaction;
}

function randomAuthNonce(): bigint {
  let nonce = randomBytes(8).readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn;
  if (nonce === 0n) nonce = 1n;
  return nonce;
}

export async function buildSmartAccountDryRun(
  options: SmartAccountDryRunOptions,
): Promise<SmartAccountDryRunResult> {
  const networkPassphrase = options.networkPassphrase ?? options.config.networkPassphrase;
  if (
    networkPassphrase !== TESTNET_PASSPHRASE ||
    options.config.networkPassphrase !== TESTNET_PASSPHRASE
  ) {
    throw new Error("smart-account dry run is testnet-only");
  }
  if (options.amountIn <= 0n) {
    throw new Error("amountIn must be positive");
  }
  if (options.feeAmount <= 0n) {
    throw new Error("feeAmount must be positive");
  }

  const tokenSide = options.tokenIn ?? "XLM";
  let tokenIn: string;
  let tokenOut: string;
  let feeRuleId: number;
  if (tokenSide === "XLM") {
    tokenIn = options.config.tokens.xlm;
    tokenOut = options.config.tokens.usdc;
    feeRuleId = options.config.feeRuleIds.usdc;
  } else if (tokenSide === "USDC") {
    tokenIn = options.config.tokens.usdc;
    tokenOut = options.config.tokens.xlm;
    feeRuleId = options.config.feeRuleIds.xlm;
  } else {
    throw new Error("tokenIn must be XLM or USDC");
  }

  let expiration = options.signatureExpirationLedger;
  if (expiration === undefined) {
    const latest = await options.server.getLatestLedger();
    if (!Number.isInteger(latest.sequence) || latest.sequence < 1) {
      throw new Error("could not read the latest testnet ledger sequence");
    }
    expiration = latest.sequence + AUTH_ENTRY_LIFETIME_LEDGERS;
  }

  const quote = await getAquariusQuote(tokenIn, tokenOut, options.amountIn, {
    apiUrl: options.apiUrl,
    fetchImpl: options.fetchImpl,
  });
  if (!quote.success || quote.swapChainXdr === null) {
    throw new Error("Aquarius quote returned no route for this swap");
  }
  if (quote.amountWithFee <= 0n) {
    throw new Error("Aquarius quote returned zero output");
  }

  const swapNonce = options.nonce ?? randomAuthNonce();
  let feeNonce = options.feeNonce ?? randomAuthNonce();
  if (feeNonce === swapNonce) {
    feeNonce = swapNonce === 0x7fff_ffff_ffff_ffffn ? 1n : swapNonce + 1n;
  }

  const swapTx = await buildSmartAccountSwapTx(
    options.server,
    networkPassphrase,
    options.source,
    {
      smartAccount: options.config.smartAccount,
      contextRuleId: options.config.swapRuleId,
      nonce: swapNonce,
      signatureExpirationLedger: expiration,
      router: options.config.router,
      tokenIn,
      swapChainXdr: quote.swapChainXdr,
      inAmount: options.amountIn,
      minOut: quote.amountWithFee,
    },
  );
  const feeTx = await buildSmartAccountFeeTransferTx(
    options.server,
    networkPassphrase,
    options.source,
    {
      smartAccount: options.config.smartAccount,
      contextRuleId: feeRuleId,
      nonce: feeNonce,
      signatureExpirationLedger: expiration,
      token: tokenOut,
      recipient: options.config.feeRecipient,
      amount: options.feeAmount,
    },
  );

  return {
    tokenIn,
    tokenOut,
    amountIn: options.amountIn,
    minOut: quote.amountWithFee,
    feeAmount: options.feeAmount,
    swapRuleId: options.config.swapRuleId,
    feeRuleId,
    swapNonce,
    feeNonce,
    signatureExpirationLedger: expiration,
    swapTx,
    feeTx,
  };
}
