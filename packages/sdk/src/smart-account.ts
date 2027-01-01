import {
  Address,
  BASE_FEE,
  Operation,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  xdr,
  rpc,
} from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "./addresses.js";
import { simulateView } from "./contracts.js";
import { MAX_KEEPER_FEE_BPS, MAX_SLIPPAGE_BPS } from "./math.js";
import { MAX_ORACLE_AGE_SECS } from "./oracle.js";

/**
 * Testnet-only OpenZeppelin smart-account helpers for the DCA policy prototype.
 *
 * These helpers build policy-only auth entries: the AuthPayload has an empty
 * signers map and one context rule ID. No passkey signature, owner admin rule,
 * or live deployment is included. The policy contract must be installed on the
 * matching CallContract context rule.
 */

export interface OpenZeppelinAuthBase {
  /** Smart account contract address (C...). */
  smartAccount: string;
  /** Context rule ID installed for the router or token contract. */
  contextRuleId: number;
  /** Unique positive i64 nonce for this smart-account auth entry. */
  nonce: bigint;
  /** Ledger after which the auth entry expires (u32). */
  signatureExpirationLedger: number;
}

export interface OpenZeppelinSwapAuthEntryParams extends OpenZeppelinAuthBase {
  router: string;
  tokenIn: string;
  /** Base64 XDR of the Aquarius swap-chain ScVal bytes. */
  swapChainXdr: string;
  inAmount: bigint;
  minOut: bigint;
}

export interface OpenZeppelinFeeTransferAuthEntryParams extends OpenZeppelinAuthBase {
  /** Pinned output token contract (testnet XLM or USDC SAC). */
  token: string;
  /** Allowed keeper fee recipient from the policy rule. */
  recipient: string;
  amount: bigint;
}

const U32_MAX = 0xffff_ffff;
const I64_MAX = 0x7fff_ffff_ffff_ffffn;
const I128_MAX = (1n << 127n) - 1n;

function assertTestnet(networkPassphrase: string): void {
  if (networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new Error("smart-account auth helpers are testnet-only");
  }
}

function parseAddress(value: string, field: string): Address {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${field} must be a Stellar address`);
  }
  try {
    return Address.fromString(value);
  } catch {
    throw new Error(`${field} must be a valid Stellar address`);
  }
}

function contractAddress(value: string, field: string): Address {
  const address = parseAddress(value, field);
  if (address.type !== "contract") {
    throw new Error(`${field} must be a contract address (C...)`);
  }
  return address;
}

function assertRuleId(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0 || value > U32_MAX) {
    throw new Error(`${field} must be a u32 integer`);
  }
  return value;
}

function assertNonce(value: bigint): bigint {
  if (typeof value !== "bigint" || value <= 0n || value > I64_MAX) {
    throw new Error("nonce must be a positive i64 bigint");
  }
  return value;
}

function assertExpiration(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > U32_MAX) {
    throw new Error("signatureExpirationLedger must be a positive u32 integer");
  }
  return value;
}

function assertPositiveI128(value: bigint, field: string): bigint {
  if (typeof value !== "bigint" || value <= 0n || value > I128_MAX) {
    throw new Error(`${field} must be a positive i128 bigint`);
  }
  return value;
}

function parseSwapChain(swapChainXdr: string): xdr.ScVal {
  if (typeof swapChainXdr !== "string" || swapChainXdr.trim().length === 0) {
    throw new Error("swapChainXdr must be a Base64 ScVal");
  }
  let value: xdr.ScVal;
  try {
    value = xdr.ScVal.fromXDR(swapChainXdr, "base64");
  } catch {
    throw new Error("swapChainXdr must be a Base64 ScVal");
  }
  if (value.type !== "scvBytes") {
    throw new Error("swapChainXdr must encode ScVal bytes");
  }
  return value;
}

/**
 * Encode the OpenZeppelin `AuthPayload` for one policy-only context rule.
 * The XDR map keys are sorted: `context_rule_ids`, then `signers` (empty map).
 */
export function buildOpenZeppelinAuthPayload(contextRuleId: number): xdr.ScVal {
  const ruleId = assertRuleId(contextRuleId, "contextRuleId");
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(ruleId)]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signers"),
      val: xdr.ScVal.scvMap([]),
    }),
  ]);
}

function buildEntry(
  smartAccount: Address,
  contextRuleId: number,
  nonce: bigint,
  signatureExpirationLedger: number,
  target: Address,
  fnName: string,
  args: xdr.ScVal[],
): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: smartAccount.toScAddress(),
        nonce: xdr.Int64(nonce),
        signatureExpirationLedger,
        signature: buildOpenZeppelinAuthPayload(contextRuleId),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: target.toScAddress(),
          functionName: fnName,
          args,
        }),
      ),
      subInvocations: [],
    }),
  });
}

interface SwapParts {
  smartAccount: Address;
  router: Address;
  contextRuleId: number;
  nonce: bigint;
  signatureExpirationLedger: number;
  args: xdr.ScVal[];
}

interface FeeTransferParts {
  smartAccount: Address;
  token: Address;
  contextRuleId: number;
  nonce: bigint;
  signatureExpirationLedger: number;
  args: xdr.ScVal[];
}

function swapParts(params: OpenZeppelinSwapAuthEntryParams): SwapParts {
  const smartAccount = contractAddress(params.smartAccount, "smartAccount");
  const router = contractAddress(params.router, "router");
  const tokenIn = contractAddress(params.tokenIn, "tokenIn");
  const swapChain = parseSwapChain(params.swapChainXdr);
  const inAmount = assertPositiveI128(params.inAmount, "inAmount");
  const minOut = assertPositiveI128(params.minOut, "minOut");
  return {
    smartAccount,
    router,
    contextRuleId: assertRuleId(params.contextRuleId, "contextRuleId"),
    nonce: assertNonce(params.nonce),
    signatureExpirationLedger: assertExpiration(params.signatureExpirationLedger),
    args: [
      smartAccount.toScVal(),
      swapChain,
      tokenIn.toScVal(),
      nativeToScVal(inAmount, { type: "u128" }),
      nativeToScVal(minOut, { type: "u128" }),
    ],
  };
}

function feeTransferParts(params: OpenZeppelinFeeTransferAuthEntryParams): FeeTransferParts {
  const smartAccount = contractAddress(params.smartAccount, "smartAccount");
  const token = contractAddress(params.token, "token");
  const recipient = parseAddress(params.recipient, "recipient");
  if (recipient.toString() === smartAccount.toString()) {
    throw new Error("recipient must not be the smart account");
  }
  const amount = assertPositiveI128(params.amount, "amount");
  return {
    smartAccount,
    token,
    contextRuleId: assertRuleId(params.contextRuleId, "contextRuleId"),
    nonce: assertNonce(params.nonce),
    signatureExpirationLedger: assertExpiration(params.signatureExpirationLedger),
    args: [
      smartAccount.toScVal(),
      recipient.toScVal(),
      nativeToScVal(amount, { type: "i128" }),
    ],
  };
}

function swapEntry(parts: SwapParts): xdr.SorobanAuthorizationEntry {
  return buildEntry(
    parts.smartAccount,
    parts.contextRuleId,
    parts.nonce,
    parts.signatureExpirationLedger,
    parts.router,
    "swap_chained",
    parts.args,
  );
}

function feeTransferEntry(parts: FeeTransferParts): xdr.SorobanAuthorizationEntry {
  return buildEntry(
    parts.smartAccount,
    parts.contextRuleId,
    parts.nonce,
    parts.signatureExpirationLedger,
    parts.token,
    "transfer",
    parts.args,
  );
}

/** Build the OpenZeppelin auth entry for the router `swap_chained` call. */
export function buildOpenZeppelinSwapAuthEntry(
  params: OpenZeppelinSwapAuthEntryParams,
): xdr.SorobanAuthorizationEntry {
  return swapEntry(swapParts(params));
}

/** Build the OpenZeppelin auth entry for the separate token `transfer` fee call. */
export function buildOpenZeppelinFeeTransferAuthEntry(
  params: OpenZeppelinFeeTransferAuthEntryParams,
): xdr.SorobanAuthorizationEntry {
  return feeTransferEntry(feeTransferParts(params));
}

async function buildAuthorizedTx(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  auth: xdr.SorobanAuthorizationEntry[],
): Promise<Transaction> {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
    .addOperation(
      Operation.invokeContractFunction({
        contract: contractId,
        function: method,
        args,
        auth,
      }),
    )
    .setTimeout(180)
    .build();
  const prepared = await server.prepareTransaction(tx);
  if (!(prepared instanceof Transaction)) {
    throw new Error("unexpected fee-bump transaction from prepareTransaction");
  }
  return prepared;
}

/**
 * Build and prepare a testnet transaction that calls the router `swap_chained`
 * with the smart account as `user` and one policy-only OpenZeppelin auth entry.
 */
export async function buildSmartAccountSwapTx(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  params: OpenZeppelinSwapAuthEntryParams,
): Promise<Transaction> {
  assertTestnet(networkPassphrase);
  const parts = swapParts(params);
  return buildAuthorizedTx(
    server,
    networkPassphrase,
    source,
    parts.router.toString(),
    "swap_chained",
    parts.args,
    [swapEntry(parts)],
  );
}

/**
 * Build and prepare a separate testnet transaction for the token `transfer` fee
 * call with the smart account as `from` and one policy-only auth entry.
 */
export async function buildSmartAccountFeeTransferTx(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  params: OpenZeppelinFeeTransferAuthEntryParams,
): Promise<Transaction> {
  assertTestnet(networkPassphrase);
  const parts = feeTransferParts(params);
  return buildAuthorizedTx(
    server,
    networkPassphrase,
    source,
    parts.token.toString(),
    "transfer",
    parts.args,
    [feeTransferEntry(parts)],
  );
}

/** Policy config view (`get_config`) of the DCA policy prototype. */
export interface SmartAccountPolicyConfig {
  account: string;
  xlm: string;
  quoteAsset: string;
  router: string;
  oracle: string;
  maxSlippageBps: number;
  maxOracleAgeSecs: number;
  keeperFeeBps: number;
}

export type SmartAccountRuleStatus = "active" | "cancelled" | "completed";

/** Pending keeper fee view (`get_pending_fee`) of the policy prototype. */
export interface SmartAccountPendingFee {
  token: string;
  recipient: string;
  maxAmount: bigint;
}

/** DCA rule view (`get_rule`) of the policy prototype. */
export interface SmartAccountRule {
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  remainingIn: bigint;
  intervalSecs: number;
  nextRunAt: number;
  expiresAt: number;
  maxSlippageBps: number;
  keeperFeeTo: string;
  status: SmartAccountRuleStatus;
}

interface RawPolicyConfig {
  account: string;
  xlm: string;
  quote_asset: string;
  router: string;
  oracle: string;
  max_slippage_bps: number | string;
  max_oracle_age_secs: number | string;
  keeper_fee_bps: number | string;
}

interface RawPendingFee {
  token: string;
  recipient: string;
  max_amount: bigint | number | string;
}

interface RawRule {
  token_in: string;
  token_out: string;
  amount_in: bigint | number | string;
  remaining_in: bigint | number | string;
  interval_secs: bigint | number | string;
  next_run_at: bigint | number | string;
  expires_at: bigint | number | string;
  max_slippage_bps: number | string;
  keeper_fee_to: string;
  status: string | number | bigint;
}

function decodeRuleStatus(value: string | number | bigint): SmartAccountRuleStatus {
  if (typeof value === "number" || typeof value === "bigint") {
    if (value === 0 || value === 0n) return "active";
    if (value === 1 || value === 1n) return "cancelled";
    if (value === 2 || value === 2n) return "completed";
    throw new Error(`unknown smart-account rule status: ${String(value)}`);
  }
  if (typeof value !== "string") {
    throw new Error(`unknown smart-account rule status: ${String(value)}`);
  }
  const status = value.toLowerCase();
  if (status === "active" || status === "cancelled" || status === "completed") return status;
  throw new Error(`unknown smart-account rule status: ${value}`);
}

function decodePolicyNumber(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (
    (typeof value !== "number" && typeof value !== "string" && typeof value !== "bigint") ||
    (typeof value === "string" && value.trim() === "")
  ) {
    throw new Error(`invalid smart-account policy ${field}`);
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new Error(`invalid smart-account policy ${field}`);
  }
  return num;
}

/** Read the policy `get_config` view. Testnet-only, read-only simulation. */
export async function getSmartAccountPolicyConfig(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  policy: string,
): Promise<SmartAccountPolicyConfig> {
  assertTestnet(networkPassphrase);
  const contract = contractAddress(policy, "policy").toString();
  const raw = await simulateView<RawPolicyConfig>(
    server,
    networkPassphrase,
    source,
    contract,
    "get_config",
  );
  return {
    account: String(raw.account),
    xlm: String(raw.xlm),
    quoteAsset: String(raw.quote_asset),
    router: String(raw.router),
    oracle: String(raw.oracle),
    maxSlippageBps: decodePolicyNumber(
      raw.max_slippage_bps,
      "max_slippage_bps",
      0,
      MAX_SLIPPAGE_BPS,
    ),
    maxOracleAgeSecs: decodePolicyNumber(
      raw.max_oracle_age_secs,
      "max_oracle_age_secs",
      1,
      MAX_ORACLE_AGE_SECS,
    ),
    keeperFeeBps: decodePolicyNumber(
      raw.keeper_fee_bps,
      "keeper_fee_bps",
      0,
      MAX_KEEPER_FEE_BPS,
    ),
  };
}

/** Read the policy `get_rule` view. Returns null when no rule exists. */
export async function getSmartAccountPolicyRule(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  policy: string,
): Promise<SmartAccountRule | null> {
  assertTestnet(networkPassphrase);
  const contract = contractAddress(policy, "policy").toString();
  const raw = await simulateView<RawRule | null>(
    server,
    networkPassphrase,
    source,
    contract,
    "get_rule",
  );
  if (raw === null || raw === undefined) return null;
  const amountIn = BigInt(raw.amount_in);
  const remainingIn = BigInt(raw.remaining_in);
  if (amountIn <= 0n || remainingIn < 0n) {
    throw new Error("invalid smart-account policy rule amount");
  }
  return {
    tokenIn: String(raw.token_in),
    tokenOut: String(raw.token_out),
    amountIn,
    remainingIn,
    intervalSecs: decodePolicyNumber(
      raw.interval_secs,
      "interval_secs",
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    nextRunAt: decodePolicyNumber(
      raw.next_run_at,
      "next_run_at",
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    expiresAt: decodePolicyNumber(
      raw.expires_at,
      "expires_at",
      0,
      Number.MAX_SAFE_INTEGER,
    ),
    maxSlippageBps: decodePolicyNumber(
      raw.max_slippage_bps,
      "max_slippage_bps",
      0,
      MAX_SLIPPAGE_BPS,
    ),
    keeperFeeTo: String(raw.keeper_fee_to),
    status: decodeRuleStatus(raw.status),
  };
}

/** Read the policy `get_pending_fee` view. Returns null when no fee is unclaimed. */
export async function getSmartAccountPendingFee(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  policy: string,
): Promise<SmartAccountPendingFee | null> {
  assertTestnet(networkPassphrase);
  const contract = contractAddress(policy, "policy").toString();
  const raw = await simulateView<RawPendingFee | null>(
    server,
    networkPassphrase,
    source,
    contract,
    "get_pending_fee",
  );
  if (raw === null || raw === undefined) return null;
  const maxAmount = BigInt(raw.max_amount);
  if (maxAmount <= 0n) {
    throw new Error("invalid smart-account pending fee amount");
  }
  return {
    token: String(raw.token),
    recipient: String(raw.recipient),
    maxAmount,
  };
}

/** Read the policy `is_paused` view. Testnet-only, read-only simulation. */
export async function isSmartAccountPolicyPaused(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  policy: string,
): Promise<boolean> {
  assertTestnet(networkPassphrase);
  const contract = contractAddress(policy, "policy").toString();
  const raw = await simulateView<unknown>(
    server,
    networkPassphrase,
    source,
    contract,
    "is_paused",
  );
  if (typeof raw !== "boolean") {
    throw new Error("smart-account policy is_paused view returned a non-boolean value");
  }
  return raw;
}
