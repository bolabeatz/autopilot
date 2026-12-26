# CLAUDE.md — Agent instructions (Claude Code)

> This file mirrors `AGENTS.md`. Keep both in sync. If they differ, `AGENTS.md` is the source of truth.
> Read `ARCHITECTURE_ESSENTIALS.md` first, then use this file while working.

## Project

**Autopilot** — set-and-forget orders on Stellar: weekly buy (DCA), limit sell, stop-loss, buy-the-dip.
For XLM holders, USDC earners and small treasuries.
Event: **Stellar Hacks: Full Orbit**. **Deadline: Dec 29, 2026, 20:00 UTC.** Today: Dec 21, 2026.
Target score: ~90/100 (Working 26, Innovation 23, Market fit 23, Code 18–19). Ties go to Working product. Only work in the submission period counts. Unverifiable claims count as not done.

## Read before editing

1. `ARCHITECTURE_ESSENTIALS.md` (short outline)
2. `PRD.md` (scope, acceptance criteria, timeline)
3. `project_structure.md` (where files go)
4. `ARCHITECTURE.md` (section for your task)
5. `docs/spikes.md`, `docs/evidence.md` (what is already proven on testnet)

## Architecture in five lines

- Per-user Rust `vault` contract (funds + orders + rules), deployed by a `factory`.
- Open `keeper` calls `vault.execute(order_id, min_out, swap_chain_xdr)`. No auth. The vault enforces all rules.
- One pair: XLM + `quote_asset` (TUSDC on testnet). Venue: Aquarius testnet router. Oracle: Reflector. **No SDEX on testnet.**
- Next.js app + TypeScript SDK + SQLite cache (`data/autopilot.db`). Addresses in `deployments/testnet.json`.
- Stretch only after MVP is green: passkeys, delegated auth (CAP-71), Soroswap fallback, event indexer.

## Commands (create these in build step 1)

```bash
npm run build:contracts     # stellar contract build
npm test                    # vitest + cargo test
npm run deploy              # contracts + TUSDC; writes deployments/testnet.json
npm run seed                # seed XLM/TUSDC demo pool + fund accounts
npm run doctor              # health checks; exit 1 on failure
npm run demo                # web + keeper (judges' one command)
npm run e2e                 # full testnet flow + docs/evidence.md
npm run move-price -- --to 0.095
```

Run the smallest check that covers a change. Contract change → `cd contracts && cargo test --workspace`. SDK/keeper logic → `npx vitest run <file>`. Web → `npm run build -w web`. Run `npm run e2e` only when a flow is complete and before calling the MVP done.

## Hard rules

1. **The vault enforces the rule; never trust the keeper or the caller.**
   `execute` accepts only `order_id`, `min_out`, `swap_chain_xdr`. It never takes a recipient, router, token or amount from the caller.
2. **Fail closed.** Any failed check reverts the whole tx. No partial fill.
3. **MVP first.** No stretch work until every MVP acceptance criterion passes and `scripts/e2e.ts` passes twice.
4. **Testnet only.** No mainnet, no real funds. Testnet keys live only in `.env` (gitignored).
5. **Be honest.** No mock called real. No "audited", "mainnet-ready", "private", "post-quantum", "cross-chain". Always label TUSDC as a test token.
6. **No secrets** in git, docs, logs or errors. Never print `KEEPER_SECRET`, `DEPLOY_SECRET`, `ADMIN_SECRET`, or signed XDR.
7. **Follow `project_structure.md`.** Ask before a new dependency, folder, service or top-level tool.
8. **Do not weaken, skip, or mock around a failing check.** Fix the cause or ask.

## Fixed numbers

- Slippage: default 100 bps, hard cap **200 bps**.
- DCA minimum interval: **60 s**. First run at `created_at + interval`.
- Oracle max age: **300 s**; reject future timestamps beyond 60 s.
- Min order: 1 unit (10^7 raw). Demo orders: **5–20 XLM**.
- Prices: quote per 1 XLM, **7 decimals** (`price7`).
- Demo pool: XLM/TUSDC, 50,000 XLM + 5,000 TUSDC → **0.10 TUSDC per XLM**.
- Versions: `soroban-sdk = 30.0.0`, Stellar CLI `30.0.1`, `@stellar/stellar-sdk = 17.4.0`, Node `22.12+`. Do not upgrade.

## Contract rules (Rust)

- Assets: only XLM + `quote_asset`; else `UnsupportedAsset`.
- Owner only: `deposit`, `withdraw` (to owner only), `create_dca`, `create_trigger`, `cancel_order`, `set_paused`, `set_max_slippage`. Use `owner.require_auth()`.
- `execute` has no auth by design. Fixed router in config. Withdrawals go only to the owner.
- Floor math:
  - sell XLM: `amount_in * price7 / 1e7 * (10_000 - bps) / 10_000`
  - buy XLM: `amount_in * 1e7 / price7 * (10_000 - bps) / 10_000`
  - round **down**; require `min_out >= floor`.
- Require received tokens (balance delta of `token_out`) `>= min_out`.
- DCA update: `next_run_at += interval`, `remaining_in -= amount_in`; Completed when `remaining_in < amount_in`.
- Trigger: one-shot; Completed after fill; expired fails.
- `checked_mul` / `checked_div`; `Error` enum; no `panic!` on user input. Extend TTL on writes and `execute`.
- Tests: `MockOracle` + `MockRouter`; router-short test must prove balances and order unchanged after revert.
- **Do not write the real router call in `execute` until day-1 spike S1 is recorded in `docs/spikes.md`** (function name + args are unknown until then).

## Keeper rules

- Pure decisions in `decide.ts` (unit-tested). I/O in `loop.ts` / `chain.ts`.
- Tick: refresh vaults → ≤ 10 candidates → oracle → trigger → fresh quote (≤ 10 s) → `min_out = max(quote_min_out, floor)` → simulate → sign → send → poll → record.
- If `min_out > expected_out`: `waiting: price_off_market`, no tx.
- Reasons: `stale_oracle`, `no_route`, `price_off_market`, `expired`, `insufficient_balance`, `simulation_failed`, `send_failed`, `rpc_error`, `pending_timeout`.
- No new attempt row for the same order + reason within 60 s. Do not resend while a `pending` hash is younger than 60 s; check the hash first.
- `KEEPER_DRY_RUN=1` sends nothing. Keeper pays fees, holds no user funds.

## Testnet liquidity rules

- Public test pools are thin and mispriced. Never use pool price as the trigger source. Triggers read Reflector.
- DCA (timer, fixed amount) is the hero demo.
- Demo pool is the team-seeded XLM/TUSDC pool. `seed-pool.ts` recreates it after a reset; `doctor.ts` proves health; `move-price.ts` moves it for stop-loss/limit demos.
- Never route on SDEX testnet. If a pool quote is worse than the oracle floor, waiting is correct.

## Web / SDK rules

- Every money screen shows: "Testnet — test funds only. TUSDC is a test token."
- Prices read as `0.1000 TUSDC per XLM`. Waiting reasons in plain words. Read-only mode: `/app?vault=<C...>`.
- API routes are thin: zod → SDK/keeper/lib → JSON.
- SDK: `bigint` raw units; no floats for money; no secrets; no DB; caller signs. Refresh from chain after each tx; SQLite is only a cache.

## Build order (with gates)

0. Read docs.
1. **Day-1 spikes S1–S6** (`ARCHITECTURE.md` §15), timebox 1 day. Gate: S1 (router call from a contract) and S4 (quote fields) proven on testnet. **If both fail, stop and ask the human.**
2. Vault + factory core + tests. Gate: `cargo test` covers auth, validation, timing, triggers.
3. Execute path + tests. Gate: floor, below-floor reject, router-short revert, double execute; real testnet fill.
4. SDK + keeper + SQLite. Gate: keeper fills a due DCA with no manual call.
5. Web. Gate: full browser flow on testnet.
6. Scripts + `npm run demo` + README skeleton. Gate: fresh clone → `npm run demo`.
7. Two rehearsals + README + `docs/evidence.md` (+ optional video).
8. Buffer; submit before Dec 29, 20:00 UTC.

## Stop and ask the human when

- Spikes S1 and S4 both fail.
- A fixed number, contract interface, asset pair, venue or oracle would change.
- A new dependency, service or paid API is needed.
- The request goes beyond MVP, to mainnet, or to real funds.
- A test fails and the only way forward is to weaken an assertion.
- Anything in `ARCHITECTURE.md` is unclear in a way that affects funds or auth.

## Recording work

- Append real testnet proofs to `docs/evidence.md` (date, ledger, tx hash, link, what it proves). Never invent hashes.
- Record spike commands and output in `docs/spikes.md`.
- Update `README.md` when "what works" changes.
- Changed this file? Change `AGENTS.md` too (and the reverse).

## Never do

- No second pair, mainnet, fees, tokens, points, referrals, social features, charts.
- No Postgres, Redis, Docker, queues, cloud functions. Exception: the single Netlify scheduled function `netlify/functions/keeper-tick.mts` for the public host's background keeper.
- No committing `.env`, keys, `data/`, `target/`, `.next/`, `node_modules/`.
- No hiding TUSDC, thin liquidity, or unfinished stretch work.
- No removing a limitation from a doc; add a note instead.

## Definition of done (MVP)

- `cargo test` and `npm test` pass.
- `scripts/e2e.ts` passes twice on testnet: DCA fill, limit sell fill, stop-loss fill, cancel, withdraw; hashes in `docs/evidence.md`.
- `npm run doctor` passes on a clean clone; `npm run demo` works from a fresh clone.
- README has contract IDs, tx hashes, run steps and honest limits. Stretch features are marked "not built" unless they work on testnet.
