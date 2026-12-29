import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Order, OrderKind, OrderStatus, TriggerDir } from "@autopilot/sdk";

export type Db = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS vaults (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_id TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  network TEXT NOT NULL DEFAULT 'testnet',
  created_at INTEGER NOT NULL,
  last_synced_at INTEGER
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vault_id INTEGER NOT NULL REFERENCES vaults(id),
  onchain_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('dca','trigger')),
  token_in TEXT NOT NULL,
  token_out TEXT NOT NULL,
  amount_in TEXT NOT NULL,
  remaining_in TEXT NOT NULL,
  interval_secs INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER NOT NULL DEFAULT 0,
  trigger_price TEXT NOT NULL DEFAULT '0',
  trigger_dir TEXT NOT NULL DEFAULT 'above',
  expires_at INTEGER NOT NULL DEFAULT 0,
  max_slippage_bps INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','cancelled','completed')),
  created_at INTEGER NOT NULL,
  UNIQUE (vault_id, onchain_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vault_id INTEGER NOT NULL REFERENCES vaults(id),
  onchain_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('ok','waiting','failed','pending')),
  reason TEXT,
  tx_hash TEXT,
  amount_in TEXT,
  amount_out TEXT,
  min_out TEXT,
  oracle_price TEXT
);
CREATE INDEX IF NOT EXISTS idx_attempts_order ON attempts(vault_id, onchain_id, at DESC);

CREATE TABLE IF NOT EXISTS prices (
  source TEXT NOT NULL,
  asset TEXT NOT NULL,
  price TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (source, asset)
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(resolve(dataDir, "autopilot.db"));
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA);
  setKv(db, "schema_version", "1");
  return db;
}

export interface VaultRow {
  id: number;
  contract_id: string;
  owner: string;
  network: string;
  created_at: number;
  last_synced_at: number | null;
}

export function upsertVault(
  db: Db,
  input: { contractId: string; owner: string; now: number },
): VaultRow {
  db.prepare(
    `INSERT INTO vaults (contract_id, owner, network, created_at)
     VALUES (?, ?, 'testnet', ?)
     ON CONFLICT(contract_id) DO UPDATE SET owner = excluded.owner`,
  ).run(input.contractId, input.owner, input.now);
  return db.prepare("SELECT * FROM vaults WHERE contract_id = ?").get(input.contractId) as VaultRow;
}

export function touchVaultSync(db: Db, vaultDbId: number, now: number): void {
  db.prepare("UPDATE vaults SET last_synced_at = ? WHERE id = ?").run(now, vaultDbId);
}

export function upsertOrder(db: Db, vaultDbId: number, order: Order): void {
  db.prepare(
    `INSERT INTO orders (
       vault_id, onchain_id, kind, token_in, token_out, amount_in, remaining_in,
       interval_secs, next_run_at, trigger_price, trigger_dir, expires_at,
       max_slippage_bps, status, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(vault_id, onchain_id) DO UPDATE SET
       kind = excluded.kind,
       token_in = excluded.token_in,
       token_out = excluded.token_out,
       amount_in = excluded.amount_in,
       remaining_in = excluded.remaining_in,
       interval_secs = excluded.interval_secs,
       next_run_at = excluded.next_run_at,
       trigger_price = excluded.trigger_price,
       trigger_dir = excluded.trigger_dir,
       expires_at = excluded.expires_at,
       max_slippage_bps = excluded.max_slippage_bps,
       status = excluded.status,
       created_at = excluded.created_at`,
  ).run(
    vaultDbId,
    order.id.toString(),
    order.kind,
    order.tokenIn,
    order.tokenOut,
    order.amountIn.toString(),
    order.remainingIn.toString(),
    order.intervalSecs,
    order.nextRunAt,
    order.triggerPrice.toString(),
    order.triggerDir,
    order.expiresAt,
    order.maxSlippageBps,
    order.status,
    order.createdAt,
  );
}

interface OrderRow {
  id: number;
  vault_id: number;
  onchain_id: number;
  kind: string;
  token_in: string;
  token_out: string;
  amount_in: string;
  remaining_in: string;
  interval_secs: number;
  next_run_at: number;
  trigger_price: string;
  trigger_dir: string;
  expires_at: number;
  max_slippage_bps: number;
  status: string;
  created_at: number;
  contract_id?: string;
}

export function rowToOrder(row: OrderRow): Order {
  return {
    id: BigInt(row.onchain_id),
    kind: row.kind as OrderKind,
    tokenIn: row.token_in,
    tokenOut: row.token_out,
    amountIn: BigInt(row.amount_in),
    remainingIn: BigInt(row.remaining_in),
    intervalSecs: row.interval_secs,
    nextRunAt: row.next_run_at,
    triggerPrice: BigInt(row.trigger_price),
    triggerDir: row.trigger_dir as TriggerDir,
    expiresAt: row.expires_at,
    maxSlippageBps: row.max_slippage_bps,
    status: row.status as OrderStatus,
    createdAt: row.created_at,
  };
}

export interface Candidate {
  vaultDbId: number;
  vaultContractId: string;
  order: Order;
}

export function getActiveOrders(db: Db): Candidate[] {
  const rows = db
    .prepare(
      `SELECT o.*, v.contract_id FROM orders o
       JOIN vaults v ON v.id = o.vault_id
       WHERE o.status = 'active'
       ORDER BY o.next_run_at ASC, o.onchain_id ASC`,
    )
    .all() as OrderRow[];
  return rows.map((row) => ({
    vaultDbId: row.vault_id,
    vaultContractId: String(row.contract_id),
    order: rowToOrder(row),
  }));
}

export function getVaults(db: Db): VaultRow[] {
  return db.prepare("SELECT * FROM vaults ORDER BY id ASC").all() as VaultRow[];
}

export function getVaultById(db: Db, vaultDbId: number): VaultRow | null {
  return (db.prepare("SELECT * FROM vaults WHERE id = ?").get(vaultDbId) as VaultRow) ?? null;
}

export type AttemptResult = "ok" | "waiting" | "failed" | "pending";

export interface AttemptRow {
  id: number;
  vault_id: number;
  onchain_id: number;
  at: number;
  result: AttemptResult;
  reason: string | null;
  tx_hash: string | null;
  amount_in: string | null;
  amount_out: string | null;
  min_out: string | null;
  oracle_price: string | null;
}

export function insertAttempt(
  db: Db,
  input: {
    vaultId: number;
    onchainId: bigint;
    at: number;
    result: AttemptResult;
    reason?: string | null;
    txHash?: string | null;
    amountIn?: bigint | null;
    amountOut?: bigint | null;
    minOut?: bigint | null;
    oraclePrice?: bigint | null;
  },
): void {
  db.prepare(
    `INSERT INTO attempts (vault_id, onchain_id, at, result, reason, tx_hash, amount_in, amount_out, min_out, oracle_price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.vaultId,
    input.onchainId.toString(),
    input.at,
    input.result,
    input.reason ?? null,
    input.txHash ?? null,
    input.amountIn?.toString() ?? null,
    input.amountOut?.toString() ?? null,
    input.minOut?.toString() ?? null,
    input.oraclePrice?.toString() ?? null,
  );
}

export function getLastAttempt(db: Db, vaultDbId: number, onchainId: bigint): AttemptRow | null {
  const row = db
    .prepare(
      `SELECT * FROM attempts WHERE vault_id = ? AND onchain_id = ? ORDER BY at DESC, id DESC LIMIT 1`,
    )
    .get(vaultDbId, onchainId.toString()) as AttemptRow | undefined;
  return row ?? null;
}

/** Latest successful fill for one order (any keeper, local or from chain events). */
export function getOkAttempt(db: Db, vaultDbId: number, onchainId: bigint): AttemptRow | null {
  const row = db
    .prepare(
      `SELECT * FROM attempts WHERE vault_id = ? AND onchain_id = ? AND result = 'ok'
       ORDER BY at DESC, id DESC LIMIT 1`,
    )
    .get(vaultDbId, onchainId.toString()) as AttemptRow | undefined;
  return row ?? null;
}

export function getLastPendingAttempt(
  db: Db,
  vaultDbId: number,
  onchainId: bigint,
): AttemptRow | null {
  const row = db
    .prepare(
      `SELECT * FROM attempts WHERE vault_id = ? AND onchain_id = ? AND result = 'pending'
       ORDER BY at DESC, id DESC LIMIT 1`,
    )
    .get(vaultDbId, onchainId.toString()) as AttemptRow | undefined;
  return row ?? null;
}

/** True when a successful attempt row already exists for this tx hash. */
export function hasOkAttempt(db: Db, vaultDbId: number, txHash: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS found FROM attempts WHERE vault_id = ? AND tx_hash = ? AND result = 'ok' LIMIT 1`,
    )
    .get(vaultDbId, txHash) as { found?: number } | undefined;
  return Boolean(row);
}

export function setKv(db: Db, key: string, value: string): void {
  db.prepare(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

export function getVaultByContractId(db: Db, contractId: string): VaultRow | null {
  const row = db.prepare("SELECT * FROM vaults WHERE contract_id = ?").get(contractId) as
    | VaultRow
    | undefined;
  return row ?? null;
}

/** Latest vault row for an owner (the UI keeps one vault per owner). */
export function getVaultByOwner(db: Db, owner: string): VaultRow | null {
  const row = db
    .prepare("SELECT * FROM vaults WHERE owner = ? ORDER BY id DESC LIMIT 1")
    .get(owner) as VaultRow | undefined;
  return row ?? null;
}

export function getOrdersByVault(db: Db, vaultDbId: number): Order[] {
  const rows = db
    .prepare("SELECT * FROM orders WHERE vault_id = ? ORDER BY onchain_id ASC")
    .all(vaultDbId) as OrderRow[];
  return rows.map(rowToOrder);
}

export function getAttemptsByVault(db: Db, vaultDbId: number, limit = 20): AttemptRow[] {
  return db
    .prepare("SELECT * FROM attempts WHERE vault_id = ? ORDER BY at DESC, id DESC LIMIT ?")
    .all(vaultDbId, limit) as AttemptRow[];
}

export function getKv(db: Db, key: string): string | null {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}
