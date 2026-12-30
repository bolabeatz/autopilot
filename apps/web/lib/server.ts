import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { config as loadDotenv } from "dotenv";
import { resolve } from "node:path";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import {
  DEFAULT_AQUARIUS_API_URL,
  loadDeployment,
  TESTNET_PASSPHRASE,
  type Deployment,
} from "@autopilot/sdk";
import { openStore, type Store } from "@autopilot/keeper/db";
import type { ChainCtx } from "@autopilot/keeper/chain";

/**
 * Local `next start` runs from apps/web, two levels below the repo root.
 * A bundled serverless function runs from the bundle root, where the traced
 * deployments/testnet.json sits next to the bundle. Pick the first location
 * that holds the file; if none does, keep the local path so the read fails.
 */
function findRepoRoot(): string {
  const cwd = process.cwd();
  const local = resolve(cwd, "../..");
  for (const dir of [local, cwd]) {
    if (existsSync(resolve(dir, "deployments/testnet.json"))) return dir;
  }
  return local;
}

export const repoRoot = findRepoRoot();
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
  const parsed = Number(process.env.DEMO_MAX_ORDER_XLM ?? "1000");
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

/** Testnet sponsor that pays the outer fee of a fee-bump transaction. */
export function deploySecret(): string | null {
  const value = process.env.DEPLOY_SECRET;
  return value && /^S[A-Z2-7]{55}$/.test(value) ? value : null;
}

interface Cache {
  db?: Promise<Store>;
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

/** Shared Postgres when DATABASE_URL is set, else local SQLite. Throws when a set DATABASE_URL is down. */
export async function getDb(): Promise<Store> {
  const store = cache.__autopilotWeb!;
  if (!store.db) {
    const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;
    const opening = openStore({ dataDir: dataDir(), databaseUrl });
    store.db = opening;
    opening.catch(() => {
      if (store.db === opening) store.db = undefined;
    });
  }
  return store.db;
}

/**
 * A funded account is needed only to simulate read-only calls.
 * Use the keeper when its key is set; otherwise the quote asset issuer account (always funded on testnet).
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
 * Demo-only endpoints (`/api/demo-token`, `/api/faucet`, `/api/keeper/tick`) run in the local demo.
 * They fail closed on a public host unless `DEMO_ENDPOINTS=1` is set on purpose: Vercel sets
 * `VERCEL=1`; Netlify sets `NETLIFY=true` during build and `SITE_ID` at runtime.
 * `DEMO_ENDPOINTS=0` turns them off anywhere; unset means on locally (including `netlify dev`)
 * and off on a hosted builder.
 */
export function demoEndpointsEnabled(): boolean {
  const flag = process.env.DEMO_ENDPOINTS;
  if (flag === "0") return false;
  if (flag === "1") return true;
  if (process.env.NETLIFY_DEV === "true") return true;
  return process.env.VERCEL !== "1" && process.env.NETLIFY !== "true" && !process.env.SITE_ID;
}

/** Demo token for the local faucet and keeper routes. `npm run demo` generates it into `.env`. */
export function demoToken(): string | null {
  const value = process.env.DEMO_TICK_TOKEN;
  return value && value.length >= 24 ? value : null;
}

/**
 * Demo-only guard for routes that spend testnet funds or run the keeper.
 * Requires `x-demo-tick-token` to match DEMO_TICK_TOKEN and fails closed when the
 * token is not set. The Host header is never trusted. A browser call with a
 * different Origin is rejected (cross-site request).
 */
export function isDemoRequest(req: Request): boolean {
  const token = demoToken();
  if (!token) return false;
  const given = req.headers.get("x-demo-tick-token");
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== (req.headers.get("host") ?? "").toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Shared secret for the public host's background keeper (the Netlify scheduled function).
 * The scheduled function sends it as `x-keeper-tick-token` to `/api/keeper/tick`.
 */
export function keeperTickToken(): string | null {
  const value = process.env.KEEPER_TICK_TOKEN;
  return value && value.length >= 24 ? value : null;
}

/**
 * Guard for the background keeper tick. Requires `x-keeper-tick-token` to match KEEPER_TICK_TOKEN
 * and fails closed when the token is not set. A browser call with a different Origin is rejected.
 */
export function isKeeperTickRequest(req: Request): boolean {
  const token = keeperTickToken();
  if (!token) return false;
  const given = req.headers.get("x-keeper-tick-token");
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== (req.headers.get("host") ?? "").toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/** True when the public host has a scheduled keeper and the local demo endpoints are off. */
export function backgroundKeeperEnabled(): boolean {
  return !demoEndpointsEnabled() && keeperTickToken() !== null;
}

export function errorMessage(err: unknown, max = 200): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").slice(0, max);
}
