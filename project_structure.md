# Autopilot — Project Structure

**Status:** Target layout for day 1. Create folders only when work starts in them.
**Rule:** follow this tree. If a change needs a new folder or a new top-level tool, ask the human first.

---

## 1. Repository tree

```
autopilot/
├── AGENTS.md                      # working agreement for coding agents (source of truth)
├── CLAUDE.md                      # same agreement for Claude Code (kept in sync)
├── PRD.md                         # product requirements
├── ARCHITECTURE.md                # full architecture
├── ARCHITECTURE_ESSENTIALS.md     # short outline agents read first
├── project_structure.md           # this file
├── README.md                      # judge-facing: what, who, how to run, evidence, limits
├── LICENSE                        # MIT
├── package.json                   # npm workspaces + root scripts
├── package-lock.json
├── .env.example                   # names + safe defaults, no secrets
├── .gitignore                     # .env, data/, target/, node_modules/, .next/, out/
│
├── contracts/                     # Rust workspace (Cargo)
│   ├── Cargo.toml                 # workspace members: factory, vault
│   ├── Cargo.lock
│   ├── rust-toolchain.toml        # pin the toolchain used locally
│   ├── vault/
│   │   ├── Cargo.toml             # name = "autopilot-vault", soroban-sdk 30.0.0
│   │   └── src/
│   │       ├── lib.rs             # contract entry points
│   │       ├── types.rs           # Config, Order, Kind, TriggerDir, Status, DataKey
│   │       ├── errors.rs          # Error enum (#[contracterror])
│   │       ├── oracle.rs          # Reflector read + normalization to 7 decimals
│   │       ├── math.rs            # floor math, checked helpers
│   │       └── test.rs            # unit tests + MockOracle + MockRouter
│   └── factory/
│       ├── Cargo.toml             # name = "autopilot-factory"
│       └── src/
│           ├── lib.rs             # create_vault + vault_created event
│           └── test.rs
│
├── packages/
│   └── sdk/                       # @autopilot/sdk (TypeScript, no UI, no DB, no secrets)
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts
│           ├── addresses.ts       # loads deployments/testnet.json
│           ├── contracts.ts       # typed wrappers for factory + vault calls
│           ├── quote.ts           # Aquarius find-path client
│           ├── oracle.ts          # Reflector read + normalize
│           ├── math.ts            # computeOracleFloor, rounding
│           ├── events.ts          # decode vault/factory events
│           ├── types.ts
│           └── __tests__/         # vitest
│
├── apps/
│   ├── keeper/                    # Node worker (tsx)
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── index.ts           # entry: loop + graceful stop
│   │       ├── loop.ts            # tick(): pick candidates, execute, record
│   │       ├── decide.ts          # pure decisions: due, trigger, min_out, skip reasons
│   │       ├── chain.ts           # simulate/sign/send/poll, balance delta
│   │       ├── db.ts              # SQLite schema + queries (better-sqlite3)
│   │       ├── sync.ts            # refresh vaults/orders/balances from chain
│   │       ├── env.ts             # zod-validated env
│   │       └── __tests__/         # vitest for decide.ts + backoff
│   │
│   └── web/                       # Next.js App Router
│       ├── package.json
│       ├── next.config.ts
│       ├── tsconfig.json
│       ├── tailwind.config.ts
│       ├── postcss.config.mjs
│       ├── app/
│       │   ├── layout.tsx
│       │   ├── page.tsx           # landing + connect wallet
│       │   ├── globals.css
│       │   ├── app/
│       │   │   ├── page.tsx       # dashboard (also /app?vault=C... read-only)
│       │   │   └── new/page.tsx   # create order
│       │   └── api/
│       │       ├── health/route.ts
│       │       ├── state/route.ts
│       │       ├── orders/route.ts
│       │       ├── quote/route.ts
│       │       ├── prices/route.ts
│       │       └── keeper/tick/route.ts
│       ├── components/
│       │   ├── ConnectWallet.tsx
│       │   ├── VaultCard.tsx
│       │   ├── OrderList.tsx
│       │   ├── OrderForm.tsx
│       │   ├── AttemptsTable.tsx
│       │   └── NetworkBadge.tsx
│       ├── lib/
│       │   ├── wallet.ts          # Stellar Wallets Kit setup
│       │   ├── db.ts              # opens ../../data/autopilot.db (read/write)
│       │   ├── api.ts             # fetch helpers
│       │   └── format.ts          # units, prices, time
│       └── public/
│
├── scripts/
│   ├── deploy.ts                  # deploy factory + TUSDC SAC; write deployments/testnet.json
│   ├── seed-pool.ts               # create/seed XLM/TUSDC pool; fund demo accounts
│   ├── doctor.ts                  # health checks; exit 1 on failure
│   ├── e2e.ts                     # full testnet flow; appends evidence
│   ├── move-price.ts              # small swap in demo pool to move price
│   └── demo.ts                    # start web + keeper together (or use root package script)
│
├── netlify/
│   └── functions/
│       └── keeper-tick.mts        # Netlify scheduled function: public-host keeper tick every minute
│
├── deployments/
│   └── testnet.json               # public addresses only; regenerated after a reset
│
├── docs/
│   ├── evidence.md                # dated tx hashes + links + what each proves
│   ├── testnet-liquidity.md       # measured quotes, seeded pool settings, reset steps
│   └── spikes.md                  # day-1 spike results (S1–S6), commands, findings
│
├── data/                          # gitignored
│   └── autopilot.db               # SQLite cache (vaults, orders, attempts, prices, kv)
│
└── tests/
    └── e2e/                       # optional Playwright UI flow (only if time allows)
```

---

## 2. Ownership by folder

| Folder | Owns | Must not contain |
|---|---|---|
| `contracts/vault` | All order rules, funds, swap call, events | UI text, off-chain URLs, secrets |
| `contracts/factory` | Vault deployment + event | Order logic |
| `packages/sdk` | Contract calls, quote, oracle decode, math, types | DB access, React, secrets, network writes |
| `apps/keeper` | Scheduling, decisions, tx send, SQLite | Rule enforcement (the vault does that) |
| `apps/web` | UI + API routes + wallet connect | Business rules that the chain must enforce |
| `scripts` | Deploy, seed, doctor, e2e, demo helpers | App logic that belongs in SDK/keeper |
| `deployments` | Public addresses + demo settings | Any key or secret |
| `docs` | Evidence, measured liquidity, spike notes | Claims that are not proven |

---

## 3. Dependency direction

```
contracts (no TS deps)
packages/sdk  ──> deployments/testnet.json
apps/keeper   ──> packages/sdk, SQLite
apps/web      ──> packages/sdk, SQLite (server side only), Stellar Wallets Kit
scripts       ──> packages/sdk, deployments, docs/evidence.md
```

- No circular imports between apps. Shared logic goes in `packages/sdk` (chain/math) or `apps/keeper/src/decide.ts` (pure decisions).
- The web app imports keeper's DB module only through a small server-side helper. It does not import the keeper loop.
- Keep `decide.ts` pure (no I/O) so it is easy to test.

---

## 4. Naming and conventions

### Files
- TypeScript: `kebab-case.ts` for modules with exports in `snake_case`? No: use `camelCase` for functions and variables, `PascalCase` for types/components. Files: `kebab-case.ts` except React components (`PascalCase.tsx`).
- Rust: `snake_case` functions, `PascalCase` types.
- SQL tables: plural `snake_case` (`vaults`, `orders`, `attempts`, `prices`, `kv`).

### Money and time
- Amounts: `bigint` in raw units (7 decimals) in TS; `i128` in Rust. Store as decimal strings in SQLite.
- Prices: raw units with 7 decimals. Name them `price7` when normalized.
- Time: unix seconds (`number` in TS, `u64` in Rust) for order logic.

### Errors
- Rust returns `Result<T, Error>` with the `Error` enum. No `panic!` for user input.
- Keeper reasons are short stable strings: `stale_oracle`, `no_route`, `price_off_market`, `expired`, `insufficient_balance`, `simulation_failed`, `send_failed`, `rpc_error`, `pending_timeout`.

### Commits (if the human uses git)
- Small commits, one concern each. Message: `area: what changed` (e.g., `vault: add DCA create + timing tests`).
- Never commit `.env`, keys, `data/`, `target/`, `.next/`, `node_modules/`.

---

## 5. Root scripts (target `package.json`)

| Script | Runs |
|---|---|
| `build:contracts` | `cd contracts && stellar contract build` |
| `test:contracts` | `cd contracts && cargo test --workspace` |
| `test` | vitest (sdk + keeper) + contract tests |
| `build` | `npm run build -w @autopilot/sdk && npm run build -w web` |
| `deploy` | `tsx scripts/deploy.ts` |
| `seed` | `tsx scripts/seed-pool.ts` |
| `doctor` | `tsx scripts/doctor.ts` |
| `keeper` | `tsx apps/keeper/src/index.ts` |
| `dev` | `npm run dev -w web` |
| `demo` | start web + keeper together (single command for judges) |
| `e2e` | `tsx scripts/e2e.ts` |
| `move-price` | `tsx scripts/move-price.ts` |

Workspaces: `packages/*`, `apps/*`. Node engines: `>=22.12`.

---

## 6. Build order (matches AGENTS.md)

1. `docs/spikes.md` + day-1 spikes (S1–S4). Create `contracts/` skeleton only after S1 direction is clear.
2. `contracts/vault` + `contracts/factory` + unit tests.
3. Execute path + tests.
4. `apps/keeper` + SQLite + `packages/sdk` (quote/oracle/math first).
5. `apps/web`.
6. `scripts/` + `npm run demo` + README.
7. Rehearse twice, fill `docs/evidence.md`, submit.

Each step ends with a green check before the next starts.

---

## 7. What must not be created

- No `frontend/` + `backend/` split. Use `apps/web` (API routes live in Next.js).
- No Postgres, Redis, Docker, queues, or cloud functions. SQLite + one Node process is enough. Exception: `netlify/functions/keeper-tick.mts`, the single Netlify scheduled function that runs the public host's keeper tick (user request, 2026-12-26).
- No extra contracts folder for stretch work until the MVP passes.
- No test frameworks other than `cargo test`, `vitest` (and Playwright only if time allows).
- No generated bindings packages outside `packages/sdk`.
