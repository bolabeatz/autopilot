import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import type { Order, OrderKind, OrderStatus, TriggerDir } from "@autopilot/sdk";

export type DbBackend = "sqlite" | "postgres";

export interface VaultRow {
  id: number;
  contract_id: string;
  owner: string;
  network: string;
  created_at: number;
  last_synced_at: number | null;
}

export interface Candidate {
  vaultDbId: number;
  vaultContractId: string;
  order: Order;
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

export type SmartAccountTickAction =
  | "disabled"
  | "waiting"
  | "swap_pending"
  | "swap_failed"
  | "fee_pending"
  | "fee_failed"
  | "recovered"
  | "done";

export interface InsertSmartAccountTickInput {
  policy: string;
  smartAccount: string;
  at: number;
  action: SmartAccountTickAction;
  reason?: string | null;
  swapHash?: string | null;
  feeHash?: string | null;
  minOut?: string | null;
  feeAmount?: string | null;
}

export interface SmartAccountTickRow {
  policy: string;
  smart_account: string;
  at: number;
  action: SmartAccountTickAction;
  reason: string | null;
  swap_hash: string | null;
  fee_hash: string | null;
  min_out: string | null;
  fee_amount: string | null;
}

export interface UpsertVaultInput {
  contractId: string;
  owner: string;
  now: number;
}

export interface InsertAttemptInput {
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
}

/**
 * Async cache store. SQLite is the local fallback; Postgres is the shared store
 * when DATABASE_URL is set. Both backends have the same schema and behavior.
 */
export interface Store {
  readonly backend: DbBackend;
  upsertVault(input: UpsertVaultInput): Promise<VaultRow>;
  touchVaultSync(vaultDbId: number, now: number): Promise<void>;
  upsertOrder(vaultDbId: number, order: Order): Promise<void>;
  getActiveOrders(): Promise<Candidate[]>;
  getVaults(): Promise<VaultRow[]>;
  /** Insert one attempt. Returns false when an ok attempt with the same tx hash already exists. */
  insertAttempt(input: InsertAttemptInput): Promise<boolean>;
  getLastAttempt(vaultDbId: number, onchainId: bigint): Promise<AttemptRow | null>;
  getOkAttempt(vaultDbId: number, onchainId: bigint): Promise<AttemptRow | null>;
  getLastPendingAttempt(vaultDbId: number, onchainId: bigint): Promise<AttemptRow | null>;
  setKv(key: string, value: string): Promise<void>;
  /** Acquire a time-limited lock only if no unexpired owner holds the key. */
  acquireKvLock(key: string, owner: string, now: number, ttlSecs: number): Promise<boolean>;
  /** Release a lock only when the caller still owns it. */
  releaseKvLock(key: string, owner: string): Promise<void>;
  getVaultByContractId(contractId: string): Promise<VaultRow | null>;
  getVaultByOwner(owner: string): Promise<VaultRow | null>;
  getOrdersByVault(vaultDbId: number): Promise<Order[]>;
  getAttemptsByVault(vaultDbId: number, limit?: number): Promise<AttemptRow[]>;
  insertSmartAccountTick(input: InsertSmartAccountTickInput): Promise<void>;
  getSmartAccountTicks(policy: string, limit?: number): Promise<SmartAccountTickRow[]>;
  getKv(key: string): Promise<string | null>;
  close(): Promise<void>;
}

/** Older callers use the `Db` name for the store interface. */
export type Db = Store;

export interface OpenStoreOptions {
  dataDir: string;
  /** Shared Postgres URL. When empty or unset, the store uses SQLite in dataDir. */
  databaseUrl?: string | null;
}

const SQLITE_SCHEMA = `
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

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv_locks (
  key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS smart_account_ticks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  policy TEXT NOT NULL,
  smart_account TEXT NOT NULL,
  at INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('disabled','waiting','swap_pending','swap_failed','fee_pending','fee_failed','recovered','done')),
  reason TEXT,
  swap_hash TEXT,
  fee_hash TEXT,
  min_out TEXT,
  fee_amount TEXT
);
`;

const SQLITE_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_attempts_order ON attempts(vault_id, onchain_id, at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_ok_tx
  ON attempts(vault_id, tx_hash) WHERE result = 'ok';
CREATE INDEX IF NOT EXISTS idx_smart_account_ticks_policy_at
  ON smart_account_ticks(policy, at DESC, id DESC);
`;

/** Keep one ok row per (vault_id, tx_hash) before adding the partial unique index. */
const SQLITE_DEDUPE_OK = `
DELETE FROM attempts
WHERE result = 'ok'
  AND tx_hash IS NOT NULL
  AND id NOT IN (
    SELECT MIN(id) FROM attempts
    WHERE result = 'ok' AND tx_hash IS NOT NULL
    GROUP BY vault_id, tx_hash
  );
`;

/** Stable key for the transaction-scoped advisory lock that guards schema creation. */
const SCHEMA_LOCK_KEY = "7842391051";

const POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS vaults (
  id BIGSERIAL PRIMARY KEY,
  contract_id TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  network TEXT NOT NULL DEFAULT 'testnet',
  created_at BIGINT NOT NULL,
  last_synced_at BIGINT
);

CREATE TABLE IF NOT EXISTS orders (
  id BIGSERIAL PRIMARY KEY,
  vault_id BIGINT NOT NULL REFERENCES vaults(id),
  onchain_id BIGINT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('dca','trigger')),
  token_in TEXT NOT NULL,
  token_out TEXT NOT NULL,
  amount_in TEXT NOT NULL,
  remaining_in TEXT NOT NULL,
  interval_secs BIGINT NOT NULL DEFAULT 0,
  next_run_at BIGINT NOT NULL DEFAULT 0,
  trigger_price TEXT NOT NULL DEFAULT '0',
  trigger_dir TEXT NOT NULL DEFAULT 'above',
  expires_at BIGINT NOT NULL DEFAULT 0,
  max_slippage_bps BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','cancelled','completed')),
  created_at BIGINT NOT NULL,
  UNIQUE (vault_id, onchain_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  id BIGSERIAL PRIMARY KEY,
  vault_id BIGINT NOT NULL REFERENCES vaults(id),
  onchain_id BIGINT NOT NULL,
  at BIGINT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('ok','waiting','failed','pending')),
  reason TEXT,
  tx_hash TEXT,
  amount_in TEXT,
  amount_out TEXT,
  min_out TEXT,
  oracle_price TEXT
);

CREATE INDEX IF NOT EXISTS idx_attempts_order ON attempts(vault_id, onchain_id, at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_ok_tx
  ON attempts(vault_id, tx_hash) WHERE result = 'ok';

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv_locks (
  key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS smart_account_ticks (
  id BIGSERIAL PRIMARY KEY,
  policy TEXT NOT NULL,
  smart_account TEXT NOT NULL,
  at BIGINT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('disabled','waiting','swap_pending','swap_failed','fee_pending','fee_failed','recovered','done')),
  reason TEXT,
  swap_hash TEXT,
  fee_hash TEXT,
  min_out TEXT,
  fee_amount TEXT
);

CREATE INDEX IF NOT EXISTS idx_smart_account_ticks_policy_at
  ON smart_account_ticks(policy, at DESC, id DESC);
`;

function numberValue(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function nullableNumberValue(value: unknown): number | null {
  return value === null || value === undefined ? null : numberValue(value);
}

interface RawVaultRow {
  id: number | string;
  contract_id: string;
  owner: string;
  network: string;
  created_at: number | string;
  last_synced_at: number | string | null;
}

interface RawOrderRow {
  id: number | string;
  vault_id: number | string;
  onchain_id: number | string;
  kind: string;
  token_in: string;
  token_out: string;
  amount_in: string;
  remaining_in: string;
  interval_secs: number | string;
  next_run_at: number | string;
  trigger_price: string;
  trigger_dir: string;
  expires_at: number | string;
  max_slippage_bps: number | string;
  status: string;
  created_at: number | string;
  contract_id?: string;
}

interface RawAttemptRow {
  id: number | string;
  vault_id: number | string;
  onchain_id: number | string;
  at: number | string;
  result: string;
  reason: string | null;
  tx_hash: string | null;
  amount_in: string | null;
  amount_out: string | null;
  min_out: string | null;
  oracle_price: string | null;
}

interface RawSmartAccountTickRow {
  policy: string;
  smart_account: string;
  at: number | string;
  action: string;
  reason: string | null;
  swap_hash: string | null;
  fee_hash: string | null;
  min_out: string | null;
  fee_amount: string | null;
}

function toSmartAccountTickRow(row: RawSmartAccountTickRow): SmartAccountTickRow {
  return {
    policy: row.policy,
    smart_account: row.smart_account,
    at: numberValue(row.at),
    action: row.action as SmartAccountTickAction,
    reason: row.reason,
    swap_hash: row.swap_hash,
    fee_hash: row.fee_hash,
    min_out: row.min_out,
    fee_amount: row.fee_amount,
  };
}

function toVaultRow(row: RawVaultRow): VaultRow {
  return {
    id: numberValue(row.id),
    contract_id: row.contract_id,
    owner: row.owner,
    network: row.network,
    created_at: numberValue(row.created_at),
    last_synced_at: nullableNumberValue(row.last_synced_at),
  };
}

function toOrderRow(row: RawOrderRow): Order {
  return {
    id: BigInt(row.onchain_id),
    kind: row.kind as OrderKind,
    tokenIn: row.token_in,
    tokenOut: row.token_out,
    amountIn: BigInt(row.amount_in),
    remainingIn: BigInt(row.remaining_in),
    intervalSecs: numberValue(row.interval_secs),
    nextRunAt: numberValue(row.next_run_at),
    triggerPrice: BigInt(row.trigger_price),
    triggerDir: row.trigger_dir as TriggerDir,
    expiresAt: numberValue(row.expires_at),
    maxSlippageBps: numberValue(row.max_slippage_bps),
    status: row.status as OrderStatus,
    createdAt: numberValue(row.created_at),
  };
}

function toAttemptRow(row: RawAttemptRow): AttemptRow {
  return {
    id: numberValue(row.id),
    vault_id: numberValue(row.vault_id),
    onchain_id: numberValue(row.onchain_id),
    at: numberValue(row.at),
    result: row.result as AttemptResult,
    reason: row.reason,
    tx_hash: row.tx_hash,
    amount_in: row.amount_in,
    amount_out: row.amount_out,
    min_out: row.min_out,
    oracle_price: row.oracle_price,
  };
}

function createSqliteStore(db: Database.Database): Store {
  return {
    backend: "sqlite",

    async upsertVault(input) {
      db.prepare(
        `INSERT INTO vaults (contract_id, owner, network, created_at)
         VALUES (?, ?, 'testnet', ?)
         ON CONFLICT(contract_id) DO UPDATE SET owner = excluded.owner`,
      ).run(input.contractId, input.owner, input.now);
      const row = db.prepare("SELECT * FROM vaults WHERE contract_id = ?").get(input.contractId) as
        | RawVaultRow
        | undefined;
      if (!row) throw new Error("vault upsert failed");
      return toVaultRow(row);
    },

    async touchVaultSync(vaultDbId, now) {
      db.prepare("UPDATE vaults SET last_synced_at = ? WHERE id = ?").run(now, vaultDbId);
    },

    async upsertOrder(vaultDbId, order) {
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
    },

    async getActiveOrders() {
      const rows = db
        .prepare(
          `SELECT o.*, v.contract_id FROM orders o
           JOIN vaults v ON v.id = o.vault_id
           WHERE o.status = 'active'
           ORDER BY o.next_run_at ASC, o.onchain_id ASC`,
        )
        .all() as RawOrderRow[];
      return rows.map((row) => ({
        vaultDbId: numberValue(row.vault_id),
        vaultContractId: String(row.contract_id),
        order: toOrderRow(row),
      }));
    },

    async getVaults() {
      const rows = db.prepare("SELECT * FROM vaults ORDER BY id ASC").all() as RawVaultRow[];
      return rows.map(toVaultRow);
    },

    async insertAttempt(input) {
      const info = db
        .prepare(
          `INSERT INTO attempts (vault_id, onchain_id, at, result, reason, tx_hash, amount_in, amount_out, min_out, oracle_price)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
        )
        .run(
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
      return info.changes > 0;
    },

    async getLastAttempt(vaultDbId, onchainId) {
      const row = db
        .prepare(
          `SELECT * FROM attempts WHERE vault_id = ? AND onchain_id = ? ORDER BY at DESC, id DESC LIMIT 1`,
        )
        .get(vaultDbId, onchainId.toString()) as RawAttemptRow | undefined;
      return row ? toAttemptRow(row) : null;
    },

    async getOkAttempt(vaultDbId, onchainId) {
      const row = db
        .prepare(
          `SELECT * FROM attempts WHERE vault_id = ? AND onchain_id = ? AND result = 'ok'
           ORDER BY at DESC, id DESC LIMIT 1`,
        )
        .get(vaultDbId, onchainId.toString()) as RawAttemptRow | undefined;
      return row ? toAttemptRow(row) : null;
    },

    async getLastPendingAttempt(vaultDbId, onchainId) {
      const row = db
        .prepare(
          `SELECT * FROM attempts WHERE vault_id = ? AND onchain_id = ? AND result = 'pending'
           ORDER BY at DESC, id DESC LIMIT 1`,
        )
        .get(vaultDbId, onchainId.toString()) as RawAttemptRow | undefined;
      return row ? toAttemptRow(row) : null;
    },

    async setKv(key, value) {
      db.prepare(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key, value);
    },

    async acquireKvLock(key, owner, now, ttlSecs) {
      const info = db
        .prepare(
          `INSERT INTO kv_locks (key, owner, expires_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             owner = excluded.owner,
             expires_at = excluded.expires_at
           WHERE kv_locks.expires_at <= ?`,
        )
        .run(key, owner, now + ttlSecs, now);
      return info.changes > 0;
    },

    async releaseKvLock(key, owner) {
      db.prepare("DELETE FROM kv_locks WHERE key = ? AND owner = ?").run(key, owner);
    },

    async getVaultByContractId(contractId) {
      const row = db.prepare("SELECT * FROM vaults WHERE contract_id = ?").get(contractId) as
        | RawVaultRow
        | undefined;
      return row ? toVaultRow(row) : null;
    },

    async getVaultByOwner(owner) {
      const row = db
        .prepare("SELECT * FROM vaults WHERE owner = ? ORDER BY id DESC LIMIT 1")
        .get(owner) as RawVaultRow | undefined;
      return row ? toVaultRow(row) : null;
    },

    async getOrdersByVault(vaultDbId) {
      const rows = db
        .prepare("SELECT * FROM orders WHERE vault_id = ? ORDER BY onchain_id ASC")
        .all(vaultDbId) as RawOrderRow[];
      return rows.map(toOrderRow);
    },

    async getAttemptsByVault(vaultDbId, limit = 20) {
      const rows = db
        .prepare("SELECT * FROM attempts WHERE vault_id = ? ORDER BY at DESC, id DESC LIMIT ?")
        .all(vaultDbId, limit) as RawAttemptRow[];
      return rows.map(toAttemptRow);
    },

    async insertSmartAccountTick(input) {
      db.prepare(
        `INSERT INTO smart_account_ticks (
           policy, smart_account, at, action, reason, swap_hash, fee_hash, min_out, fee_amount
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.policy,
        input.smartAccount,
        input.at,
        input.action,
        input.reason ?? null,
        input.swapHash ?? null,
        input.feeHash ?? null,
        input.minOut ?? null,
        input.feeAmount ?? null,
      );
    },

    async getSmartAccountTicks(policy, limit = 20) {
      const rows = db
        .prepare(
          `SELECT policy, smart_account, at, action, reason, swap_hash, fee_hash, min_out, fee_amount
           FROM smart_account_ticks WHERE policy = ?
           ORDER BY at DESC, id DESC LIMIT ?`,
        )
        .all(policy, limit) as RawSmartAccountTickRow[];
      return rows.map(toSmartAccountTickRow);
    },

    async getKv(key) {
      const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return row?.value ?? null;
    },

    async close() {
      db.close();
    },
  };
}

function hasSqliteIndex(db: Database.Database, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name),
  );
}

function sqliteStore(dataDir: string): Store {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(resolve(dataDir, "autopilot.db"));
  db.pragma("journal_mode = WAL");
  db.exec(SQLITE_SCHEMA);
  if (!hasSqliteIndex(db, "idx_attempts_ok_tx")) db.exec(SQLITE_DEDUPE_OK);
  db.exec(SQLITE_INDEXES);
  db.prepare(
    "INSERT INTO kv (key, value) VALUES ('schema_version', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run();
  return createSqliteStore(db);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function postgresStore(databaseUrl: string): Promise<Store> {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must start with postgres:// or postgresql://");
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
    max: 5,
  });
  pool.on("error", (err) => {
    console.error(`[db] Postgres pool error: ${errorText(err).slice(0, 160)}`);
  });

  const client = await pool.connect().catch(async (err: unknown) => {
    await pool.end().catch(() => {});
    throw new Error(`Postgres database is not reachable: ${errorText(err).slice(0, 200)}`);
  });

  try {
    await client.query("BEGIN");
    // Two services can start together; serialize schema creation so both see the same schema.
    await client.query("SELECT pg_advisory_xact_lock($1)", [SCHEMA_LOCK_KEY]);
    await client.query(POSTGRES_SCHEMA);
    await client.query(
      "INSERT INTO kv (key, value) VALUES ('schema_version', '1') ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
    await pool.end().catch(() => {});
    throw new Error(`Postgres schema setup failed: ${errorText(err).slice(0, 200)}`);
  }
  client.release();

  return {
    backend: "postgres",

    async upsertVault(input) {
      const result = await pool.query<RawVaultRow>(
        `INSERT INTO vaults (contract_id, owner, network, created_at)
         VALUES ($1, $2, 'testnet', $3)
         ON CONFLICT(contract_id) DO UPDATE SET owner = excluded.owner
         RETURNING *`,
        [input.contractId, input.owner, input.now],
      );
      const row = result.rows[0];
      if (!row) throw new Error("vault upsert failed");
      return toVaultRow(row);
    },

    async touchVaultSync(vaultDbId, now) {
      await pool.query("UPDATE vaults SET last_synced_at = $1 WHERE id = $2", [now, vaultDbId]);
    },

    async upsertOrder(vaultDbId, order) {
      await pool.query(
        `INSERT INTO orders (
           vault_id, onchain_id, kind, token_in, token_out, amount_in, remaining_in,
           interval_secs, next_run_at, trigger_price, trigger_dir, expires_at,
           max_slippage_bps, status, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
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
        [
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
        ],
      );
    },

    async getActiveOrders() {
      const result = await pool.query<RawOrderRow>(
        `SELECT o.*, v.contract_id FROM orders o
         JOIN vaults v ON v.id = o.vault_id
         WHERE o.status = 'active'
         ORDER BY o.next_run_at ASC, o.onchain_id ASC`,
      );
      return result.rows.map((row) => ({
        vaultDbId: numberValue(row.vault_id),
        vaultContractId: String(row.contract_id),
        order: toOrderRow(row),
      }));
    },

    async getVaults() {
      const result = await pool.query<RawVaultRow>("SELECT * FROM vaults ORDER BY id ASC");
      return result.rows.map(toVaultRow);
    },

    async insertAttempt(input) {
      const result = await pool.query(
        `INSERT INTO attempts (vault_id, onchain_id, at, result, reason, tx_hash, amount_in, amount_out, min_out, oracle_price)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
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
        ],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async getLastAttempt(vaultDbId, onchainId) {
      const result = await pool.query<RawAttemptRow>(
        `SELECT * FROM attempts WHERE vault_id = $1 AND onchain_id = $2
         ORDER BY at DESC, id DESC LIMIT 1`,
        [vaultDbId, onchainId.toString()],
      );
      const row = result.rows[0];
      return row ? toAttemptRow(row) : null;
    },

    async getOkAttempt(vaultDbId, onchainId) {
      const result = await pool.query<RawAttemptRow>(
        `SELECT * FROM attempts WHERE vault_id = $1 AND onchain_id = $2 AND result = 'ok'
         ORDER BY at DESC, id DESC LIMIT 1`,
        [vaultDbId, onchainId.toString()],
      );
      const row = result.rows[0];
      return row ? toAttemptRow(row) : null;
    },

    async getLastPendingAttempt(vaultDbId, onchainId) {
      const result = await pool.query<RawAttemptRow>(
        `SELECT * FROM attempts WHERE vault_id = $1 AND onchain_id = $2 AND result = 'pending'
         ORDER BY at DESC, id DESC LIMIT 1`,
        [vaultDbId, onchainId.toString()],
      );
      const row = result.rows[0];
      return row ? toAttemptRow(row) : null;
    },

    async setKv(key, value) {
      await pool.query(
        "INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
      );
    },

    async acquireKvLock(key, owner, now, ttlSecs) {
      const result = await pool.query(
        `INSERT INTO kv_locks (key, owner, expires_at) VALUES ($1, $2, $3)
         ON CONFLICT(key) DO UPDATE SET
           owner = EXCLUDED.owner,
           expires_at = EXCLUDED.expires_at
         WHERE kv_locks.expires_at <= $4
         RETURNING key`,
        [key, owner, now + ttlSecs, now],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async releaseKvLock(key, owner) {
      await pool.query("DELETE FROM kv_locks WHERE key = $1 AND owner = $2", [key, owner]);
    },

    async getVaultByContractId(contractId) {
      const result = await pool.query<RawVaultRow>(
        "SELECT * FROM vaults WHERE contract_id = $1",
        [contractId],
      );
      const row = result.rows[0];
      return row ? toVaultRow(row) : null;
    },

    async getVaultByOwner(owner) {
      const result = await pool.query<RawVaultRow>(
        "SELECT * FROM vaults WHERE owner = $1 ORDER BY id DESC LIMIT 1",
        [owner],
      );
      const row = result.rows[0];
      return row ? toVaultRow(row) : null;
    },

    async getOrdersByVault(vaultDbId) {
      const result = await pool.query<RawOrderRow>(
        "SELECT * FROM orders WHERE vault_id = $1 ORDER BY onchain_id ASC",
        [vaultDbId],
      );
      return result.rows.map(toOrderRow);
    },

    async getAttemptsByVault(vaultDbId, limit = 20) {
      const result = await pool.query<RawAttemptRow>(
        "SELECT * FROM attempts WHERE vault_id = $1 ORDER BY at DESC, id DESC LIMIT $2",
        [vaultDbId, limit],
      );
      return result.rows.map(toAttemptRow);
    },

    async insertSmartAccountTick(input) {
      await pool.query(
        `INSERT INTO smart_account_ticks (
           policy, smart_account, at, action, reason, swap_hash, fee_hash, min_out, fee_amount
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          input.policy,
          input.smartAccount,
          input.at,
          input.action,
          input.reason ?? null,
          input.swapHash ?? null,
          input.feeHash ?? null,
          input.minOut ?? null,
          input.feeAmount ?? null,
        ],
      );
    },

    async getSmartAccountTicks(policy, limit = 20) {
      const result = await pool.query<RawSmartAccountTickRow>(
        `SELECT policy, smart_account, at, action, reason, swap_hash, fee_hash, min_out, fee_amount
         FROM smart_account_ticks WHERE policy = $1
         ORDER BY at DESC, id DESC LIMIT $2`,
        [policy, limit],
      );
      return result.rows.map(toSmartAccountTickRow);
    },

    async getKv(key) {
      const result = await pool.query<{ value: string }>("SELECT value FROM kv WHERE key = $1", [key]);
      return result.rows[0]?.value ?? null;
    },

    async close() {
      await pool.end();
    },
  };
}

/**
 * Open the shared Postgres store when DATABASE_URL is set, else SQLite in dataDir.
 * If DATABASE_URL is set and the database cannot be reached or set up, this throws:
 * it never falls back to SQLite.
 */
export async function openStore(opts: OpenStoreOptions): Promise<Store> {
  const url = opts.databaseUrl?.trim();
  if (url) return postgresStore(url);
  return sqliteStore(opts.dataDir);
}
