import { randomBytes } from "node:crypto";
import {
  TESTNET_PASSPHRASE,
  buildSmartAccountFeeTransferTx,
  buildSmartAccountSwapTx,
  submitSigned,
  type SubmitResult,
} from "@autopilot/sdk";
import type { Transaction } from "@stellar/stellar-sdk";
import type { ChainCtx } from "./chain.js";

/**
 * Testnet-only keeper helpers for the OpenZeppelin policy prototype.
 *
 * Each helper builds one transaction with a policy-only auth entry (empty
 * signers map, one context rule ID), signs the envelope with the keeper key,
 * and submits it. The fee transfer is a separate call. These helpers are not
 * called by the vault keeper tick loop and need a deployed smart account,
 * policy contract and installed context rules.
 */

export interface SmartAccountSwapRequest {
  smartAccount: string;
  /** Context rule ID installed for the pinned router. */
  swapRuleId: number;
  router: string;
  tokenIn: string;
  /** Base64 XDR of the Aquarius swap-chain ScVal bytes. */
  swapChainXdr: string;
  inAmount: bigint;
  minOut: bigint;
}

export interface SmartAccountFeeTransferRequest {
  smartAccount: string;
  /** Context rule ID installed for the pinned output token contract. */
  feeRuleId: number;
  token: string;
  recipient: string;
  amount: bigint;
}

export interface SmartAccountAuthOptions {
  /** Test override; a fresh random nonce is generated when omitted. */
  nonce?: bigint;
  /** Test override; defaults to latest ledger + 100 when omitted. */
  signatureExpirationLedger?: number;
}

const AUTH_ENTRY_LIFETIME_LEDGERS = 100;

function assertTestnet(chain: ChainCtx): void {
  if (chain.networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new Error("smart-account keeper helpers are testnet-only");
  }
}

function randomAuthNonce(): bigint {
  let nonce = randomBytes(8).readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn;
  if (nonce === 0n) nonce = 1n;
  return nonce;
}

async function resolveAuthWindow(
  chain: ChainCtx,
  options: SmartAccountAuthOptions,
): Promise<{ nonce: bigint; signatureExpirationLedger: number }> {
  let expiration = options.signatureExpirationLedger;
  if (expiration === undefined) {
    const latest = await chain.server.getLatestLedger();
    if (!Number.isInteger(latest.sequence) || latest.sequence < 1) {
      throw new Error("could not read the latest testnet ledger sequence");
    }
    expiration = latest.sequence + AUTH_ENTRY_LIFETIME_LEDGERS;
  }
  return {
    nonce: options.nonce ?? randomAuthNonce(),
    signatureExpirationLedger: expiration,
  };
}

async function signAndSubmit(chain: ChainCtx, tx: Transaction): Promise<SubmitResult> {
  tx.sign(chain.keeper);
  return submitSigned(chain.server, tx);
}

/**
 * Submit the router `swap_chained` call for a policy-only OpenZeppelin rule.
 * The smart account is the `user` argument. The keeper pays the network fee.
 */
export async function submitSmartAccountSwap(
  chain: ChainCtx,
  request: SmartAccountSwapRequest,
  options: SmartAccountAuthOptions = {},
): Promise<SubmitResult> {
  assertTestnet(chain);
  const auth = await resolveAuthWindow(chain, options);
  const tx = await buildSmartAccountSwapTx(
    chain.server,
    chain.networkPassphrase,
    chain.keeper.publicKey(),
    {
      smartAccount: request.smartAccount,
      contextRuleId: request.swapRuleId,
      nonce: auth.nonce,
      signatureExpirationLedger: auth.signatureExpirationLedger,
      router: request.router,
      tokenIn: request.tokenIn,
      swapChainXdr: request.swapChainXdr,
      inAmount: request.inAmount,
      minOut: request.minOut,
    },
  );
  return signAndSubmit(chain, tx);
}

/**
 * Submit the separate token `transfer` fee call for a policy-only OpenZeppelin
 * rule. Call this as its own transaction after a successful swap.
 */
export async function submitSmartAccountFeeTransfer(
  chain: ChainCtx,
  request: SmartAccountFeeTransferRequest,
  options: SmartAccountAuthOptions = {},
): Promise<SubmitResult> {
  assertTestnet(chain);
  const auth = await resolveAuthWindow(chain, options);
  const tx = await buildSmartAccountFeeTransferTx(
    chain.server,
    chain.networkPassphrase,
    chain.keeper.publicKey(),
    {
      smartAccount: request.smartAccount,
      contextRuleId: request.feeRuleId,
      nonce: auth.nonce,
      signatureExpirationLedger: auth.signatureExpirationLedger,
      token: request.token,
      recipient: request.recipient,
      amount: request.amount,
    },
  );
  return signAndSubmit(chain, tx);
}
