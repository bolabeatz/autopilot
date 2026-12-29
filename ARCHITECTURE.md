# Autopilot — Architecture

**Status:** Day-1 design record (December 21, 2026). This file keeps the original design. For the current testnet release (official Circle testnet USDC instead of the retired TUSDC token, the oracle aggregator with Reflector primary + Chainlink fallback, the 25 bps keeper fee and the concentrated XLM/USDC demo pool), see `README.md` and `docs/evidence.md`.
**Related:** `PRD.md`, `README.md`.

---

## 1. Overview and principles

Autopilot has three parts:

1. **On-chain rules.** A per-user `vault` contract holds the user's XLM and quote asset, stores orders, checks the rules and calls a DEX router to swap. A `factory` contract deploys one vault per owner.
2. **Off-chain workers.** A `keeper` script finds due orders, fetches a price and a quote, then calls `vault.execute`. A Next.js **web app** and a small **API** show state and let the owner act.
3. **Shared SDK.** One TypeScript package builds transactions, reads quotes and prices, and decodes events. Both the web app and the keeper use it.

### Design principles

- **The chain enforces the rule.** The keeper is open and untrusted. The vault checks every rule at execution time.
- **Fail closed.** If a check fails, the transaction reverts. No partial fill, no silent skip, no funds moved.
- **Small MVP first.** One pair (XLM + quote asset), one venue (Aquarius), one oracle contract (`autopilot-oracle`: Reflector primary + Chainlink fallback). Stretch features come after the MVP is green.
- **Honest demo.** Testnet limits are measured and written down. No mock is presented as real.
- **Boring tech.** Rust/Soroban for the contracts, TypeScript/Node for everything else, SQLite for the index. No extra services.

---

## 2. Tech stack

| Layer | Choice | Version / notes |
|---|---|---|
| Contracts | Rust + `soroban-sdk` | `soroban-sdk = 30.0.0`; target `wasm32v1-none` |
| Contract tooling | Stellar CLI | `30.0.1` |
| Client SDK | `@stellar/stellar-sdk` | `17.4.0` (parses Protocol 30) |
| Runtime | Node.js | `22.12` or later |
| Web | Next.js (App Router) + React + TypeScript | Latest stable that supports Node 22.12 |
| Styles | Tailwind CSS | Utility classes only; no UI kit |
| Wallet | Stellar Wallets Kit (`stellarwalletskit.dev`) | Varial (formerly Freighter), xBull, Lobstr, Albedo, Hana |
| Index | SQLite via `better-sqlite3` | Single file at `data/autopilot.db`; WAL mode |
| Validation | `zod` | Env and API input |
| Keeper | Node script (TypeScript, `tsx`) | Uses SDK + SQLite; one loop |
| DEX venue | Aquarius AMM router | Testnet router `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD` |
| DEX API | Aquarius external API v2 | `https://amm-api-testnet.aqua.network/api/external/v2` (free, no key) |
| Oracle | `autopilot-oracle` aggregator (`contracts/oracle`): Reflector SEP-40 primary + Chainlink Data Feeds fallback | Pinned by the factory as the single oracle address; see §17 |
| Tests | `cargo test`, `vitest` | Contract tests are mandatory; Playwright optional |
| Scripts | `tsx` scripts under `scripts/` | `doctor`, `seed-pool`, `move-price`, `e2e` |

Pinned versions are non-negotiable (hackathon brief). Do not upgrade dependencies.

---

## 3. System diagram

```
                        +-------------------------------+
                        |        Browser (Next.js)      |
                        |  connect wallet / sign tx     |
                        +---------------+---------------+
                                        | reads (GET /api/*)
                                        v
+------------------+          +-------------------+          +---------------------+
|   Stellar Wallets|<-------->|  Next.js API      |<-------->|  SQLite (data/)     |
|   Kit (browser)  |  signs   |  /api/state       |  read/   |  vaults, orders,    |
+--------+---------+          |  /api/keeper/tick |  write   |  attempts, prices   |
         |                    +---------+---------+          +----------+----------+
         | submit tx                    ^                               ^
         v                              | run one tick                  | sync (RPC reads)
+----------------------------------------+-------------------------------++----------+
|                         Soroban RPC  (testnet)                               |
|                                                                              |
|   +-------------------+        +--------------------------+                 |
|   | Factory contract  |------->|  Vault contract (per user)|                 |
|   | create_vault()    |        |  funds + orders + rules   |                 |
|   +-------------------+        +-----+----------+---------+                  |
|                                      |          |                            |
|                           swap call  |          | price read                 |
|                                      v          v                            |
|                         +------------------+  +------------------+           |
|                         | Aquarius router  |  | Reflector oracle |           |
|                         | (XLM/TUSDC pool) |  | (XLM -> quote)   |           |
|                         +------------------+  +------------------+           |
+------------------------------------------------------------------------------+
                                        ^
                                        | execute(order_id, min_out, chain_xdr)
                                        |
                              +---------+----------+
                              | Keeper worker      |
                              | loop / quote / tx  |
                              +--------------------+
```

**Key point:** the keeper never holds user funds. It only pays network fees and sends `execute`. Everything that can move value is checked inside the vault.

---

## 4. On-chain design

### 4.1 Contracts

| Contract | Crate | Role |
|---|---|---|
| `Factory` | `contracts/factory` | One function: `create_vault(owner, quote_asset, router, oracle, max_slippage_bps, max_oracle_age_secs)`. Deploys a `Vault` and emits `vault_created`. |
| `Vault` | `contracts/vault` | Holds funds, stores orders, enforces all rules, runs swaps, emits events. |

Stretch only: `PolicyDelegate` (`contracts/policy-delegate`) for CAP-71. Not built in the MVP.

### 4.2 Constants (vault)

| Name | Value | Note |
|---|---|---|
| `MIN_INTERVAL_SECS` | 60 | DCA interval floor |
| `DEFAULT_SLIPPAGE_BPS` | 100 | 1% |
| `MAX_SLIPPAGE_BPS` | 200 | 2%, hard cap |
| `ORACLE_DECIMALS` | 7 | The vault works in 7-decimal prices: quote units per 1 XLM |
| `DEFAULT_MAX_ORACLE_AGE` | 300 s | Freshness for a trigger price and for the slippage floor |
| `TIME_FUTURE_TOLERANCE` | 60 s | Reject oracle timestamps too far in the future |
| `MIN_ORDER_AMOUNT` | 1 unit (10^7 raw) | Avoid dust |

### 4.3 Asset rule

The vault supports exactly one pair: **XLM (native SAC)** and **`quote_asset`** (SAC address set at deploy; TUSDC on testnet).

- `token_in` and `token_out` must be XLM and `quote_asset`, in one order or the other. Any other token is rejected with `UnsupportedAsset`.
- Side is implied: `token_in == XLM` means sell XLM; `token_in == quote_asset` means buy XLM.
- `trigger_price` is always **quote units per 1 XLM**, 7 decimals. Example: 0.10 TUSDC per XLM = `1_000_000`.

### 4.4 Storage model (vault)

```rust
enum DataKey {
    Config,
    NextOrderId,
    OrderIds,          // Vec<u64>, all order ids for this vault
    Order(u64),
}

struct Config {
    owner: Address,
    xlm: Address,               // native SAC
    quote_asset: Address,       // TUSDC SAC on testnet
    router: Address,            // Aquarius router; fixed by owner at deploy
    oracle: Address,            // Reflector price feed contract
    max_slippage_bps: u32,      // <= MAX_SLIPPAGE_BPS
    max_oracle_age_secs: u64,
    paused: bool,
}

enum Kind { Dca, Trigger }
enum TriggerDir { Above, Below }
enum Status { Active, Cancelled, Completed }

struct Order {
    id: u64,
    kind: Kind,
    token_in: Address,
    token_out: Address,
    amount_in: i128,            // per execution
    remaining_in: i128,         // budget left (equals amount_in for a trigger order)
    interval_secs: u64,         // DCA only; 0 for trigger
    next_run_at: u64,           // DCA only; unix seconds
    trigger_price: i128,        // 7 decimals; quote per 1 XLM; trigger only
    trigger_dir: TriggerDir,    // trigger only
    expires_at: u64,            // trigger only; 0 = no expiry
    max_slippage_bps: u32,
    status: Status,
    created_at: u64,
}
```

Notes:
- Use seconds everywhere. Protocol 30 adds millisecond timestamps, but the product does not need them. Read `env.ledger().timestamp()`.
- Persistent storage for `Config`, `Order(u64)`, `OrderIds`, `NextOrderId`. Extend TTL on every write and on `execute` (bump by ~30 days in ledgers; confirm the ledger close time in the spike).
- A per-user vault means the owner is the only account with a claim on the contract's token balances. No internal balance ledger is needed. Balances are the token balances of the vault address.
- Smallest-unit math: all token amounts are `i128` raw units (XLM and TUSDC both have 7 decimals). Always use `checked_mul` / `checked_div` and return `MathOverflow` on failure.

### 4.5 Public functions

Owner-authenticated:

```rust
deposit(asset: Address, amount: i128)                    // transfer from owner to vault
withdraw(asset: Address, amount: i128)                   // transfer from vault to owner
create_dca(token_in: Address, token_out: Address, amount_per_run: i128,
           total_budget: i128, interval_secs: u64, max_slippage_bps: u32) -> u64
create_trigger(token_in: Address, token_out: Address, amount_in: i128,
               trigger_price: i128, direction: TriggerDir, expires_at: u64,
               max_slippage_bps: u32) -> u64
cancel_order(order_id: u64)
set_paused(paused: bool)
set_max_slippage(bps: u32)                               // <= MAX_SLIPPAGE_BPS
```

Open (no auth):

```rust
execute(order_id: u64, min_out: i128, swap_chain_xdr: Bytes) -> i128
```

Views:

```rust
get_config() -> Config
get_order(order_id: u64) -> Order
list_orders() -> Vec<Order>
next_order_id() -> u64
```

Constructor:

```rust
__constructor(owner, quote_asset, router, oracle, max_slippage_bps, max_oracle_age_secs)
```

### 4.6 `deposit` and `withdraw`

- `deposit`: `token.transfer(&owner, &vault, &amount)`. The owner authorizes the call; the token requires the owner's auth.
- `withdraw`: `token.transfer(&vault, &owner, &amount)` with `owner.require_auth()`. The recipient is always the owner. There is no arbitrary-recipient withdraw in the MVP.

### 4.7 `create_dca` validation

- Assets form the allowed pair.
- `amount_per_run > 0`, `total_budget >= amount_per_run`, `total_budget` is a multiple of `amount_per_run` (or allow remainder and complete when `remaining_in < amount_per_run`; pick this simpler rule: **complete when `remaining_in  < amount_per_run`**).
- `interval_secs >= MIN_INTERVAL_SECS`.
- `max_slippage_bps <= config.max_slippage_bps`.
- `next_run_at = now + interval_secs`. The first run is one interval after creation (so the user can cancel before the first fill). `remaining_in = total_budget`.
- The vault does **not** lock tokens per order. The balance is checked at execution. This keeps cancel/withdraw simple.

### 4.8 `create_trigger` validation

- Assets form the allowed pair.
- `amount_in > 0`, `trigger_price > 0`.
- `expires_at == 0` or `expires_at > now`.
- `max_slippage_bps <= config.max_slippage_bps`.
- `remaining_in = amount_in`.

### 4.9 `execute` algorithm (the heart)

```
1. Load Config and Order. Reject if paused, order not found, or status != Active.
2. now = ledger timestamp (seconds).
3. If kind == Dca:
     require now >= order.next_run_at
     require remaining_in >= amount_in  (otherwise mark Completed? No: revert with OrderExhausted; keeper skips)
   If kind == Trigger:
     require expires_at == 0 or now <= expires_at   (else revert Expired)
     read oracle price, normalize to 7-dec quote-per-XLM
     require oracle timestamp fresh (now - ts <= max_oracle_age_secs, ts <= now + TIME_FUTURE_TOLERANCE)
     if dir == Above: require price >= trigger_price
     if dir == Below: require price <= trigger_price
   For Dca: also read the oracle price (needed for the floor). Same freshness rule.
4. Compute oracle_floor for this order (see 4.10).
5. require min_out >= oracle_floor, else SlippageTooHigh.
6. require vault balance of token_in >= amount_in, else InsufficientBalance.
7. Call the configured router with the swap:
     - pass swap_chain_xdr, vault as sender, token_in, amount_in, token_out, min_out
     - exact router function signature: verify in the day-1 spike (see §15)
8. received = balance(token_out, vault)_after - balance(token_out, vault)_before
9. require received >= min_out, else revert RouterResultBelowMin.
10. Update order (see below). Emit OrderExecuted. Return received.
```

Order update after a successful swap:
- `Dca`: `remaining_in -= amount_in`; `next_run_at += interval_secs`. If `remaining_in < amount_in`, set `status = Completed`.
- `Trigger`: `status = Completed` (one-shot).

Whole function is atomic. Any revert leaves no state change and no token movement.

### 4.10 Oracle price and slippage floor math

- Read price from Reflector's SEP-40 feed for XLM against the quote asset. Normalize to 7 decimals:
  `price7 = raw_price * 10^7 / 10^oracle_decimals`.
  Confirm the feed's asset key format and decimals on day 1. Put this in one function `oracle_price_7(env) -> (i128, u64)`.
- Sell XLM (`token_in == XLM`): `expected_out = amount_in * price7 / 10^7`.
- Buy XLM (`token_in == quote_asset`): `expected_out = amount_in * 10^7 / price7`.
- `oracle_floor = expected_out * (10_000 - max_slippage_bps) / 10_000`. Round **down**.
- The keeper computes `min_out = max(quote_min_out, oracle_floor)`. The vault only checks `min_out >= oracle_floor`; it does not know the quote. Protection comes from the user's slippage limit and the oracle floor.
- If the quote is worse than the oracle floor (pool price is off), the keeper skips and logs `waiting: price_off_market`. This blocks a bad fill when a pool is mispriced. This is important on testnet (see §8).

### 4.11 Events (`#[contractevent]`)

| Event | Fields |
|---|---|
| `vault_created` (factory) | `owner`, `vault` |
| `order_created` | `order_id`, `kind`, `token_in`, `token_out`, `amount_in`, `remaining_in`, `interval_secs`, `next_run_at`, `trigger_price`, `trigger_dir`, `expires_at`, `max_slippage_bps` |
| `order_executed` | `order_id`, `token_in`, `amount_in`, `token_out`, `amount_out`, `min_out`, `oracle_price`, `next_run_at` |
| `order_cancelled` | `order_id` |
| `vault_paused` | `paused` |
| `withdrawn` | `asset`, `amount` |

### 4.12 Errors

`NotOwner`, `Paused`, `OrderNotFound`, `OrderNotActive`, `NotDue`, `Expired`, `TriggerNotMet`, `StaleOracle`, `SlippageTooHigh`, `InvalidAmount`, `InvalidInterval`, `UnsupportedAsset`, `InsufficientBalance`, `RouterResultBelowMin`, `MathOverflow`, `InvalidSlippage`.

### 4.13 Router integration (verify on day 1)

- Venue: Aquarius router on testnet (`CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD`).
- The keeper gets `swap_chain_xdr` from `POST /find-path/` and passes it into `execute`.
- The vault is the swap `sender`. The vault holds the tokens. The router pulls `token_in` from the vault and sends `token_out` back to the vault.
- **Day-1 spike must confirm:** the exact router function name and argument order for a chained swap, whether the router accepts a contract `sender` that is the current caller, and the real balance-delta behavior. Do not write the final `execute` until this is proven on testnet with a small amount.
- **Fallback if Aquarius-as-sender fails:** Soroswap aggregator explicitly supports "execute from your own contract" and smart wallets (`C...` accounts). It needs a free API key. See §15.
- The router address is fixed in `Config` at deploy. The keeper cannot change it. The vault only calls the router with the order's two allowed assets. `swap_chain_xdr` is opaque to the vault, but the router only moves the requested tokens and pays at least `min_out` back to the vault (checked by balance delta).

### 4.14 Security model and invariants

| # | Invariant | Enforced by |
|---|---|---|
| I1 | Only the owner can withdraw, cancel, pause or change settings. | `owner.require_auth()` |
| I2 | Withdrawals go only to the owner. | Hard-coded recipient |
| I3 | Only the configured router is called. No arbitrary contract calls. | Fixed `Config.router` |
| I4 | A swap can only use XLM and `quote_asset`. | Asset check at creation + execute |
| I5 | No execution below the oracle floor, and never below `min_out`. | Vault math + balance delta |
| I6 | No order spends more than `remaining_in`. | Order state |
| I7 | A DCA run happens at most once per interval. | `next_run_at` advanced atomically |
| I8 | A trigger needs a fresh oracle price. | Timestamp check |
| I9 | A paused vault moves no order funds. | `Config.paused` check |
| I10 | A keeper cannot redirect funds; it has no withdraw path. | No keeper role exists |

Other notes:
- Keeper race: if two keepers submit at the same time, Soroban serializes the transactions. The second sees the updated order and reverts (`NotDue` / `OrderNotActive`). This is safe.
- No reentrancy risk of concern: the token and router are trusted configured contracts, and state is updated after the transfer checks. Still, follow checks-effects-interactions.
- Balance accounting: no internal ledger, so there is nothing to desync. Deposits and withdrawals move real tokens.
- Admin key: the deployer key is a testnet key. Store it only in `.env` (gitignored). Never commit it.

---

## 5. Off-chain design

### 5.1 Components

| Component | Path | Role |
|---|---|---|
| Web app + API | `apps/web` | Next.js UI and API routes. Reads SQLite; triggers a keeper tick for the demo. |
| Keeper | `apps/keeper` | Worker loop: pick due orders, price + quote, simulate, submit, record attempts, refresh vault state into SQLite. |
| SDK | `packages/sdk` | Contract clients, quote client, oracle decode, math, types. No DB, no UI, no secrets. |
| Scripts | `scripts` | `deploy`, `seed-pool`, `doctor`, `e2e`, `move-price`, `demo`. |
| Deployments | `deployments/testnet.json` | Addresses of factory, router, oracle, quote asset, issuer, demo pool, start ledger. No secrets. |

### 5.2 Keeper loop (pseudo-code)

```
every KEEPER_INTERVAL_MS (default 15000) OR when /api/keeper/tick is called:
  if no KEEPER_SECRET: log "keeper disabled" and return
  refresh tracked vaults from chain -> SQLite (best effort; failures logged)
  candidates = active orders where enabled vault
  for each order (oldest due first, cap 10 per tick):
    try:
      price = read_reflector()                  // SDK; returns price7 + timestamp
      if stale -> record attempt "waiting: stale_oracle"; continue
      if trigger order and condition not met -> continue (no attempt row unless it is due by expiry)
      if expired -> record "waiting: expired"; continue
      quote = aquarius.find_path(token_in, token_out, amount_in, slippage)   // <= 10 s old
      if not quote.success -> record "waiting: no_route"; continue
      oracle_floor = compute_floor(price, side, amount_in, slippage_bps)
      min_out = max(quote.min_out, oracle_floor)
      if min_out > quote.expected_out -> record "waiting: price_off_market"; continue
      tx = build execute(vault, order_id, min_out, quote.swap_chain_xdr)
      sim = rpc.simulate(tx); if fail -> record "waiting: simulation_failed: <msg>"; continue
      sign with KEEPER_SECRET; send; poll getTransaction
      if SUCCESS -> record attempt "ok" with tx_hash and amount_out from event/state
      if FAILED -> record "failed: <result code>"; continue
      if timeout -> record "pending" with tx_hash; next tick re-check before any resend
    catch err:
      record "error: <short message>"; continue
```

Rules:
- **One tx in flight per order.** Before sending, skip an order with a `pending` attempt younger than 60 s. On timeout, check the hash first.
- **Quote freshness:** fetch the quote, build and send within 10 seconds. Never reuse a quote across ticks.
- **Backoff:** a waiting attempt does not create a new attempt row more often than once per 60 seconds per order per reason.
- **Fees:** the keeper account (`KEEPER_SECRET`) pays. `scripts/demo` generates it and funds it through Friendbot. Keep at least 5 XLM in it; `doctor` checks.
- **Dry run:** `KEEPER_DRY_RUN=1` logs the plan and writes `pending`-style rows without sending.
- **Small orders:** `DEMO_MAX_ORDER_XLM` (default 1000 since 2026-12-29; was 20) is checked by the keeper and the UI. This is a soft guard; the contract hard cap is the user's slippage.
- **No secrets in logs.** Never print the secret or the signed XDR.

### 5.3 Index / refresh strategy

The source of truth is the chain. SQLite is a cache for fast UI reads. The keeper (and the API, on demand) refreshes each tracked vault:

1. Read `list_orders()` and `get_config()` from the vault (one simulation).
2. Read the vault's XLM and TUSDC balances (two simulations; batch in one if easy).
3. Upsert `vaults` and `orders`. Attempts come only from the keeper's own log.
4. Record `last_synced_at` and the current ledger.

Tracked vaults come from the `vaults` table. The web app adds a vault row after `factory.create_vault` confirms (or from the `vault_created` event once the event indexer exists — stretch).

No background event indexer in the MVP. Do not use RPC `queryEvents` in the critical path (it is beta).

### 5.4 API routes (Next.js)

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | Runs the same checks as `doctor` (short form) and returns JSON. |
| GET | `/api/state?owner=<G...>` | Returns the owner's vault, balances, orders and last 20 attempts. |
| GET | `/api/orders?vault=<C...>` | Orders for a vault, refreshed from chain. |
| GET | `/api/quote?token_in=&token_out=&amount=` | Debug: Reflector price + Aquarius quote + computed floor. |
| POST | `/api/keeper/tick` | Runs one keeper cycle now. Needs `x-demo-tick-token` matching `DEMO_TICK_TOKEN`; the dashboard gets it from same-origin `/api/demo-token`. Fails closed when the token is unset. |
| GET | `/api/prices` | Current oracle price + demo pool mid price. |

Keep API handlers thin: parse with zod, call SDK/keeper functions, return JSON. No business logic in route files.

### 5.5 Web app pages

| Route | Content |
|---|---|
| `/` | One-screen explanation, "Connect wallet", "Open app". Shows network badge (Testnet) and testnet-only warning. |
| `/app` | Owner dashboard: vault address (copy), balances, active orders with next run or trigger and a status chip, actions (pause/resume, cancel, withdraw), create-order panel, recent attempts table with tx links, "Run keeper now" button. |
| `/app/new` | Create order form (or a modal on `/app`): DCA / Limit sell / Stop-loss / Buy-the-dip. Shows the live price, the computed max slippage and the estimated first output. |

UI rules:
- Always show "Testnet — test funds only. TUSDC is a test token."
- Show prices as "0.1000 TUSDC per XLM".
- Show failure reasons in plain words ("waiting: oracle price is stale").
- No chart library. A single line of text for the price and target is enough.
- Read-only mode works with no wallet: open `/app?vault=<C...>` to view a vault.

### 5.6 SDK surface (`packages/sdk`)

```ts
// addresses.ts — network constants, loaded from deployments/testnet.json
// contracts.ts — typed clients: createVault, deposit, withdraw, createDca, createTrigger,
//                cancelOrder, setPaused, execute, getConfig, getOrder, listOrders
// quote.ts     — getAquariusQuote(tokenIn, tokenOut, amountIn, slippageBps)
// oracle.ts    — readOraclePrice(feed) -> { price7: bigint, updatedAt: number }
// math.ts      — computeOracleFloor(...), normalizePrice(raw, decimals)
// events.ts    — decodeVaultEvents(records)
// types.ts     — Order, OrderKind, TriggerDir, Attempt, Deployment
```

Rules:
- Amounts are `bigint` in raw units everywhere. No floating point for money.
- One function per contract call. Return the assembled transaction or the XDR; signing stays in the caller.
- The SDK must not read env secrets and must not open the DB.

---

## 6. Data models

### 6.1 SQLite (schema v1)

```sql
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
```

- Store amounts as decimal strings (SQLite integers are 64-bit; token amounts are `i128`).
- `kv` holds `last_tick_at`, `last_tick_error`, and migration marker `schema_version`.
- The DB is a cache. Deleting `data/autopilot.db` must not lose funds or chain state; it rebuilds from the chain.

### 6.2 `deployments/testnet.json`

```json
{
  "network": "testnet",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "rpcUrl": "https://soroban-testnet.stellar.org",
  "horizonUrl": "https://horizon-testnet.stellar.org",
  "factory": "C...",
  "router": "CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD",
  "oracle": "C...",
  "xlm": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  "quoteAsset": { "code": "TUSDC", "issuer": "G...", "sac": "C..." },
  "demoPool": "C...",
  "seed": { "xlm": "50000", "quote": "5000", "price": "0.10" },
  "deployedAtLedger": 0,
  "notes": "TUSDC is a test token with no value."
}
```

No secrets in this file. Keys for deploy live only in `.env`.

### 6.3 Environment variables (`.env.example`)

| Name | Used by | Secret? | Default |
|---|---|---|---|
| `STELLAR_NETWORK` | all | no | `testnet` |
| `RPC_URL` | keeper, web, scripts | no | `https://soroban-testnet.stellar.org` |
| `HORIZON_URL` | web, scripts | no | testnet Horizon |
| `AQUARIUS_API_URL` | keeper, sdk, scripts | no | `https://amm-api-testnet.aqua.network/api/external/v2` |
| `DEPLOY_SECRET` | scripts only | **yes** | — (testnet only) |
| `KEEPER_SECRET` | keeper | **yes** | — (testnet only) |
| `ADMIN_SECRET` | scripts (`seed-pool`, `move-price`) | **yes** | — (testnet only; can be `DEPLOY_SECRET`) |
| `KEEPER_INTERVAL_MS` | keeper | no | `15000` |
| `KEEPER_DRY_RUN` | keeper | no | `0` |
| `DEMO_MAX_ORDER_XLM` | keeper, web | no | `1000` (was `20`; raised 2026-12-29) |
| `DATA_DIR` | keeper, web | no | `./data` |
| `DEMO_TICK_TOKEN` | web | **yes (demo only)** | generated into `.env` by `npm run demo` |
| `SOROSWAP_API_KEY` | sdk (stretch) | **yes** | unset |

`scripts/demo` generates missing testnet keys and funds them through Friendbot. That is allowed on testnet only.

Web reads deployment addresses from `deployments/testnet.json` at build time (not from `NEXT_PUBLIC_*`). All values are public.

---

## 7. Flows

### 7.1 Deploy (once per reset)

```
npm run build:contracts          # stellar contract build
npm run deploy                   # deploy factory; create issuer + TUSDC SAC; write deployments/testnet.json
npm run seed                     # create XLM/TUSDC pool; seed 50,000 XLM + 5,000 TUSDC; mint demo funds
npm run doctor                   # verify everything; exit 0
```

- `deploy` needs `DEPLOY_SECRET` (or generates and funds one with Friendbot, storing it in `.env` for testnet only).
- `seed` is idempotent: if the pool exists with enough reserves, it tops up only when needed.
- All scripts print a short summary and write evidence lines to `docs/evidence.md` (append-only).

### 7.2 Create vault

1. Web connects a wallet (testnet). The wallet address is `owner`.
2. Web calls `factory.create_vault(owner, ...addresses from deployment...)`.
3. Web reads the `vault_created` event from the transaction result (or the factory's `vault_of(owner)` view if added) and inserts a row in `vaults`.
4. Web opens `/app`.

### 7.3 Create order

1. Web builds `vault.create_dca(...)` or `vault.create_trigger(...)` via the SDK.
2. User signs and submits. A success links to the tx and refreshes state.
3. Keeper picks it up from SQLite after the next sync.

### 7.4 Execute (DCA)

```
keeper tick → order due? → Reflector fresh? → Aquarius quote small size → min_out = max(quote, floor)
→ simulate → sign → send → vault re-checks all → router swap → balance delta ≥ min_out
→ order.next_run_at += interval → emit order_executed → keeper stores attempt ok
```

### 7.5 Execute (trigger)

Same as 7.4, except: the oracle price must cross the target, the order is one-shot, and after the fill it is `Completed`.

### 7.6 Cancel or withdraw

Owner calls `cancel_order(id)` (sets `Cancelled`) or `withdraw(asset, amount)`. If an execution tx for that order lands in the same ledger window, one of the two transactions fails cleanly. No partial state.

---

## 8. Testnet liquidity design

### 8.1 Measured findings (December 21, 2026)

| Venue | What we saw | Decision |
|---|---|---|
| Aquarius testnet API | 697 pools; `find-path` works with no key. XLM → test USDC: 1 → 1.5662; 5 → 7.8165; 50 → 76.5754; 100 → 150.218; 500 → 634.32 (USDC per XLM: 1.566 → 1.269; ~19% hit at 500 XLM). | **Use Aquarius.** Small orders only on public pools. |
| Aquarius testnet reverse | Test USDC → XLM gave nonsense (1, 10, 50 USDC → 255, 1,684, 4,109 XLM). Multi-hop routes via test-only tokens. | Do not rely on public test pools as a price source. |
| Soroswap testnet API | Works, but requires a free `sk_` key. | Stretch fallback only. |
| Classic SDEX testnet | XLM/test-USDC book: bids near 0.13, asks near 3.33. | **Never use SDEX on testnet.** |

### 8.2 Design responses

1. **Hero demo = DCA.** A timer and a fixed amount do not depend on the price being sane.
2. **Triggers read Reflector**, not pool prices. Targets are near the live testnet price. The pool only executes.
3. **Seeded demo pool (TUSDC/XLM).** `seed` issues TUSDC (7 decimals, our issuer) and creates a pool with 50,000 XLM + 5,000 TUSDC → 0.10 TUSDC per XLM. Routing stays inside our pool because TUSDC exists nowhere else.
   - Why TUSDC: it avoids the polluted multi-hop routes and odd prices of public test pools, and gives deterministic quotes.
   - Honest label: TUSDC is a test token. The quote asset is a config value; mainnet would use real USDC.
4. **Order size 5–20 XLM.** On the seeded pool the price impact is under 0.1%. On public pools the measured hit is under 2% at 50 XLM. The UI and keeper warn above the soft cap; the contract enforces the 2% max.
5. **On-chain slippage guard.** `min_out >= oracle_floor`; keeper also refuses if the quote is worse than the floor ("price off market"). Bad pools cannot fill.
6. **No route / stale feed = waiting.** Orders wait; no money moves; the UI shows why. The keeper retries with backoff.
7. **Reset-safe scripts.** Testnet is wiped 2–4 times a year. `deploy` + `seed` rebuild everything; `doctor` proves health. Run both before submitting. Evidence is re-recorded after any reset.
8. **`move-price` demo helper.** A tiny swap in our seeded pool moves the price to the stop-loss or limit target. It makes the trigger demo deterministic and takes seconds.

### 8.3 What we tell judges

Put the measured table in the README. State: testnet public pools are thin and mispriced; we use a seeded test pool and small orders; mainnet depth comes from Aquarius, Soroswap, Curve and the Stellar order book.

---

## 9. Failure handling

| Failure | Where handled | Result |
|---|---|---|
| Oracle stale / in the future | Vault + keeper | Revert / waiting; no fill |
| No Aquarius route | Keeper | waiting `no_route` |
| Quote worse than the oracle floor | Keeper | waiting `price_off_market` |
| `min_out` below floor | Vault | Revert `SlippageTooHigh` |
| Router returns less than `min_out` | Vault (balance delta) | Revert `RouterResultBelowMin` |
| Insufficient vault balance | Vault | Revert `InsufficientBalance`; UI shows "add funds" |
| RPC or simulation error | Keeper | Record `waiting`/`error`; retry next tick; max 3 retries per send |
| Send timeout | Keeper | Record `pending` with hash; check the hash before any resend |
| Duplicate keeper | Vault (state) | Second tx fails cleanly |
| Testnet reset | Scripts | `deploy` + `seed` + `doctor`; re-record evidence |
| DB lost | Rebuild | Refresh from chain; attempts history is lost (acceptable; note in README) |

---

## 10. Testing strategy

### 10.1 Contract tests (required, `cargo test`)

Use `soroban-sdk` testutils with two small mock contracts: `MockOracle` (set price + timestamp) and `MockRouter` (configurable output, pulls `token_in` and pays `token_out`; can return less to test the guard).

Must-have cases:
1. Constructor stores config; bad slippage rejected.
2. Deposit and withdraw; non-owner withdraw fails.
3. DCA validation: bad asset, zero amount, budget < amount, interval < 60, slippage > cap.
4. DCA timing: not due fails; due succeeds; next run advances; completes at budget end.
5. Trigger above/below: wrong side fails; right side succeeds; expired fails.
6. Stale oracle fails; future oracle fails.
7. `execute` with `min_out < oracle_floor` fails; `min_out >= floor` passes.
8. Router returns below `min_out` → whole tx reverts, balances unchanged, order unchanged.
9. Pause blocks execute; resume brings it back.
10. Cancel blocks execute.
11. Second execute of a trigger fails; second DCA before the next interval fails.
12. Any caller (not the owner, not the keeper) can execute; a caller cannot change the recipient.
13. Insufficient balance fails with no state change.
14. Buy-the-dip side (quote asset in, XLM out) uses the inverted floor math correctly.

### 10.2 SDK and keeper unit tests (`vitest`)

- Floor math (sell XLM and buy XLM; rounding down; cap 200 bps).
- Price normalization from oracle decimals to 7.
- Trigger evaluation (above/below, stale, expired).
- Aquarius quote parsing: `success: false`, missing fields, `amount_with_fee`.
- `min_out = max(quote, floor)` and the skip decision when `min_out > expected`.
- Retry/backoff: no new attempt within 60 s; pending tx not resent before hash check.

### 10.3 Testnet integration (`scripts/e2e.ts`)

On testnet, from a fresh key:
1. Create vault; deposit 100 XLM + 50 TUSDC.
2. Create a 2-minute DCA (10 TUSDC → XLM). Run keeper tick; assert tx SUCCESS, balance changed, `next_run_at` advanced.
3. Create a limit sell with a target at or below the current seeded price; run tick; assert fill and `Completed`.
4. Create a stop-loss; run `move-price` down; run tick; assert fill and `Completed`.
5. Create an order, cancel it, withdraw; assert balances.
6. Print every tx hash and append to `docs/evidence.md`.

`e2e.ts` is the release gate. If it passes twice in a row, the MVP is ready to submit.

---

## 11. Deployment and operations

### 11.1 Scripts (root `package.json`)

| Script | What it does |
|---|---|
| `npm run build` | Build SDK, web, and contracts |
| `npm run build:contracts` | `stellar contract build` in `contracts/` |
| `npm test` | Vitest for SDK + keeper; `cargo test` in `contracts/` |
| `npm run deploy` | Deploy factory + TUSDC SAC; write `deployments/testnet.json` |
| `npm run seed` | Create/seed pool + demo accounts (idempotent) |
| `npm run doctor` | Health checks; exit 1 on failure |
| `npm run keeper` | Run the keeper loop alone |
| `npm run dev` | Run the web app alone (port 3000) |
| `npm run demo` | Start web + keeper together for judges |
| `npm run e2e` | Full testnet integration test |
| `npm run move-price -- --to 0.095` | Move the seeded pool price down/up |

### 11.2 `doctor` checks

1. `deployments/testnet.json` exists and has all addresses.
2. RPC and Horizon reachable; network passphrase is testnet.
3. Factory and vault contracts exist on chain (read factory config).
4. Reflector feed returns a fresh price and the decimals match the expected normalization.
5. Demo pool exists; Aquarius quote for 10 XLM is `success` and has < 2% slippage.
6. Keeper account exists, is funded (≥ 5 XLM), and is not the deployer key.
7. DB writable.
8. `KEEPER_SECRET` present and matches a funded account.
Output: a table with pass/fail per check.

### 11.3 Evidence and submission

- `docs/evidence.md`: date, ledger, tx hash, link, what it proves. Append from `e2e.ts`, `deploy`, `seed`.
- `docs/testnet-liquidity.md`: the measured table + the seeded pool parameters.
- README sections: What, Who, How it works, How to run, Evidence (contract IDs + tx links), Testnet limits, What is mocked, Stretch status, License (MIT).

---

## 12. What we deliberately do not use

- No SDEX on testnet. No mainnet. No Soroswap in the MVP.
- No event indexer via `queryEvents` in the MVP.
- No passkey requirement. The MVP works with any testnet wallet.
- No delegated auth in the MVP (stretch only, §14).
- No confidential tokens, ZK, cross-chain, MPP, x402, post-quantum.
- No token, fee, points, or external database.

---

## 13. Performance and limits

- Keeper tick caps work at 10 orders per tick. More orders wait for later ticks.
- One simulation per order per tick; no retry loops inside a tick.
- Soft caps: `DEMO_MAX_ORDER_XLM` default 1000 XLM (was 20); early TUSDC pool seed was 50k XLM / 5k TUSDC. These are demo settings, not product limits.
- The web app reads only SQLite (instant). On-chain refresh happens in the keeper or on demand.

---

## 14. Stretch: delegated auth (CAP-71) — design sketch only

**Goal:** prove that the same rules can run from the user's own smart account, using Protocol 27 delegation. Build only after the MVP is submitted-ready.

1. **Smart account:** a `ModularAccount` (from the `soroban-examples` delegate-auth example, or OpenZeppelin's account) with a passkey signer from Smart Account Kit. The smart account becomes the vault owner and holds the funds.
2. **`PolicyDelegate` contract:** registered as an allowed delegate on the smart account. Its `__check_auth` receives the auth contexts. It checks:
   - each context targets the fixed router with the allowed pair;
   - the total amount stays within the active order's remaining budget and period;
   - the trigger/due condition holds against Reflector;
   - `min_out` is at least the oracle floor;
   - an order exists and is active for this account.
   If all pass, it returns `Ok(())`. The keeper sends the transaction with `buildWithDelegatesEntry` + `authorizeEntry(..., policyAddress)`. A policy contract as a delegate is supported (see the Stellar delegate-auth doc).
3. **Scope for the stretch demo:** one DCA execution from a passkey smart account, with a test that a wrong amount or wrong router is rejected.
4. **Do not** migrate the MVP vault to this model. It is an extra demo path.

If short on time: put this in the README as "designed, not built" and do not claim it works.

---

## 15. Open questions and day-1 spikes (do these first)

| # | Question | Spike | Fallback if it fails |
|---|---|---|---|
| S1 | Exact Aquarius router function and args to swap with a `swap_chain_xdr`, from a contract `sender` | Deploy a tiny test contract on testnet that calls the router with a 5 XLM quote; assert balance delta | Use Soroswap aggregator's contract execution path (free API key) |
| S2 | Can we create a pool and add liquidity on Aquarius testnet from scripts? | Call the router's pool-create/deposit functions; confirm pool address; check quotes for XLM/TUSDC | Use Aquarius test USDC/XLM public pool `CD3LFMM...` with direct-pool swaps and 5–20 XLM size |
| S3 | Reflector testnet feed: address, asset key format, decimals, freshness | Read the feed via RPC; compare with a known price; confirm normalization to 7 decimals | Use a fallback oracle contract only if Reflector is broken; document it |
| S4 | Aquarius `find-path` response fields and `swap_chain_xdr` for a contract sender | Full quote → `execute` dry run in simulation | Soroswap quote with key |
| S5 | TUSDC as a Stellar Asset Contract (issuer account + SAC deploy + mint) | Deploy and mint; check decimals = 7 | Use existing test dollar from Aquarius issuer (and handle route pollution) |
| S6 | Soroban storage TTL needed for orders/config | Extend TTL on write; check an order is readable after a simulated wait (or docs value) | Bump TTL to the network max allowed per write |

Timebox: S1–S4 on day 1. If S1 **and** S4 both fail, stop and re-scope before building the execute path.

---

## 16. Document map

- `PRD.md` — what, who, scope, requirements, timeline.
- `ARCHITECTURE.md` — this file.
- `README.md` — current testnet release, run steps, proof links and honest limits.
- `docs/evidence.md` — append-only proof log.

---

## 17. Update 2026-12-29: oracle aggregator, new factory, persistent volume, soft cap

1. **Oracle aggregator (`contracts/oracle`, crate `autopilot-oracle`).** The factory pins one oracle address (`CC6FHHC44B7YJWNWVJHJYZ7FNOK2WJMHS6BGB75IQBZ3TEKAJ34J4AIW`), which is the aggregator contract. Vault and factory Rust code did not change. The aggregator reads two sources:
   - Primary: Reflector SEP-40 external feed `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`, decimals 14, normalized to 7 (`price7 = raw * 10^7 / 10^14`). Max age 300 s. Future tolerance 30 s.
   - Fallback: Chainlink Data Feeds testnet proxy `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4`, XLM/USD `data_id` `017be2f55a000332000000000000000000000000000000000000000000000000`, read via `latest_round(data_id, 8)` (8 is the feed's minimum `decimals`; 7 returns contract error #51 `InvalidDecimals`) and divided by 10 to 7 decimals. Max age 21,600 s (6 h). Future tolerance 30 s.
   - Rules: primary wins when fresh. If only the fallback is fresh, the aggregator returns its price with timestamp = current ledger time (the vault's 300 s check then passes; the aggregator itself enforces the 6 h source age). If both are fresh, they must agree within 500 bps (5%), else the aggregator returns `None` (fail closed). If neither is fresh, it returns `None` -> `stale_oracle`. The SDK future tolerance is 30 s; the vault keeps its own 60 s future check and 300 s max age.
   - Measured testnet behavior: Reflector updates about every 5 minutes (timestamps at :00 of 5-minute marks). Chainlink testnet XLM/USD updates on 0.5% deviation or every 24 h; observed round 4844 at 1798524119 (~06:01:59 UTC), about 2 h 50 min after round 4843. So on testnet the Chainlink feed can be hours old and still inside the 6 h fallback bound.
   - Unit tests: 19 oracle + 4 factory + 20 vault = 43 Rust tests pass (`cd contracts && cargo test --workspace`).
2. **Deployments.** New factory `CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE` (deploy tx `447093e7b7ace563acee9ecff73968c5e6fcb90203b9a91b2b303ae80b9ba00d`, ledger 6500147). Oracle aggregator deploy tx `dfc349c1f5ac233a6b37dda8b656a2d7b8523a3995a7340e82e3b9784c26a61b`; wasm upload tx `50e4f2ceb9a241625327a698b9df3fc136d5b63022e60eb1b8b2ad82e0c35cc6`, wasm hash `33f753c9e18e9b5a40b1fa1590eebf51f1021a6995c0c8d84bb44b55fba1c942`. The factory pins the aggregator; the demo pool `CCY6DRXAKQULTNHQNNABG4A7Y6XQRK5KJM6OCY5YVCNIQIP5XLJZZPOF` and router are unchanged. `scripts/verify.ts` now checks 8 contracts (factory, oracle aggregator, Reflector, Chainlink proxy, router, XLM SAC, USDC SAC, demo pool) and `scripts/doctor.ts` adds an "oracle sources" check.
3. **Fresh demo vault.** `CCPRLNVCSEPCJFBHB3DZD4INQZWBQJ7FLA5HAHFFLUCKYPU3JCTCWOP4` (owner `GAXGVJA4ERICWBE3IYX2WNQ2LYQGT3NI3O4LHEH2KUI63WZ7Y23GLIDI`): deposited 120 XLM + 50 testnet USDC; active DCA sell 5 XLM -> testnet USDC every 300 s, budget 80 XLM; active limit sell trigger 5 XLM -> testnet USDC at price7 >= 1255566. Tx hashes and ledgers are in `docs/evidence.md` (ledgers 6500271-6500275). Old vaults `CDGZLSRD…ZG2J`, `CD5LPA2J…QPK` and the drained/partial e2e vaults stay in the evidence log as history only.
4. **Persistent SQLite on Railway.** Volumes `web-volume` (`40bbd41c-9b34-4a89-8d71-568516bd320d`) and `keeper-volume` (`01288ee4-faed-41ab-8688-c03fa7102542`) mount at `/data`; both services set `DATA_DIR=/data`, so waiting and failed rows survive redeploys. Each service keeps its own SQLite file (they do not share one database).
5. **Soft cap raised.** Default `DEMO_MAX_ORDER_XLM` is 1000 XLM (was 20) in `apps/keeper/src/env.ts`, `apps/web/lib/server.ts`, `.env.example`; both Railway services set `DEMO_MAX_ORDER_XLM=1000`. The guard is still a soft keeper guard, not a contract limit.
6. **e2e on the new factory.** `scripts/e2e.ts` uses the 200 bps slip cap for buy-direction demo orders (DCA buy and buy-the-dip) because the demo pool can sit near the oracle floor after buys, and a 30 USDC DCA budget so the order stays active if the local e2e keeper and the public Railway keeper race on the same vault. It does not weaken any contract check: every fill still passes the on-chain oracle floor and `min_out`. Full pass details and tx hashes are in `docs/evidence.md`.
7. **e2e cancel flake fixed (supersedes the 30 USDC budget note in item 6).** The DCA fill order now has a 10 USDC budget (10 USDC per run, so exactly one run) and the test asserts the strict result: `remaining_in = 0` and status `completed` after one fill. The public Railway keeper cannot fill a second run because the order is `Completed` on chain after the first. Cancel is tested on a separate DCA sell order (5 XLM -> testnet USDC, every 3600 s, budget 5 XLM) whose first run is an hour away, so no keeper can fill or complete it before the owner cancels. This changes only the test script; vault and factory rules are unchanged. `README.md` and the new `docs/evidence.md` section record the run.
8. **Keeper history sync re-scan (2026-12-29).** `syncVaultHistory` in `apps/keeper/src/history.ts` now starts each scan `RESCAN_OVERLAP_LEDGERS = 120` ledgers behind the stored `history_ledger:<vault>` cursor, not at cursor + 1. Reason: the RPC can return a ledger's events only after a later tick has already scanned it, so the cursor could move past a fill and the `ok` attempt stayed missing (seen in e2e: trigger #3 fill at ledger 6500824 was not returned when the local cursor scanned past it). Re-scanned fills are skipped by tx hash (`hasOkAttempt`), so there are no duplicates. The cold-start path and all contract code are unchanged. Unit test: `apps/keeper/src/__tests__/history.test.ts` "finds a fill the RPC returns after the cursor passed its ledger, once". Full e2e pass after the fix: vault `CANKRKENQ2GBQCCXOEQW3FFI6JNHATV24RPR5H5OAIF5LFGTKVIE3DGZ`, `E2E PASS`, rows in `docs/evidence.md`.
