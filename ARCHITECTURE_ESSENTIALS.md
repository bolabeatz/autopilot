# Autopilot — Architecture Essentials (short outline)

> Read this first. Full detail lives in `ARCHITECTURE.md`. If this file and `ARCHITECTURE.md` disagree, `ARCHITECTURE.md` wins; tell the human.

## 1. What we build

- **Autopilot:** set-and-forget orders on Stellar. Weekly buy (DCA), limit sell, stop-loss, buy-the-dip.
- **For:** XLM holders, USDC earners, small treasuries.
- **MVP:** per-user vault contract + factory + open keeper + Next.js app + TypeScript SDK. Testnet only.
- **Deadline:** Dec 29, 2026, 20:00 UTC. Today: Dec 21, 2026.
- **Target score:** ~90/100 (Working 26, Innovation 23, Market fit 23, Code 18–19).

## 2. Non-negotiable decisions

- **Chain enforces the rules.** Keeper is open and untrusted. The vault checks everything.
- **One pair only:** XLM + `quote_asset` (TUSDC on testnet). Nothing else.
- **One venue:** Aquarius testnet router `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD`.
  API: `https://amm-api-testnet.aqua.network/api/external/v2` (no key).
- **One oracle:** Reflector SEP-40 feed. Price = quote per 1 XLM, normalized to **7 decimals**.
- **No SDEX on testnet.** Never.
- **Stretch only after MVP is green:** passkeys, delegated auth (CAP-71), Soroswap fallback, event indexer.
- **Versions are pinned:** soroban-sdk `30.0.0`, Stellar CLI `30.0.1`, `@stellar/stellar-sdk` `17.4.0`, Node `22.12+`.

## 3. Contracts

- `Factory.create_vault(owner, quote_asset, router, oracle, max_slippage_bps, max_oracle_age_secs) -> vault`
- `Vault` (per user; owner = wallet):
  - Owner: `deposit`, `withdraw` (to owner only), `create_dca`, `create_trigger`, `cancel_order`, `set_paused`, `set_max_slippage`.
  - Open: `execute(order_id, min_out, swap_chain_xdr) -> i128`.
  - Views: `get_config`, `get_order`, `list_orders`, `next_order_id`.
- Swap call: vault is the router `sender`. **Verify the exact router ABI in day-1 spike S1 before writing `execute`.**
- `received` is measured by `token_out` balance delta of the vault; must be `>= min_out`.

## 4. Rules (exact numbers)

| Rule | Value |
|---|---|
| Slippage default / hard cap | 100 bps / **200 bps** |
| DCA min interval | 60 s |
| Oracle max age | 300 s; reject future timestamps > 60 s |
| Min order amount | 1 unit (10^7 raw) |
| Demo order size | **5–20 XLM** |
| Trigger price unit | quote per 1 XLM, 7 decimals |
| DCA first run | `created_at + interval` |
| DCA end | `remaining_in < amount_in` → Completed |
| Trigger | one-shot → Completed |

## 5. `execute` checklist (in order)

1. Not paused; order exists; status Active.
2. DCA: `now >= next_run_at`. Trigger: not expired.
3. Oracle fresh. Trigger condition matches (Above `price >= target`, Below `price <= target`).
4. `oracle_floor = expected_out * (10_000 - slip_bps) / 10_000` (round down). Sell XLM: `amount * price / 1e7`. Buy XLM: `amount * 1e7 / price`.
5. `min_out >= oracle_floor`.
6. Vault has `amount_in` of `token_in`.
7. Call router with `swap_chain_xdr` as the sender.
8. `received >= min_out`.
9. Update order (advance `next_run_at`, reduce `remaining_in`, or complete). Emit `order_executed`.

Any failure = revert whole tx. No partial state. No partial fill.

## 6. Keeper rules

- Loop every 15 s (default). One tick ≤ 10 orders.
- Quote must be ≤ 10 s old at send. Reuse never.
- `min_out = max(quote_min_out, oracle_floor)`. If `min_out > expected_out` → `waiting: price_off_market`, no tx.
- Reasons to skip with a `waiting` row: `stale_oracle`, `no_route`, `price_off_market`, `expired`, `insufficient_balance`, `simulation_failed`.
- No new attempt row for the same order+reason within 60 s. No resend while a `pending` hash is younger than 60 s; check the hash first.
- Keeper pays fees; it holds no user funds. Never log secrets or signed XDR.

## 7. Testnet liquidity (decided)

- Public test pools are thin and mispriced (test USDC → XLM gave nonsense). Do not use them as a price source.
- **Hero demo = DCA** (timer, fixed amount).
- Demo pool: **XLM/TUSDC**, seeded 50,000 XLM + 5,000 TUSDC → **0.10 TUSDC per XLM**. TUSDC is our test token, 7 decimals. Say so everywhere.
- Triggers use Reflector. Pool only executes.
- `scripts/seed-pool.ts` recreates after a reset; `scripts/doctor.ts` proves health; `scripts/move-price.ts` moves the pool to trigger stop-loss/limit in the demo.

## 8. Stack and paths

- Rust/Soroban: `contracts/vault`, `contracts/factory`. TS: `packages/sdk`, `apps/web` (Next.js + SQLite), `apps/keeper`, `scripts/`.
- DB: `data/autopilot.db` (SQLite, cache only). Addresses: `deployments/testnet.json`. No secrets there.
- Env secrets only in `.env` (gitignored): `DEPLOY_SECRET`, `KEEPER_SECRET`, `ADMIN_SECRET`.

## 9. Commands (target)

```
npm run build:contracts   npm test        npm run deploy
npm run seed              npm run doctor  npm run demo
npm run e2e               npm run move-price -- --to 0.095
```

## 10. Never do

- Never edit the contract to trust the keeper or a caller-supplied recipient/router/token.
- Never let `min_out` go below the oracle floor. Never let the keeper pick the route target.
- Never add a second pair, mainnet, fees, tokens, points, or external services.
- Never commit keys or `.env`. Never print secrets.
- Never claim audited, mainnet-ready, private, or "mocked = real".
- Never start stretch work while any MVP acceptance criterion fails.
- Never trust public testnet prices for trigger logic.

## 11. Build order (gates)

1. Day-1 spikes S1–S4 (router call from a contract, pool create, oracle read, quote fields). Stop and ask if S1 and S4 both fail.
2. Vault core + unit tests → 3. Execute path + tests → 4. Keeper + DB → 5. Web → 6. Scripts + doctor + demo → 7. Rehearse twice + README + evidence → 8. Submit early.

## 12. Definition of done (MVP)

- `cargo test` and `npm test` pass.
- `scripts/e2e.ts` passes twice in a row on testnet: DCA fill, limit fill, stop-loss fill, cancel, withdraw.
- `npm run doctor` passes on a clean clone.
- `npm run demo` works from a fresh clone; README has contract IDs + tx hashes + honest limits.
