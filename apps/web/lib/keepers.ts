import { rpc, scValToNative } from "@stellar/stellar-sdk";
import {
  decodeEvent,
  factoryNextSalt,
  factoryVaultId,
  type DecodedEvent,
  type Deployment,
} from "@autopilot/sdk";
import { getChain, getDeployment } from "./server";

/**
 * Public testnet accounts from docs/evidence.md. No secrets.
 * Both non-host keys are project-run testnet keys, not outside keeper operators.
 */
export const KNOWN_KEEPERS: Record<string, { label: string; kind: "host" | "project" | "other" }> = {
  GAEHJTD72ELYGBK4UWPZPGWZYBSKFURCEKGBU32G2QWDSVYYYDNCS4FW: {
    label: "Project Railway keeper",
    kind: "host",
  },
  GCXM2DAD32ONLW7OQAFHCB4MIAD6T4IMQKLEZXQT3KZQOMUULNKUNL6B: {
    label: "Project testnet key 2",
    kind: "project",
  },
  GB23QFKBSYW5XVL7O74V4IMHLCNEFF5BUJMZGXU7SSXZMQ73TX5OM3SZ: {
    label: "Project testnet key 3",
    kind: "project",
  },
};

export function keeperLabel(address: string | null): string {
  if (!address) return "Unknown signer";
  return KNOWN_KEEPERS[address]?.label ?? "Testnet account";
}

export function keeperKind(address: string | null): "host" | "project" | "other" {
  if (!address) return "other";
  return KNOWN_KEEPERS[address]?.kind ?? "other";
}

export interface KeeperFill {
  txHash: string;
  ledger: number;
  at: number;
  vault: string;
  orderId: bigint;
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  amountOut: bigint;
  fee: bigint;
  keeper: string | null;
  networkFee: string | null;
}

export interface KeeperStats {
  address: string | null;
  label: string;
  kind: "host" | "project" | "other";
  fills: number;
  feesXlm: bigint;
  feesUsdc: bigint;
  networkXlm: bigint;
}

export interface KeeperDashboard {
  fills: KeeperFill[];
  keepers: KeeperStats[];
  totalFills: number;
  totalFeesXlm: bigint;
  totalFeesUsdc: bigint;
  projectFills: number;
  projectKeys: number;
  vaultCount: number;
  windowStartLedger: number;
  latestLedger: number;
  scannedAt: number;
}

function big(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  return 0n;
}

/**
 * Pure: one decoded vault event becomes a fill row when it is an `order_executed`
 * event. The fee and amounts come from the on-chain event, not from the cache store.
 */
export function fillFromEvent(event: DecodedEvent, vaultId: string): KeeperFill | null {
  if (event.name !== "order_executed" || !event.txHash) return null;
  const orderId = big(event.topics[0]);
  if (orderId <= 0n) return null;
  const parsed = event.ledgerClosedAt ? Date.parse(event.ledgerClosedAt) : Number.NaN;
  return {
    txHash: event.txHash,
    ledger: event.ledger,
    at: Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0,
    vault: vaultId,
    orderId,
    tokenIn: String(event.data.token_in ?? ""),
    tokenOut: String(event.data.token_out ?? ""),
    amountIn: big(event.data.amount_in),
    amountOut: big(event.data.amount_out),
    fee: big(event.data.fee),
    keeper: null,
    networkFee: null,
  };
}

/**
 * Pure: group fills by transaction source (the keeper signer) and sum the keeper
 * fees by token. Network fees are paid in XLM by the signer and are not income.
 */
export function summarizeKeepers(
  fills: KeeperFill[],
  deployment: Pick<Deployment, "xlm" | "quoteAsset">,
): { keepers: KeeperStats[]; totalFills: number; totalFeesXlm: bigint; totalFeesUsdc: bigint; projectFills: number; projectKeys: number } {
  const byKeeper = new Map<string, KeeperStats>();
  for (const fill of fills) {
    const key = fill.keeper ?? "none";
    let row = byKeeper.get(key);
    if (!row) {
      row = {
        address: fill.keeper,
        label: keeperLabel(fill.keeper),
        kind: keeperKind(fill.keeper),
        fills: 0,
        feesXlm: 0n,
        feesUsdc: 0n,
        networkXlm: 0n,
      };
      byKeeper.set(key, row);
    }
    row.fills += 1;
    if (fill.tokenOut === deployment.xlm) row.feesXlm += fill.fee;
    if (fill.tokenOut === deployment.quoteAsset.sac) row.feesUsdc += fill.fee;
    if (fill.networkFee && /^\d+$/.test(fill.networkFee)) row.networkXlm += BigInt(fill.networkFee);
  }
  const keepers = [...byKeeper.values()].sort((a, b) => {
    if (a.kind !== b.kind) {
      if (a.kind === "project") return -1;
      if (b.kind === "project") return 1;
      if (a.kind === "host") return -1;
      if (b.kind === "host") return 1;
    }
    return b.fills - a.fills;
  });
  let totalFeesXlm = 0n;
  let totalFeesUsdc = 0n;
  let projectFills = 0;
  let projectKeys = 0;
  for (const row of keepers) {
    totalFeesXlm += row.feesXlm;
    totalFeesUsdc += row.feesUsdc;
    if (row.kind === "project") {
      projectFills += row.fills;
      projectKeys += 1;
    }
  }
  return { keepers, totalFills: fills.length, totalFeesXlm, totalFeesUsdc, projectFills, projectKeys };
}

async function fetchHorizonMeta(
  horizonUrl: string,
  txHash: string,
): Promise<{ sourceAccount: string; feeCharged: string; createdAt: string } | null> {
  try {
    const res = await fetch(`${horizonUrl.replace(/\/+$/, "")}/transactions/${txHash}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      source_account?: unknown;
      fee_charged?: unknown;
      created_at?: unknown;
    };
    if (typeof body.source_account !== "string") return null;
    return {
      sourceAccount: body.source_account,
      feeCharged: typeof body.fee_charged === "string" ? body.fee_charged : "0",
      createdAt: typeof body.created_at === "string" ? body.created_at : "",
    };
  } catch {
    return null;
  }
}

const CACHE_MS = 60_000;
const cache = globalThis as unknown as {
  __autopilotKeepers?: { at: number; deploymentKey: string; data: KeeperDashboard };
};
if (!cache.__autopilotKeepers) cache.__autopilotKeepers = undefined;

/**
 * Read `order_executed` events from every vault made by the factory, then ask
 * Horizon for the transaction source (keeper signer) and network fee. Results
 * are cached in memory for 60 s so a public page load does not scan every time.
 */
export async function loadKeeperDashboard(): Promise<KeeperDashboard> {
  const deployment = getDeployment();
  const key = `${deployment.rpcUrl}|${deployment.factory}|${deployment.deployedAtLedger}`;
  const cached = cache.__autopilotKeepers;
  if (cached && cached.deploymentKey === key && Date.now() - cached.at < CACHE_MS) {
    return cached.data;
  }

  const chain = getChain(deployment);
  const server = chain.server;
  const source = chain.keeper.publicKey();
  const nextSalt = Math.min(100, await factoryNextSalt(server, chain.networkPassphrase, source, deployment.factory));
  const vaultIds = Array.from({ length: nextSalt }, (_, i) =>
    factoryVaultId(deployment.factory, i, chain.networkPassphrase),
  );
  const latestLedger = (await server.getLatestLedger()).sequence;
  const windowStartLedger = Math.max(deployment.deployedAtLedger, latestLedger - 119_000);

  const byTx = new Map<string, KeeperFill>();
  for (let groupStart = 0; groupStart < vaultIds.length; groupStart += 5) {
    const group = vaultIds.slice(groupStart, groupStart + 5);
    const filters = [{ type: "contract" as const, contractIds: group }];
    for (let start = windowStartLedger; start <= latestLedger; start += 10_000) {
      const end = Math.min(latestLedger, start + 9_999);
      let cursor: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const res: rpc.Api.GetEventsResponse = cursor
          ? await server.getEvents({ cursor, filters, limit: 100 })
          : await server.getEvents({ startLedger: start, endLedger: end, filters, limit: 100 });
        for (const raw of res.events) {
          const decoded = decodeEvent(raw);
          const contractId = String(raw.contractId ?? "");
          const fill = fillFromEvent(decoded, contractId);
          if (fill) byTx.set(`${fill.txHash}:${fill.orderId}`, fill);
        }
        if (res.events.length < 100) break;
        const last = res.events[res.events.length - 1] as unknown as {
          ledger?: number;
          pagingToken?: string;
        };
        const lastLedger = last?.ledger ?? end;
        cursor = last?.pagingToken;
        if (!cursor || lastLedger >= end) break;
      }
    }
  }

  const fills = [...byTx.values()];
  // Look up the signer and network fee for each fill. Keep the fan-out bounded.
  let index = 0;
  async function worker(): Promise<void> {
    while (index < fills.length) {
      const fill = fills[index];
      index += 1;
      const meta = await fetchHorizonMeta(deployment.horizonUrl, fill.txHash);
      if (!meta) continue;
      fill.keeper = meta.sourceAccount;
      fill.networkFee = meta.feeCharged;
      if (meta.createdAt) {
        const parsed = Date.parse(meta.createdAt);
        if (Number.isFinite(parsed)) fill.at = Math.floor(parsed / 1000);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, fills.length) }, () => worker()));
  fills.sort((a, b) => b.ledger - a.ledger || Number(b.orderId - a.orderId));

  const summary = summarizeKeepers(fills, deployment);
  const data: KeeperDashboard = {
    fills,
    keepers: summary.keepers,
    totalFills: summary.totalFills,
    totalFeesXlm: summary.totalFeesXlm,
    totalFeesUsdc: summary.totalFeesUsdc,
    projectFills: summary.projectFills,
    projectKeys: summary.projectKeys,
    vaultCount: vaultIds.length,
    windowStartLedger,
    latestLedger,
    scannedAt: Math.floor(Date.now() / 1000),
  };
  cache.__autopilotKeepers = { at: Date.now(), deploymentKey: key, data };
  return data;
}

/** Exported for tests that decode raw RPC events. */
export function decodeRawEvent(raw: rpc.Api.EventResponse): DecodedEvent {
  return decodeEvent(raw);
}

/** Exported for tests that decode ScVal values. */
export function nativeValue(event: rpc.Api.EventResponse): unknown {
  return scValToNative(event.value);
}
