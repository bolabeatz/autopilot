export type OrderKind = "dca" | "trigger";
export type TriggerDir = "above" | "below";
export type OrderStatus = "active" | "cancelled" | "completed";

export interface Deployment {
  network: "testnet";
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  factory: string;
  router: string;
  /** Price oracle contract pinned by the factory (the Autopilot Oracle aggregator). */
  oracle: string;
  /** Feeds the oracle aggregator reads: Reflector primary, Chainlink fallback. */
  oracleSources?: {
    primary: string;
    fallback: string;
    fallbackDataId: string;
  };
  oracleDeployTx?: string;
  xlm: string;
  quoteAsset: {
    code: string;
    issuer: string;
    sac: string;
  };
  demoPool: string;
  seed: {
    xlm: string;
    quote: string;
    price: string;
  };
  deployedAtLedger: number;
  notes: string;
}

export interface VaultConfig {
  owner: string;
  xlm: string;
  quoteAsset: string;
  router: string;
  oracle: string;
  maxSlippageBps: number;
  maxOracleAgeSecs: number;
  /** Keeper bounty share of the swap output, in bps (25 = 0.25%). */
  keeperFeeBps: number;
  paused: boolean;
}

export interface Order {
  id: bigint;
  kind: OrderKind;
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  remainingIn: bigint;
  intervalSecs: number;
  nextRunAt: number;
  triggerPrice: bigint;
  triggerDir: TriggerDir;
  expiresAt: number;
  maxSlippageBps: number;
  status: OrderStatus;
  createdAt: number;
}

export interface OraclePrice {
  /** Price in quote units per 1 XLM, 7 decimals. */
  price7: bigint;
  /** Oracle publish time, unix seconds. */
  updatedAt: number;
  /** Raw price from the feed. */
  rawPrice: bigint;
  /** Feed decimals. */
  decimals: number;
}

export interface AquariusQuote {
  success: boolean;
  /** Base64 XDR of the swap chain. */
  swapChainXdr: string | null;
  /** Expected output before fee, raw units. */
  amount: bigint;
  /** Worst-case output after fee, raw units. Use this as the quote output. */
  amountWithFee: bigint;
  pools: string[];
  tokensAddresses: string[];
}

export interface SubmitResult {
  hash: string;
  status: "SUCCESS" | "FAILED" | "PENDING";
  error?: string;
}

export interface DecodedEvent {
  /** Contract event name, e.g. "order_executed". */
  name: string;
  /** Topic values after the event name (for example the order id). */
  topics: unknown[];
  /** Data fields by name. */
  data: Record<string, unknown>;
  txHash: string;
  ledger: number;
  /** Ledger close time (ISO 8601), when the RPC supplies it. */
  ledgerClosedAt?: string;
  contractId?: string;
}
