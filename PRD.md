# Autopilot — Product Requirements Document (PRD)

**Status:** Draft v1.0 — December 21, 2026
**Event:** Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)
**Submission deadline:** December 29, 2026, 20:00 UTC
**Team:** Solo builder or small team. Docs are written for one builder plus coding agents.

---

## 1. One-line summary

**Autopilot** is a set-and-forget order desk on Stellar. A user signs one rule with their wallet, and an open keeper executes it on Stellar's built-in exchanges when the rule says so. Support three order types: **weekly buy (DCA)**, **limit sell (take-profit)** and **stop-loss**.

Example rules:
- "Spend 10 USDC every Monday to buy XLM."
- "Sell 100 XLM if the price is at or above 0.12 USDC."
- "Sell 100 XLM if the price falls to 0.08 USDC."

---

## 2. Why this product

### 2.1 Problem

Stellar has fast, cheap, deep exchanges (the classic order book, Soroswap, Aquarius, Curve). But a normal wallet user cannot:
- buy a fixed amount on a schedule (DCA),
- place a limit order or a stop-loss from a normal wallet,
- let a neutral party execute an order without handing over the keys.

Users must watch charts and click each trade by hand. Large sellers move the price when they dump in one trade. The result: retail users keep funds idle or trade on centralized exchanges, and Stellar's DeFi venues lose volume and users.

### 2.2 The 2026 features that make it possible now

| Feature | What it gives Autopilot |
|---|---|
| Protocol 27 "Zipper" — delegated auth (CAP-71) | A smart account can delegate order checks to a policy contract. A keeper can act only inside the rule. (Stretch phase; see ARCHITECTURE.md §14.) |
| Smart Account Kit + passkeys | Seedless sign-up; one passkey approval per rule. (Stretch phase.) |
| Soroban smart contracts + Protocol 30 | On-chain rules, balances and a slippage guard that no keeper can bypass. |
| Aquarius, Soroswap, Curve, Stellar order book | Real swap venues. Aquarius and Soroswap have testnet deployments. |
| Reflector, RedStone, Pyth, Chainlink | Price triggers with a freshness check. Reflector for the MVP. |
| Native Stellar DEX | Fast finality and low fees make small, frequent orders practical. |

### 2.3 Why this idea and not the others (scan context)

We scanned all 648 submissions in the hackathon data by keyword and read the strongest matches.

| Candidate idea | Why it was dropped |
|---|---|
| Tap — one contract, many "W" deposit addresses | Taken and far ahead: **Cubby** (73 commits, mainnet USDC, tested), plus builds 8 and 48. Also **MuxPay**, **MuxPort**, **BellGate**, **MuxSweep**, **Docus**, **MuxFlow**. |
| PQ Safe — post-quantum smart account | Taken: **Cubby**, **Detent**, **ClearMux**, **QuantumVault**, **Strongroom**, **Lifeboat**, **STEQ**, **Qrypton** and more. |
| Agent Mandate — spending policy for AI agents | Saturated: 138 keyword hits, **OrbitGuard** and many others. |
| Pulse — prediction market | Strong rivals with live apps and tests: **Callboard**, **Verdict**, **Sunnyfi**, **TriadGuard**. |
| Fleet — upgrade many contracts in one transaction | Direct rivals: **Fleet** (mg-mg-mg) and **FleetSafe** (Terrakin99); plus **UpgradeProof** and **Proofgate**. |
| Meter Desk — per-token billing over MPP | Saturated: 30+ entries (**Trickle**, **Sip**, **ToPayXLM**, **TokenOrbit**, **MeterTab**) plus Stellar's own MPP demo. |
| Ladder — borrow against tokenized funds | Taken: **rUSD**, **Overdose**, **Nostro**, **Navline**, **Afterhours**, **TideMark**, **Haircut**. |
| Blind Payroll — private salaries | Taken: **Stubseal**, **XRayVault**, **NeonZK**, **VEIL-30**. Tools are also immature. |
| **Autopilot — order automation on Stellar DEXs** | **Chosen.** Thin lane: 0 trading bots, 0 TWAP orders, 1 loose DCA mention. Only 1 build mentions delegated auth. Almost no build uses the 2026 DeFi launches. |

Thin groups found: privacy (~16 hits), cross-chain (9 hits, all CCTP; **0** use LayerZero or Axelar), DeFi automation and yield (near 0), cross-chain is higher risk for 8 days.

---

## 3. Who it is for

### 3.1 Primary users

1. **Retail XLM holders** who want to accumulate or take profit without watching charts. They hold XLM/USDC in a wallet.
2. **Stablecoin earners and freelancers** who receive USDC and want to buy XLM on a schedule.
3. **Small treasuries and merchants** who hold XLM and want to sell in slices, or protect against a price drop, without giving up custody.

### 3.2 Secondary users (later)

- **Wallets** that want a "recurring buy / limit order" feature they can embed.
- **DAOs and funds** that need TWAP-style sells.

### 3.3 User jobs to be done

- "When I get paid, put a little into XLM every week."
- "Sell my XLM when it reaches my target, even while I sleep."
- "Protect my XLM if the price falls below my stop."
- "Do it without giving my keys or my seed phrase to a bot."

---

## 4. Product scope

### 4.1 MVP — must ship (the judged product)

| # | Feature | Notes |
|---|---|---|
| F1 | **Per-user vault** | One vault contract per user, deployed by a factory. The owner can deposit, withdraw, pause and cancel at any time. |
| F2 | **Weekly buy (DCA)** | Spend a fixed amount of the quote asset on a fixed interval to buy XLM, or sell a fixed amount of XLM on a fixed interval to buy the quote asset. Has a total budget. |
| F3 | **Limit sell (take-profit)** | Sell XLM when the Reflector price is at or above a target price. One-shot. |
| F4 | **Stop-loss** | Sell XLM when the Reflector price is at or below a target price. One-shot. |
| F5 | **Buy-the-dip (limit buy)** | Spend the quote asset to buy XLM when the price is at or below a target. One-shot. (Same engine as F3/F4 with the side flipped. Include if F2–F4 are green.) |
| F6 | **Open keeper** | Any address can call `execute`. The vault itself enforces due time, trigger, freshness, slippage floor and size. The operator runs a keeper worker; it pays network fees. |
| F7 | **Slippage guard** | Every execution must return at least the oracle price minus the order's slippage (default 1%, hard cap 2%). Enforced on-chain. |
| F8 | **Web app** | Connect a testnet wallet, create or open a vault, deposit, create and cancel orders, see balances, orders and execution history with transaction links. |
| F9 | **Demo tooling** | One command starts web + keeper. Scripts: deploy, seed the demo pool, fund demo accounts, `doctor` (health check), `move-price` (move the demo pool to trigger a stop-loss in the video). |
| F10 | **Tests and docs** | Contract unit tests (auth, timing, triggers, slippage, cancel, withdraw). Keeper unit tests. README with contract IDs, transaction hashes and honest limits. |

### 4.2 Stretch — only after the MVP is fully green

| # | Feature | Notes |
|---|---|---|
| S1 | **Passkey smart account** | The vault owner is a passkey smart account (Smart Account Kit / OpenZeppelin). Seedless onboarding. |
| S2 | **Delegated-auth keeper (CAP-71)** | The user's smart account names a `PolicyDelegate` contract. The keeper executes from the user's own account under the same rules. This is the "Zipper" showcase. See ARCHITECTURE.md §14. |
| S3 | **Soroswap fallback venue** | A second swap venue if Aquarius has no route. Needs a free Soroswap API key. |
| S4 | **Event indexer** | Decode vault events for history instead of polling. |

**Rule:** do not start S1–S4 until every MVP item passes its acceptance criteria and a full demo runs on testnet twice.

### 4.3 Non-goals (do not build)

- Mainnet deployment or real funds.
- More than one pair. Only `XLM` and the configured quote asset.
- A protocol fee, token, points, referrals or airdrop.
- Order books, options, perps, leverage, lending or yield.
- Social features, chat, mobile apps or browser extensions.
- x402, MPP, prediction markets, cross-chain, privacy, post-quantum.
- A custom DEX. Use real venues only (Aquarius first).
- Account recovery, multi-owner vaults, role management.
- Fancy charts. Show price and target; nothing more.

---

## 5. User flows

### 5.1 First visit
1. User opens the web app and connects a testnet wallet (Stellar Wallets Kit — Varial/Freighter, xBull, Lobstr, Albedo).
2. If the user has no vault, the app calls `factory.create_vault(owner)` and shows the vault address.
3. User deposits XLM or the quote asset (demo: TUSDC, see §7.2).

### 5.2 Create a DCA order
1. User picks "Weekly buy", enters amount per run (e.g., 10 TUSDC), interval (demo presets: 2 minutes, daily, weekly), total budget (e.g., 40 TUSDC), and sees the max slippage (1%).
2. User signs one transaction. The vault checks: budget ≥ amount, interval ≥ minimum, balance is enough, slippage ≤ cap.
3. The order is Active. The keeper runs it when `now ≥ next_run_at`.

### 5.3 Create a trigger order
1. User picks "Limit sell" or "Stop-loss", enters the XLM amount, target price in quote per XLM, expiry (default 30 days), and slippage.
2. User signs one transaction.
3. The keeper runs it when the Reflector price is fresh and the condition is true, and the balance covers the amount. One-shot: the order moves to Completed after one fill.

### 5.4 Keeper executes an order
1. Keeper finds a due order.
2. Keeper reads the Reflector price and checks freshness (≤ 300 s). Keeper reads a fresh Aquarius quote (≤ 10 s old) for the order size.
3. Keeper computes `min_out = max(quote_out, oracle_floor)` and calls `vault.execute(order_id, min_out, swap_chain_xdr)`.
4. The vault re-checks everything, calls the router, measures the real amount received, and requires `received ≥ min_out`. Then it updates the order and emits an event.
5. If any check fails or there is no route, the transaction reverts. The keeper records a "waiting" attempt and retries later. No funds move and no partial state is left.

### 5.5 Exit
- Owner can cancel any order at any time.
- Owner can pause the vault (stops all executions) and resume it.
- Owner can withdraw any free balance at any time. Funds reserved for an active order stay available; the vault checks the balance at execution, so a cancel + withdraw is always possible before execution.

---

## 6. Functional requirements and acceptance criteria

| ID | Requirement | Acceptance criteria |
|---|---|---|
| R1 | Factory creates a vault per owner | A testnet transaction creates a vault; the factory emits `vault_created`; the vault owner is set; duplicate vaults per owner are allowed but the UI keeps one. |
| R2 | Deposit and withdraw | Owner can deposit and withdraw XLM and the quote asset. A non-owner withdraw fails. Withdraw sends funds to the owner. |
| R3 | DCA order | One transaction creates it. It runs only when `now ≥ next_run_at`. After a run, `next_run_at += interval` and the remaining budget drops. It completes when the budget is used up. A run with too little balance fails closed (no partial fill). |
| R4 | Trigger order | One transaction creates it. It runs only when the Reflector price is fresh and the direction matches. If the feed is stale, it does not run. It expires after `expires_at`. |
| R5 | Order set | An order must be XLM against the quote asset only. Other assets are rejected. Amount > 0. Interval ≥ 60 s. Slippage 0–200 bps. Trigger price > 0. |
| R6 | Execute is open | Any address can call `execute`. A caller cannot change the recipient, the asset pair, the amount, or the slippage limit. Funds can only go to the router swap and back to the vault. |
| R7 | Slippage floor | The vault rejects `min_out` below the oracle floor. It measures the real received amount and rejects a result below `min_out` (whole tx reverts). |
| R8 | Pause, cancel, withdraw | Owner actions work while orders are active. Paused vault rejects `execute`. |
| R9 | Keeper | Runs every `KEEPER_INTERVAL_MS` (default 15 s). Skips stale quotes and no-route cases. Retries with backoff. Logs every attempt to the DB. Never logs secrets. |
| R10 | Web app | Shows vault address, balances, active orders with next run or trigger, and execution history with transaction links. Works with no wallet in read-only mode. |
| R11 | Health check | `npm run doctor` checks: RPC reachable, contracts deployed, oracle feed fresh, demo pool exists and quote for 10 XLM has < 2% slippage, keeper account funded, DB writable. Exit code 1 on any failure. |
| R12 | One-command demo | `npm run demo` starts web + keeper and prints the URL. A judge can create an order and see it execute on testnet. |
| R13 | Honest README | Lists what is real, what is test-only (TUSDC), testnet price limits, contract IDs and sample transaction hashes. |

---

## 7. Testnet constraints (decided)

Full detail is in ARCHITECTURE.md §8. Short version:

### 7.1 Measured facts (December 21, 2026)
- Aquarius testnet works with no API key: 697 pools, live routes.
- XLM → test USDC quotes today: 1 XLM → 1.5662; 5 → 7.8165; 50 → 76.5754; 100 → 150.218; 500 → 634.32. Depth is fine for small orders (5–20 XLM, under 2% price hit) and weak for large ones.
- The reverse route (test USDC → XLM) gave nonsense prices (1, 10, 50 USDC → 255, 1,684, 4,109 XLM). Public test pools are not a trustworthy price source.
- Soroswap testnet works but needs a free API key. It is a stretch fallback.
- The classic XLM/test-USDC order book on testnet is broken (bids near 0.13, asks near 3.33). Do not use it on testnet.

### 7.2 Decisions
- **Demo hero is DCA** (timer, fixed amount). It does not depend on price.
- **Triggers use Reflector**, not pool prices. Targets in the demo are set near the live testnet price.
- **Demo pair is XLM/TUSDC** on a team-seeded Aquarius pool. TUSDC is a test dollar we issue (7 decimals). Seed: 50,000 XLM + 5,000 TUSDC → 1 XLM = 0.10 TUSDC. The README labels it clearly as a test token. The quote asset is a config value; mainnet would use USDC.
- **Order sizes in the demo: 5–20 XLM.** Over 2% slippage is impossible to accept: the contract caps it at 200 bps.
- **No SDEX on testnet.** Aquarius only in the MVP. Soroswap is stretch.
- **Reset safety:** `scripts/seed-pool.ts` recreates the pool and funds accounts. `scripts/doctor.ts` proves it is healthy. Run both before submitting.

---

## 8. Judging alignment

Scoring: Working product 30, Innovation 25, Market fit 25, Code quality 20. Ties go to higher Working product. Only work done in the submission period counts. Claims judges cannot confirm count as not done.

| Criterion | Target | How Autopilot earns it |
|---|---|---|
| Working product (30) | 26 | Small contract surface, real testnet swaps, one-command demo, `doctor`, two full rehearsal runs, safe failure paths. |
| Innovation (25) | 23 | First order-automation product on Stellar. Open keeper + on-chain rules + oracle-enforced slippage. Real stretch: CAP-71 delegated auth. Honest cap: Aquarius already has one-shot limit orders for classic accounts. |
| Market fit (25) | 23 | Clear users (XLM holders, stablecoin earners, treasuries). Proven demand for DCA and limit orders on other venues. Wallets can embed the SDK. |
| Code quality (20) | 18–19 | Rust tests for every rule and auth path, keeper unit tests, typed SDK, no secrets, honest docs, reproducible deploy. |
| **Total** | **~90** | |

### 8.1 Claims we must NOT make
- Do not say "non-custodial" for the vault unless it is a smart account owned by the user. Phase 1 is a user-owned vault contract. The owner alone can withdraw, but the contract holds the funds. Say: "funds sit in your own vault contract; only you can withdraw."
- Do not say "mainnet ready" or "audited".
- Do not say "private", "post-quantum" or "cross-chain".
- Do not claim deep testnet liquidity. Show the measured table.
- Do not hide TUSDC. Say it is a test token every time.

---

## 9. Success metrics (for the demo)

- A new wallet can create a vault, deposit, create a DCA order, and see it execute on testnet in under 3 minutes.
- A limit sell and a stop-loss both trigger and fill on testnet with real transaction hashes.
- The keeper's failed attempts leave no on-chain change and appear as "waiting" with a reason.
- `npm run doctor` passes on a clean machine.
- `cargo test` and `npm test` pass with zero warnings in the key crates.
- Submission has: public repo, README, contract IDs, 5+ sample tx hashes, and a 2-minute video (optional).

---

## 10. Risks and mitigations

| Risk | Level | Mitigation |
|---|---|---|
| Testnet pool depth or pricing is odd | High | Seeded TUSDC/XLM pool, small orders, on-chain slippage cap, oracle floor, `doctor`. |
| Calling the Aquarius router from a contract is harder than expected | High | Day-1 spike. Fallback: Soroswap "execute from your own contract" path (explicitly supports smart wallets). If both fail, stop and re-scope before Day 3. |
| Reflector testnet feed stale or has unexpected decimals | Medium | Day-1 spike; normalize in one helper; `doctor` checks freshness; test fixtures. |
| Testnet reset wipes pools/contracts | Medium | `deploy` + `seed` scripts are idempotent; `deployments/testnet.json` is regenerated; `doctor` before submission. |
| Scope creep into delegated auth or passkeys | High | MVP gate: S1–S4 only after all MVP acceptance criteria pass. |
| Time (8 days) | High | DCA + trigger sell first. Buy-the-dip is optional. No polish before working. |
| Judges cannot run it | Medium | One command, no secrets needed to view; demo script funds test keys via Friendbot; README tested on a fresh clone. |
| Contract bug loses user funds | Medium | Testnet only. Checks-effects-interactions, atomic revert, invariants in §9 of ARCHITECTURE.md. |

---

## 11. Timeline (Dec 21–29, 2026)

| Day | Date | Work | Exit check |
|---|---|---|---|
| 1 | Dec 21 | Spikes: Aquarius quote + swap from a contract on testnet; Reflector read; repo scaffold; deploy factory + vault. | One real testnet swap through a contract, or a clear fallback plan. |
| 2 | Dec 22 | Vault: deposit/withdraw, create/cancel, DCA + trigger orders, pause, views. Unit tests. | `cargo test` green; testnet tx for create/cancel/withdraw. |
| 3 | Dec 23 | Execute path: oracle floor, slippage, router call, balance delta, events. Tests. | Real DCA execution and trigger execution on testnet. |
| 4 | Dec 24 | Keeper worker + SQLite + quote/oracle clients + retry/waiting logic. | Keeper executes a due order without manual calls. |
| 5 | Dec 25 | Web app: connect, vault, deposit, create order, dashboard, history. | Full flow in a browser on testnet. |
| 6 | Dec 26 | `doctor`, `seed`, `move-price`, demo scripts, one-command demo. Stretch only if green. | Fresh clone → `npm run demo` works. |
| 7 | Dec 27 | Two full rehearsals, README, evidence file, video (optional). | Submission checklist complete. |
| 8 | Dec 28–29 | Buffer, final rehearsal, submit early (deadline 20:00 UTC Dec 29). | Submitted. |

---

## 12. Submission checklist

- [ ] Public repo with full source and an MIT license.
- [ ] README: what it does, who it is for, how to run, env vars (names only), one command, contract IDs, tx hashes, what is real, what is mocked, limits.
- [ ] Contracts deployed on testnet and verified with `stellar contract verify` if time allows.
- [ ] `npm run doctor` passes.
- [ ] Demo video (optional, 2 minutes): DCA fill, limit sell fill, stop-loss fill, cancel + withdraw, keeper waiting on a stale feed or thin quote.
- [ ] Honest note on testnet liquidity and TUSDC.
- [ ] No secrets, no private keys, no `.env` in the repo.
- [ ] Submitted on DoraHacks before December 29, 2026, 20:00 UTC.

---

## 13. Glossary

- **DCA (dollar-cost averaging):** buy or sell a fixed amount on a fixed schedule.
- **Trigger order:** an order that runs when the price crosses a target. A limit sell triggers on a high price; a stop-loss triggers on a low price.
- **Quote asset:** the asset used to price XLM. TUSDC on testnet; USDC on mainnet.
- **Vault:** the per-user contract that holds the user's funds and enforces the rules.
- **Keeper:** a script or server that calls `execute` when an order is due. It is open: any address can do this job. The vault enforces the rules, so the keeper needs no trust.
- **Oracle floor:** the minimum output the vault accepts, computed from the Reflector price minus the allowed slippage.
- **TUSDC:** our test dollar on testnet. It has no value. It is not USDC.
- **Delegated auth (CAP-71):** a smart account can forward its sign-in check to another contract. That contract can approve an action only if it meets the rule. Used only in the stretch phase.
