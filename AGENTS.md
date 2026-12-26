# AGENTS.md — Working agreement for coding agents

This file tells any coding agent how to work in the **Autopilot** repo. Read it fully before you edit code.

## 0. Read order

1. `ARCHITECTURE_ESSENTIALS.md` — short outline, must-know decisions.
2. `PRD.md` — what we build, for whom, acceptance criteria, timeline.
3. `project_structure.md` — where files go.
4. `ARCHITECTURE.md` — full design. Read the section for the task at hand.
5. `docs/spikes.md` and `docs/evidence.md` — what is already proven on testnet.

If two docs disagree, follow `ARCHITECTURE.md` and tell the human.

## 1. Project in one minute

- **Autopilot** = set-and-forget orders on Stellar: weekly buy (DCA), limit sell, stop-loss, buy-the-dip.
- **Who:** XLM holders, USDC earners, small treasuries.
- **How:** per-user Rust `vault` contract (funds + orders + rules) deployed by a `factory`. An open `keeper` calls `vault.execute(order_id, min_out, swap_chain_xdr)`. The vault enforces everything. A Next.js app + TypeScript SDK sit on top.
- **Venue:** Aquarius testnet router (one pair: XLM + quote asset). **Oracle:** Reflector. **No SDEX on testnet.**
- **Event:** Stellar Hacks: Full Orbit. **Deadline: Dec 29, 2026, 20:00 UTC.** Today: Dec 21, 2026.
- **Target score:** ~90/100 (Working 26, Innovation 23, Market fit 23, Code 18–19). Ties go to Working product. Only work in the submission period counts. Claims judges cannot confirm count as not done.

## 2. Golden rules

1. **The chain enforces the rule.** Never trust the keeper, the caller, or the quote. The vault checks due time, trigger, oracle freshness, floor, balance and received amount.
2. **Fail closed.** Any failed check = revert the whole tx. No partial fill, no silent skip.
3. **MVP first.** Do not write stretch code (passkeys, delegated auth CAP-71, Soroswap, event indexer) until every MVP acceptance criterion passes and `scripts/e2e.ts` passes twice.
4. **Testnet only.** No mainnet. No real funds. Keys are testnet keys in `.env` only.
5. **Be honest.** Never call a mock real. Never claim audited, mainnet-ready, private or cross-chain. TUSDC is a test token and must be labelled so wherever it appears.
6. **Small, verified steps.** One concern per change. Run the smallest check that proves the change works before moving on.
7. **Follow the structure.** Use `project_structure.md`. Ask before adding a new top-level tool, folder, service, or dependency.
8. **No secrets in git, logs, docs, or error messages.** Never print `KEEPER_SECRET`, `DEPLOY_SECRET`, `ADMIN_SECRET`, or signed XDR.

## 3. Fixed numbers (do not change without asking)

| Item | Value |
|---|---|
| Slippage default / hard cap | 100 bps / **200 bps** |
| DCA minimum interval | 60 s |
| Oracle max age | 300 s; reject future timestamps beyond 60 s |
| Min order amount | 1 unit (10^7 raw) |
| Demo order size | **5–20 XLM** |
| Price format | quote per 1 XLM, **7 decimals** (`price7`) |
| Demo pool | XLM/TUSDC, 50,000 XLM + 5,000 TUSDC → 0.10 TUSDC per XLM |
| Keep the keeper funded | ≥ 5 XLM |

Pinned versions: `soroban-sdk = 30.0.0`, Stellar CLI `30.0.1`, `@stellar/stellar-sdk = 17.4.0`, Node `22.12+`. Do not upgrade.

## 4. Commands (target; create them in Step 1 of the build)

```bash
npm install
npm run build:contracts      # stellar contract build
npm test                     # vitest (sdk + keeper) + cargo test
npm run deploy               # contracts + TUSDC; writes deployments/testnet.json
npm run seed                 # create/seed demo pool + fund demo accounts
npm run doctor               # health checks; exit 1 on failure
npm run keeper               # keeper loop only
npm run dev                  # web only
npm run demo                 # web + keeper (one command for judges)
npm run e2e                  # full testnet flow + evidence
npm run move-price -- --to 0.095
```

After changes, run only the smallest check that covers them:
- Contract change → `cd contracts && cargo test --workspace` (plus `stellar contract build` if the ABI changed).
- SDK/keeper logic → `npx vitest run <file>`.
- Web → `npm run build -w web` or typecheck.
- Execute path / deploy / seed / env → `npm run doctor`, then `npm run e2e` when the flow is complete.

Do not run the full e2e for a typo fix. Do run it before calling the MVP done.

## 5. Build order and gates

| Step | Work | Gate to pass before next step |
|---|---|---|
| 0 | Read docs. Fill `docs/spikes.md` plan. | — |
| 1 | **Day-1 spikes (S1–S6, `ARCHITECTURE.md` §15).** Timebox 1 day. S1: call Aquarius router from a contract and get tokens back. S3: read Reflector. S4: quote fields. S2: create pool. | S1 and S4 both proven on testnet, or human re-scoped. **If S1 and S4 both fail, stop and ask the human.** |
| 2 | `factory` + `vault`: config, deposit/withdraw, create/cancel orders, pause, views, errors, events. | `cargo test` covers auth + validation + timing + triggers. |
| 3 | `execute`: oracle floor, `min_out`, router call, balance delta, order update. | Tests: floor, below-floor reject, router-short revert (state unchanged), double execute fails. Real testnet fill. |
| 4 | `packages/sdk` + `apps/keeper` + SQLite. | Keeper executes a due DCA without manual calls; waiting/backoff tested. |
| 5 | `apps/web`: connect, vault, deposit, order form, dashboard, attempts, tick button. | Full browser flow on testnet. |
| 6 | Scripts (`doctor`, `seed`, `move-price`, `demo`) + README skeleton. | Fresh clone → `npm run demo` works. |
| 7 | Two full rehearsals, README, `docs/evidence.md`, video (optional). | Submission checklist in `PRD.md` §12 complete. |
| 8 | Buffer. Submit early. | Submitted before Dec 29, 20:00 UTC. |

## 6. Contract rules (Rust)

- One pair: XLM + `quote_asset`. Reject all others with `UnsupportedAsset`.
- Owner-only: `deposit`, `withdraw` (to owner only), `create_*`, `cancel_order`, `set_paused`, `set_max_slippage`. Use `owner.require_auth()`.
- `execute` has **no auth** by design. It must never take a recipient, router, token or amount from the caller. Only `order_id`, `min_out`, `swap_chain_xdr`.
- Router is fixed in `Config` at deploy. Withdrawals always go to the owner.
- `oracle_floor`: sell XLM → `amount_in * price7 / 1e7 * (10_000 - bps) / 10_000`; buy XLM → `amount_in * 1e7 / price7 * (10_000 - bps) / 10_000`. Round **down**. Require `min_out >= floor`.
- Measure received tokens by `token_out` balance delta of the vault; require `received >= min_out`.
- DCA: first run `created_at + interval`; after fill `next_run_at += interval`; `remaining_in -= amount_in`; Completed when `remaining_in < amount_in`.
- Trigger: one-shot; Completed after fill. Expired fails.
- Use `checked_mul` / `checked_div` and the `Error` enum. No `panic!` for user input.
- Extend persistent TTL on writes and on `execute`.
- Typed events via `#[contractevent]` (names in `ARCHITECTURE.md` §4.11).
- Tests use `MockOracle` + `MockRouter`. The router-short test must prove balances and order are unchanged after revert.
- **Do not edit `execute`'s router call until spike S1 is written in `docs/spikes.md`.** Router function name and args are unknown until then.

## 7. Keeper rules (TypeScript)

- Pure decisions (`due`, trigger test, floor, `min_out`, skip reason) live in `decide.ts` and are unit-tested. I/O lives in `loop.ts` / `chain.ts`.
- Tick: refresh tracked vaults → pick ≤ 10 candidates → per order: oracle → trigger → fresh quote → `min_out` → simulate → sign → send → poll → record.
- Quote must be ≤ 10 s old at send. Never reuse.
- `min_out = max(quote_min_out, oracle_floor)`. If `min_out > expected_out` → `waiting: price_off_market`. Do not send.
- Waiting reasons: `stale_oracle`, `no_route`, `price_off_market`, `expired`, `insufficient_balance`, `simulation_failed`, `send_failed`, `rpc_error`, `pending_timeout`.
- No new attempt row for the same order + reason within 60 s. Do not resend while a `pending` hash is younger than 60 s; check the hash first.
- `KEEPER_DRY_RUN=1` sends nothing.
- Enforce `DEMO_MAX_ORDER_XLM` (default 20) as a soft guard and log when skipping.
- Keeper holds no user funds. It only pays fees.

## 8. Web and SDK rules

- UI must show: "Testnet — test funds only. TUSDC is a test token." on every page that shows money.
- Show prices as `0.1000 TUSDC per XLM`. Show waiting reasons in plain words.
- Read-only mode works with no wallet: `/app?vault=<C...>`.
- API routes stay thin: zod parse → SDK/keeper/lib call → JSON.
- SDK: amounts are `bigint` raw units; no floating point for money; no secrets; no DB; no signing (the caller signs).
- Always refresh order state from the chain after a tx; SQLite is only a cache. Deleting `data/autopilot.db` must not lose funds.

## 9. Testnet liquidity (do not forget)

- Public test pools are thin and mispriced. Do not use pool price as the trigger source. Triggers read Reflector.
- DCA (timer, fixed amount) is the hero demo because it does not depend on price.
- Demo pool is the team-seeded XLM/TUSDC pool (0.10). `seed-pool.ts` recreates it after a reset; `doctor.ts` proves it is healthy; `move-price.ts` moves it for stop-loss/limit demos.
- Never route on SDEX testnet.
- If a pool quote is worse than the oracle floor, the order waits. That is correct behavior, not a bug.

## 10. When to stop and ask the human

- S1 and S4 (router call from a contract, quote fields) both fail on day 1.
- Any need to change a fixed number, contract interface, asset pair, venue, or oracle.
- Any new dependency, external service, or paid API.
- Any request to go beyond MVP scope, mainnet, or real funds.
- A test fails for a reason you cannot fix without weakening an assertion. **Do not skip, weaken, or mock around a failing check.**
- Anything unclear in `ARCHITECTURE.md` that would change user funds or auth.

## 11. Recording work

- Append testnet proofs to `docs/evidence.md`: date, ledger, tx hash, link, what it proves. Never invent hashes.
- Record spike results (commands + output) in `docs/spikes.md`.
- Update `README.md` whenever a claim about "what works" changes.
- Keep `CLAUDE.md` in sync with this file. If you change one, change both.

## 12. Never do

- Never add a second pair, mainnet, fees, tokens, points, referrals, or social features.
- Never add Postgres, Redis, Docker, a queue, or cloud functions. Exception: the single Netlify scheduled function `netlify/functions/keeper-tick.mts` calls `/api/keeper/tick` every minute to run the public host's background keeper (user request, 2026-12-26).
- Never commit `.env`, keys, `data/`, `target/`, `.next/`, `node_modules/`.
- Never claim "audited", "mainnet-ready", "non-custodial smart account" (MVP is a user-owned vault contract), "private", "post-quantum", or "cross-chain".
- Never hide that TUSDC is a test token or that liquidity is thin on testnet.
- Never edit a doc to remove a limitation. Add a note instead.

## 13. Definition of done (MVP)

- `cargo test` and `npm test` pass.
- `scripts/e2e.ts` passes twice in a row on testnet: DCA fill, limit sell fill, stop-loss fill, cancel, withdraw — with hashes in `docs/evidence.md`.
- `npm run doctor` passes on a clean clone.
- `npm run demo` works from a fresh clone; README has contract IDs, tx hashes, run steps and honest limits.
- Stretch features are listed as "not built" unless they actually work on testnet.
