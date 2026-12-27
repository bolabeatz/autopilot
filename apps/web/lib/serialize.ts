import type { Order, OrderKind, OrderStatus, TriggerDir } from "@autopilot/sdk";
import type { AttemptRow } from "@autopilot/keeper/db";

export interface OrderJson {
  id: string;
  kind: OrderKind;
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  remainingIn: string;
  intervalSecs: number;
  nextRunAt: number;
  triggerPrice: string;
  triggerDir: TriggerDir;
  expiresAt: number;
  maxSlippageBps: number;
  status: OrderStatus;
  createdAt: number;
}

export interface AttemptJson {
  onchainId: string;
  at: number;
  result: string;
  reason: string | null;
  txHash: string | null;
  amountIn: string | null;
  amountOut: string | null;
  minOut: string | null;
  oraclePrice: string | null;
}

export interface ConfigJson {
  owner: string;
  xlm: string;
  quoteAsset: string;
  router: string;
  oracle: string;
  maxSlippageBps: number;
  maxOracleAgeSecs: number;
  keeperFeeBps: number;
  paused: boolean;
}

export interface StateResponse {
  vault: string | null;
  owner: string | null;
  config: ConfigJson | null;
  balances: { xlm: string; quote: string };
  orders: OrderJson[];
  attempts: AttemptJson[];
  syncedAt: number | null;
}

export function serializeOrder(order: Order): OrderJson {
  return {
    id: order.id.toString(),
    kind: order.kind,
    tokenIn: order.tokenIn,
    tokenOut: order.tokenOut,
    amountIn: order.amountIn.toString(),
    remainingIn: order.remainingIn.toString(),
    intervalSecs: order.intervalSecs,
    nextRunAt: order.nextRunAt,
    triggerPrice: order.triggerPrice.toString(),
    triggerDir: order.triggerDir,
    expiresAt: order.expiresAt,
    maxSlippageBps: order.maxSlippageBps,
    status: order.status,
    createdAt: order.createdAt,
  };
}

export function serializeAttempt(row: AttemptRow): AttemptJson {
  return {
    onchainId: String(row.onchain_id),
    at: row.at,
    result: row.result,
    reason: row.reason,
    txHash: row.tx_hash,
    amountIn: row.amount_in,
    amountOut: row.amount_out,
    minOut: row.min_out,
    oraclePrice: row.oracle_price,
  };
}

export function emptyState(): StateResponse {
  return {
    vault: null,
    owner: null,
    config: null,
    balances: { xlm: "0", quote: "0" },
    orders: [],
    attempts: [],
    syncedAt: null,
  };
}
