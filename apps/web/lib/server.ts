import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import {
  DEFAULT_AQUARIUS_API_URL,
  loadDeployment,
  TESTNET_PASSPHRASE,
  type Deployment,
} from "@autopilot/sdk";
import { openDb, type Db } from "@autopilot/keeper/db";
import type { ChainCtx } from "@autopilot/keeper/chain";

export const repoRoot = resolve(process.cwd(), "../..");
loadDotenv({ path: resolve(repoRoot, ".env") });

export function dataDir(): string {
  const dir = process.env.DATA_DIR ?? "./data";
  return resolve(repoRoot, dir);
}

export function nowSecs(): number {
  return Math.floor(Date.now() / 1000);
}

export function getDeployment(): Deployment {
  return loadDeployment(resolve(repoRoot, "deployments/testnet.json"));
}

export function aquariusUrl(): string {
  return process.env.AQUARIUS_API_URL ?? DEFAULT_AQUARIUS_API_URL;
}

export function demoMaxOrderXlm(): number {
  const parsed = Number(process.env.DEMO_MAX_ORDER_XLM ?? "20");
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 20;
}

export function keeperSecret(): string | null {
  const value = process.env.KEEPER_SECRET;
  return value && /^S[A-Z2-7]{55}$/.test(value) ? value : null;
}

export function adminSecret(): string | null {
  const value = process.env.ADMIN_SECRET;
  return value && /^S[A-Z2-7]{55}$/.test(value) ? value : null;
}

interface Cache {
  db?: Db;
  server?: { url: string; server: rpc.Server };
}

const cache = globalThis as unknown as { __autopilotWeb?: Cache };
if (!cache.__autopilotWeb) cache.__autopilotWeb = {};

export function getServer(deployment: Deployment): rpc.Server {
  const store = cache.__autopilotWeb!;
  if (!store.server || store.server.url !== deployment.rpcUrl) {
    store.server = { url: deployment.rpcUrl, server: new rpc.Server(deployment.rpcUrl) };
  }
  return store.server.server;
}

export function getDb(): Db {
  const store = cache.__autopilotWeb!;
  if (!store.db) {
    store.db = openDb(dataDir());
  }
  return store.db;
}

/**
 * A funded account is needed only to simulate read-only calls.
 * Use the keeper when its key is set; otherwise the TUSDC issuer account (always funded on testnet).
 */
export function readSource(deployment: Deployment): string {
  const secret = keeperSecret();
  if (secret) return Keypair.fromSecret(secret).publicKey();
  return deployment.quoteAsset.issuer;
}

/** Chain context for reads and for the demo keeper tick. Signing only works with a real KEEPER_SECRET. */
export function getChain(deployment: Deployment): ChainCtx {
  const secret = keeperSecret();
  const keeper = secret
    ? Keypair.fromSecret(secret)
    : Keypair.fromPublicKey(deployment.quoteAsset.issuer);
  return {
    server: getServer(deployment),
    networkPassphrase: TESTNET_PASSPHRASE,
    keeper,
    rpcUrl: deployment.rpcUrl,
    aquariusUrl: aquariusUrl(),
  };
}

/**
 * Demo-only guard for routes that spend testnet funds or run the keeper:
 * allow localhost, or any host that sends the matching `x-demo-tick-token` header.
 */
export function isDemoRequest(req: Request): boolean {
  const host = (req.headers.get("host") ?? "").toLowerCase();
  if (host.startsWith("localhost") || host.startsWith("127.0.0.1") || host.startsWith("[::1]")) {
    return true;
  }
  const token = process.env.DEMO_TICK_TOKEN;
  const given = req.headers.get("x-demo-tick-token");
  return Boolean(token && given && token === given);
}

export function errorMessage(err: unknown, max = 200): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, max);
}
