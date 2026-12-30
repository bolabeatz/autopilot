import {
  Address,
  BASE_FEE,
  Contract,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  rpc,
} from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "./addresses.js";
import type { Order, OrderKind, OrderStatus, SubmitResult, TriggerDir, VaultConfig } from "./types.js";

const addr = (value: string): xdr.ScVal => Address.fromString(value).toScVal();
const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: "i128" });
const u64 = (value: number | bigint): xdr.ScVal => nativeToScVal(BigInt(value), { type: "u64" });
const u32 = (value: number): xdr.ScVal => nativeToScVal(value, { type: "u32" });
const bool = (value: boolean): xdr.ScVal => nativeToScVal(value, { type: "bool" });
const bytes = (base64: string): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(base64, "base64"));
// Contract enums use explicit discriminants, so Soroban encodes them as u32:
// TriggerDir::Above = 0, TriggerDir::Below = 1.
const directionArg = (dir: TriggerDir): xdr.ScVal => xdr.ScVal.scvU32(dir === "above" ? 0 : 1);

/** Build a transaction that calls `method` on `contractId` and prepare it with simulation. */
export async function buildInvoke(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<Transaction> {
  const account = await server.getAccount(source);
  // 180 s gives a user time to read and approve the transaction in a wallet popup.
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(180)
    .build();
  const prepared = await server.prepareTransaction(tx);
  if (!(prepared instanceof Transaction)) {
    throw new Error("unexpected fee-bump transaction from prepareTransaction");
  }
  return prepared;
}

/** Simulate a read-only contract call and return the decoded result. */
export async function simulateView<T = unknown>(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<T> {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`simulation failed: ${sim.error}`);
  }
  const retval = sim.result?.retval;
  if (!retval) {
    throw new Error("simulation returned no value");
  }
  return scValToNative(retval) as T;
}

// Vault error enum discriminants from contracts/vault/src/errors.rs.
const VAULT_ERROR_NAMES: Record<number, string> = {
  1: "NotOwner",
  2: "Paused",
  3: "OrderNotFound",
  4: "OrderNotActive",
  5: "NotDue",
  6: "Expired",
  7: "TriggerNotMet",
  8: "StaleOracle",
  9: "SlippageTooHigh",
  10: "InvalidAmount",
  11: "InvalidInterval",
  12: "UnsupportedAsset",
  13: "InsufficientBalance",
  14: "RouterResultBelowMin",
  15: "MathOverflow",
  16: "InvalidSlippage",
  17: "OrderExhausted",
  18: "InvalidSwapChain",
  19: "Reentrancy",
  20: "InvalidKeeperFee",
};

export function vaultErrorName(code: number): string | null {
  return VAULT_ERROR_NAMES[code] ?? null;
}

export interface ContractErrorInfo {
  code: number;
  name: string | null;
  message: string;
}

function readProp(obj: any, key: string): any {
  if (obj === null || obj === undefined) return undefined;
  const value = obj[key];
  return typeof value === "function" ? value.call(obj) : value;
}

function decodeScVal(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return scValToNative(xdr.ScVal.fromXDR(value, "base64"));
    } catch {
      return undefined;
    }
  }
  try {
    return scValToNative(value as xdr.ScVal);
  } catch {
    return undefined;
  }
}

/** Read the native topic values of one diagnostic event (raw base64 or decoded XDR). */
function diagnosticTopics(raw: unknown): unknown[] | null {
  let ev: any = raw;
  if (typeof raw === "string") {
    try {
      ev = xdr.DiagnosticEvent.fromXDR(raw, "base64");
    } catch {
      return null;
    }
  }
  try {
    const contractEvent = readProp(ev, "event") ?? ev;
    const body = readProp(contractEvent, "body");
    const v0 = readProp(body, "v0") ?? body;
    const topics = readProp(v0, "topics");
    if (!Array.isArray(topics)) return null;
    return topics.map(decodeScVal);
  } catch {
    return null;
  }
}

/** Find the first contract error in Soroban diagnostic events. */
export function contractErrorFromDiagnostics(diagnostics: unknown): ContractErrorInfo | null {
  if (!Array.isArray(diagnostics)) return null;
  for (const raw of diagnostics) {
    const topics = diagnosticTopics(raw);
    if (!topics || topics.length === 0) continue;
    const name = topics[0];
    if (name !== "error" && name !== "host_fn_failed") continue;
    const detail = topics[1];
    if (!detail || typeof detail !== "object") continue;
    const record = detail as Record<string, unknown>;
    const kind = typeof record.type === "string" ? record.type.toLowerCase() : "";
    if (kind !== "contract") continue;
    const code = Number(record.code);
    if (!Number.isFinite(code)) continue;
    const errorName = vaultErrorName(code);
    return {
      code,
      name: errorName,
      message: errorName
        ? `contract error ${errorName} (vault error ${code})`
        : `contract error code ${code}`,
    };
  }
  return null;
}

function resultSummary(resultXdr: unknown): string | null {
  if (!resultXdr) return null;
  let result: any = resultXdr;
  if (typeof resultXdr === "string") {
    try {
      result = xdr.TransactionResult.fromXDR(resultXdr, "base64");
    } catch {
      return "transaction failed (unreadable result XDR)";
    }
  }
  try {
    const outer = readProp(result, "result");
    const outerType = outer?.type ?? readProp(readProp(outer, "switch"), "name");
    const opResults = readProp(outer, "results");
    const firstOp = Array.isArray(opResults) ? opResults[0] : null;
    const opTr = readProp(firstOp, "tr");
    const invoke = readProp(opTr, "invokeHostFunctionResult");
    const invokeType = invoke?.type ?? readProp(readProp(invoke, "switch"), "name");
    if (typeof invokeType === "string" && /trapped/i.test(invokeType)) {
      return "host function trapped (no contract error code in diagnostics)";
    }
    if (typeof outerType === "string") {
      return `transaction failed (${outerType}${typeof invokeType === "string" ? ` / ${invokeType}` : ""})`;
    }
    return "transaction failed";
  } catch {
    return "transaction failed";
  }
}

/**
 * Human-readable reason for a failed transaction: the contract error name from
 * Soroban diagnostics when one exists, else the result type (never just a
 * generic "transaction failed" when more detail is available).
 */
export function describeFailure(resultXdr?: unknown, diagnosticEventsXdr?: unknown): string {
  const contractError = contractErrorFromDiagnostics(diagnosticEventsXdr);
  if (contractError) return contractError.message;
  return resultSummary(resultXdr) ?? "transaction failed";
}

/** Sign a prepared transaction with a secret key and submit it. Signing is only here in the caller path. */
export async function submitSigned(server: rpc.Server, signed: Transaction): Promise<SubmitResult> {
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") {
    const reason = describeFailure(
      (sent as unknown as { errorResult?: unknown }).errorResult,
      (sent as unknown as { diagnosticEventsXdr?: unknown }).diagnosticEventsXdr,
    );
    const err = sent.errorResult && reason === "transaction failed" ? String(sent.errorResult) : reason;
    return { hash: sent.hash, status: "FAILED", error: err };
  }
  try {
    const final = await server.pollTransaction(sent.hash, { attempts: 20 });
    if (final.status === "SUCCESS") {
      return { hash: sent.hash, status: "SUCCESS" };
    }
    if (final.status === "FAILED") {
      let full: unknown = final;
      const detail = final as unknown as { resultXdr?: unknown; diagnosticEventsXdr?: unknown };
      if (!detail.resultXdr && !detail.diagnosticEventsXdr) {
        try {
          full = await server.getTransaction(sent.hash);
        } catch {
          // Keep the poll result if the follow-up read fails.
        }
      }
      const fullDetail = full as { resultXdr?: unknown; diagnosticEventsXdr?: unknown };
      return {
        hash: sent.hash,
        status: "FAILED",
        error: describeFailure(fullDetail.resultXdr, fullDetail.diagnosticEventsXdr),
      };
    }
    return { hash: sent.hash, status: "PENDING" };
  } catch {
    return { hash: sent.hash, status: "PENDING" };
  }
}

// ---------------------------------------------------------------------------
// Transaction builders (one function per contract call)
// ---------------------------------------------------------------------------

export async function createVault(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  factory: string,
  owner: string,
  params: {
    maxSlippageBps: number;
    maxOracleAgeSecs: number;
  },
): Promise<Transaction> {
  // The factory pins the quote asset, router and oracle; the caller only picks
  // the owner, slippage cap and oracle age limit.
  return buildInvoke(server, networkPassphrase, source, factory, "create_vault", [
    addr(owner),
    u32(params.maxSlippageBps),
    u64(params.maxOracleAgeSecs),
  ]);
}

export async function deposit(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  asset: string,
  amount: bigint,
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "deposit", [addr(asset), i128(amount)]);
}

export async function withdraw(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  asset: string,
  amount: bigint,
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "withdraw", [addr(asset), i128(amount)]);
}

export async function createDca(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  params: {
    tokenIn: string;
    tokenOut: string;
    amountPerRun: bigint;
    totalBudget: bigint;
    intervalSecs: number;
    maxSlippageBps: number;
  },
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "create_dca", [
    addr(params.tokenIn),
    addr(params.tokenOut),
    i128(params.amountPerRun),
    i128(params.totalBudget),
    u64(params.intervalSecs),
    u32(params.maxSlippageBps),
  ]);
}

export async function createTrigger(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  params: {
    tokenIn: string;
    tokenOut: string;
    amountIn: bigint;
    triggerPrice: bigint;
    direction: TriggerDir;
    expiresAt: number;
    maxSlippageBps: number;
  },
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "create_trigger", [
    addr(params.tokenIn),
    addr(params.tokenOut),
    i128(params.amountIn),
    i128(params.triggerPrice),
    directionArg(params.direction),
    u64(params.expiresAt),
    u32(params.maxSlippageBps),
  ]);
}

export async function cancelOrder(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  orderId: bigint,
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "cancel_order", [u64(orderId)]);
}

export async function setPaused(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  paused: boolean,
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "set_paused", [bool(paused)]);
}

export async function setMaxSlippage(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  bps: number,
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "set_max_slippage", [u32(bps)]);
}

export async function executeOrder(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  feeTo: string,
  orderId: bigint,
  minOut: bigint,
  swapChainXdrBase64: string,
): Promise<Transaction> {
  return buildInvoke(server, networkPassphrase, source, vault, "execute", [
    addr(feeTo),
    u64(orderId),
    i128(minOut),
    bytes(swapChainXdrBase64),
  ]);
}

// ---------------------------------------------------------------------------
// Views and decoding
// ---------------------------------------------------------------------------

interface RawOrder {
  id: bigint | number | string;
  kind: string | number;
  token_in: string;
  token_out: string;
  amount_in: bigint | number | string;
  remaining_in: bigint | number | string;
  interval_secs: bigint | number | string;
  next_run_at: bigint | number | string;
  trigger_price: bigint | number | string;
  trigger_dir: string | number;
  expires_at: bigint | number | string;
  max_slippage_bps: number;
  status: string | number;
  created_at: bigint | number | string;
}

function decodeKind(value: string | number): OrderKind {
  if (typeof value === "number") return value === 0 ? "dca" : "trigger";
  return value.toLowerCase() as OrderKind;
}

function decodeDir(value: string | number): TriggerDir {
  if (typeof value === "number") return value === 0 ? "above" : "below";
  return value.toLowerCase() as TriggerDir;
}

function decodeStatus(value: string | number): OrderStatus {
  if (typeof value === "number") {
    return value === 0 ? "active" : value === 1 ? "cancelled" : "completed";
  }
  return value.toLowerCase() as OrderStatus;
}

export function decodeOrder(raw: RawOrder): Order {
  return {
    id: BigInt(raw.id),
    kind: decodeKind(raw.kind),
    tokenIn: String(raw.token_in),
    tokenOut: String(raw.token_out),
    amountIn: BigInt(raw.amount_in),
    remainingIn: BigInt(raw.remaining_in),
    intervalSecs: Number(raw.interval_secs),
    nextRunAt: Number(raw.next_run_at),
    triggerPrice: BigInt(raw.trigger_price),
    triggerDir: decodeDir(raw.trigger_dir),
    expiresAt: Number(raw.expires_at),
    maxSlippageBps: Number(raw.max_slippage_bps),
    status: decodeStatus(raw.status),
    createdAt: Number(raw.created_at),
  };
}

interface RawConfig {
  owner: string;
  xlm: string;
  quote_asset: string;
  router: string;
  oracle: string;
  max_slippage_bps: number | string;
  max_oracle_age_secs: number | string;
  keeper_fee_bps: number | string;
  paused: boolean;
}

export function decodeConfig(raw: RawConfig): VaultConfig {
  return {
    owner: String(raw.owner),
    xlm: String(raw.xlm),
    quoteAsset: String(raw.quote_asset),
    router: String(raw.router),
    oracle: String(raw.oracle),
    maxSlippageBps: Number(raw.max_slippage_bps),
    maxOracleAgeSecs: Number(raw.max_oracle_age_secs),
    keeperFeeBps: Number(raw.keeper_fee_bps ?? 0),
    paused: Boolean(raw.paused),
  };
}

export async function getConfig(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
): Promise<VaultConfig> {
  const raw = await simulateView<RawConfig>(server, networkPassphrase, source, vault, "get_config");
  return decodeConfig(raw);
}

export async function getOrder(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
  orderId: bigint,
): Promise<Order> {
  const raw = await simulateView<RawOrder>(
    server,
    networkPassphrase,
    source,
    vault,
    "get_order",
    [u64(orderId)],
  );
  return decodeOrder(raw);
}

export async function listOrders(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
): Promise<Order[]> {
  const raw = await simulateView<RawOrder[]>(server, networkPassphrase, source, vault, "list_orders");
  return raw.map(decodeOrder);
}

/** Salt the factory will use for its next vault. Every salt below it is a deployed vault. */
export async function factoryNextSalt(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  factory: string,
): Promise<number> {
  const raw = await simulateView<bigint | number | string>(
    server,
    networkPassphrase,
    source,
    factory,
    "next_salt",
  );
  return Number(raw);
}

export async function nextOrderId(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  vault: string,
): Promise<bigint> {
  const raw = await simulateView<bigint | number | string>(
    server,
    networkPassphrase,
    source,
    vault,
    "next_order_id",
  );
  return BigInt(raw);
}

export async function tokenBalance(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  token: string,
  holder: string,
): Promise<bigint> {
  const raw = await simulateView<bigint | number | string>(
    server,
    networkPassphrase,
    source,
    token,
    "balance",
    [addr(holder)],
  );
  return BigInt(raw);
}

export function defaultNetworkPassphrase(): string {
  return TESTNET_PASSPHRASE;
}
