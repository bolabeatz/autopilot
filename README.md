# Autopilot — set-and-forget orders on Stellar (testnet)

Autopilot is an order desk for Stellar. A user signs one rule with a wallet, and an open keeper executes it when the rule says so. The rules live on-chain in the user's own vault contract, so the keeper needs no trust and holds no funds.

**Testnet only. No real funds. TUSDC is our test token and has no value.**

Event: Stellar Hacks: Full Orbit. Deadline: December 29, 2026, 20:00 UTC.

---

## Judge quickstart

From clone to `npm run doctor` to the live web app. No secrets are needed: the demo script creates and funds a testnet keeper key for you.

Requirements: Node `22.12+`. Rust and Stellar CLI are not needed for this path.

```bash
git clone https://github.com/bolabeatz/autopilot.git
cd autopilot
npm install
cp .env.example .env        # leave keys empty; testnet only

npm run demo                # creates/funds a testnet keeper key, starts web + keeper on http://localhost:3000
```

Keep `npm run demo` running. In a second terminal:

```bash
cd autopilot
npm run doctor              # expect: all 10 checks passed; exit 0
```

Then open the live web app while `npm run demo` runs:

- Landing page: http://localhost:3000
- Dashboard: http://localhost:3000/app (connect a testnet wallet to create a vault and orders)
- Read-only dashboard, no wallet: http://localhost:3000/app?vault=CBDMD5KNP6TQWC63YM7TNG6IJFJE25JQBEVHMTOHKSRJ7VD4Z7QI3VPE

The same app is live on Netlify (public host, no setup):

- Landing page: https://autopilot-stellar.netlify.app
- Read-only dashboard, no wallet: https://autopilot-stellar.netlify.app/app?vault=CBDMD5KNP6TQWC63YM7TNG6IJFJE25JQBEVHMTOHKSRJ7VD4Z7QI3VPE

The public host runs a background keeper every minute (Netlify scheduled function `netlify/functions/keeper-tick.mts`). It calls `/api/keeper/tick` with the shared `KEEPER_TICK_TOKEN` and finds vaults from the factory. The demo faucet and "Run keeper now" are off there. Locally, `npm run demo` or `npm run keeper` runs the keeper loop every 15 s.

The Netlify site is linked to this GitHub repo (`bolabeatz/autopilot`, branch `main`): a push to `main` starts a build and deploy, and the site is public (no Netlify login). On 2026-12-26 at 17:31 UTC the scheduled keeper on the public host filled DCA order #1 on vault `CB24SKGN5Z2EOR6WLA4FB5USFALC2NKRIYRBF7XU4YVNTHTJDUWYXER5` (5 test TUSDC -> 43.4045126 XLM, tx `64825c13049c37b6538d5bf6f6b7dfdcb88f14c938cdc9b2972f3dcd26851144`, ledger 6456522) on the earlier factory `CBGZQSA…35UQ`. The function log records `executed: 1` for 17:31 UTC, and the tx source account is the keeper key configured on the host. The other fills in `docs/evidence.md` come from the local keeper. `/api/health` on the public host answers `ok: true`.

On 2026-12-27 the factory was redeployed as `CCE3ZFKP7JAVMXETFGMENXOZA5ZIYHQJYJHXFXSNUIQIIYVR4LD2AD5R` (deploy tx `3b6cb2058563b9ee6cce9adeaeaaf62c66f76eda2fc3e752f4733904725d0402`, ledger 6471865). The new factory pins a 25 bps keeper fee and the new vault pays that fee from each swap output. The keeper also rebuilds filled history from `order_executed` chain events on each tick and dashboard load. An end-to-end run on the new factory passed and filled vault `CBDMD5KNP6TQWC63YM7TNG6IJFJE25JQBEVHMTOHKSRJ7VD4Z7QI3VPE`; its limit-sell fill `3ee759d699e39140d8490a8caec21552610ead62b60eb4b63fc8fba5dca15c9d` paid the keeper fee on-chain (0.0014562 TUSDC to the keeper account). After this build went live on Netlify, the scheduled public keeper filled limit sell trigger #3 on vault `CDVLETVBAKKIH2OJVFR7N73DMLM27GBQYDKRKAFPOZW7KOZDFSMQ44S7` (tx `5afeffccbaf209cf666cf136c75e76388880ca4a84dade636dc149edcd6efc82`, ledger 6472183, 2026-12-27 15:16 UTC, source `GAEHJ…CS4FW`). The `order_executed` event shows `fee = 14556` and `amount_out = 5808068` raw TUSDC, so the public host keeper received its fee on-chain.

`doctor` needs the funded keeper key that `npm run demo` writes to `.env`. With the empty keys from `.env.example`, `doctor` fails four checks: factory deployed, factory config, oracle feed, and keeper funded. If the Reflector feed is older than 300 s, wait for the next update and run `npm run doctor` again.

Exact evidence links:

- Full append-only proof log: [`docs/evidence.md`](https://github.com/bolabeatz/autopilot/blob/main/docs/evidence.md)
- Factory deploy tx (ledger `6383502`): [`375f2466…16a0`](https://stellar.expert/explorer/testnet/tx/375f2466a2187b5edaeeab1e7ef469ffed4535f90beed152d6d011e581d216a0)
- Current factory contract: [`CCE3ZFK…D5R`](https://stellar.expert/explorer/testnet/contract/CCE3ZFKP7JAVMXETFGMENXOZA5ZIYHQJYJHXFXSNUIQIIYVR4LD2AD5R)
- Keeper DCA fill: [`c8712ddf…576e`](https://stellar.expert/explorer/testnet/tx/c8712ddf0c50730304aa524bd6acb16e9ad63a05559d062447b1dfa7d16e576e)
- Keeper limit sell fill: [`af012fc8…535aa`](https://stellar.expert/explorer/testnet/tx/af012fc8cac60a1cfa8a7635170ea8ab9f2e941e1e2e733d44b3fc254f9535aa)
- Keeper stop-loss fill: [`e7bd9850…4d`](https://stellar.expert/explorer/testnet/tx/e7bd985084469382af1518c543f9eb5e321a88b6fb4a10487ec9b121b750b74d)
- Sample rows and details: [§4 Evidence](#4-evidence-real-testnet-transactions)
- Measured testnet liquidity and demo pool settings: [`docs/testnet-liquidity.md`](docs/testnet-liquidity.md)
- Demo video recording script: [`docs/demo-script.md`](docs/demo-script.md)
- Submission draft (DoraHacks text): [`docs/submission.md`](docs/submission.md)
- Public host guide (Netlify): [`docs/deploy-netlify.md`](docs/deploy-netlify.md)
- Public host guide (Vercel): [`docs/deploy-vercel.md`](docs/deploy-vercel.md)
- Day-1 spike results (Aquarius router, Reflector, TUSDC, TTL): [`docs/spikes.md`](docs/spikes.md)

Check every proof with one command: `npm run verify`. It reads every tx hash in this README and `docs/evidence.md`, plus the contract addresses in `deployments/testnet.json`, and checks each one on testnet. It exits 1 on any failed or missing proof.

---

## 1. What it does

| Order type | What it does |
|---|---|
| **Recurring buy / sell (DCA)** | Spend or sell a fixed amount on a fixed interval. Total budget limits the order. The first run is one interval after creation. |
| **Limit sell (take-profit)** | Sell XLM when the Reflector oracle price is at or above the target. One-shot, with optional expiry. |
| **Stop-loss** | Sell XLM when the Reflector oracle price is at or below the target. One-shot, with optional expiry. |
| **Buy-the-dip (limit buy)** | Spend TUSDC to buy XLM when the oracle price is at or below the target. One-shot, with optional expiry. |

**Who it is for:** XLM holders, USDC/TUSDC earners, and small treasuries that want to accumulate or take profit without watching charts or handing keys to a bot.

**Hero demo:** DCA. It depends on a timer and a fixed amount, not on a testnet pool price.

---

## 2. How it works

```
wallet ──signs──> vault contract (per user) ──calls──> Aquarius router (XLM/TUSDC pool)
                        │
                        ├── checks rules: due time, trigger, oracle freshness,
                        │   slippage floor, balance, received >= min_out
                        └── reads ──> Reflector price feed (XLM/USD, 7 decimals)

keeper (open, untrusted) ──execute(order_id, min_out, swap_chain_xdr)──> vault
web app (Next.js) ── reads chain + SQLite cache, builds txs, wallet signs
```

- **Chain enforces the rule.** The vault checks every rule at execution time. Any failed check reverts the whole transaction: no partial fill, no partial state. `execute` sets a re-entrancy lock, updates the order before it calls the router, and validates the full swap chain (1–3 hops, token continuity, starts at the order's input token and ends at its output token). A new order cannot raise the factory's slippage cap.
- **Pinned factory.** The factory constructor pins the vault wasm hash, TUSDC SAC, Aquarius router and Reflector oracle. `create_vault(owner, max_slippage_bps, max_oracle_age_secs)` takes only those three values, so a vault cannot pick another oracle or asset. Limits: slippage 0–200 bps, oracle age 1–300 s.
- **Open keeper.** `execute` has no auth. A caller can only pass `order_id`, `min_out` and the opaque swap chain. The vault fixes the router, the pair, the recipient (the owner) and the amounts in config and order state.
- **Slippage guard.** The vault computes an oracle floor: expected output at the Reflector price minus the order's max slippage (default 1%, hard cap 2%). It rejects `min_out` below the floor, then measures the real `token_out` balance increase of the vault and rejects a result below `min_out`.
- **One pair, one venue, one oracle.** XLM + TUSDC on the Aquarius testnet router; Reflector SEP-40 external feed for the price (TUSDC is treated as pegged to USD). No SDEX on testnet.
- **Keeper fee (bounty).** The factory pins a 25 bps (0.25%) share, capped at 100 bps. On `execute`, the vault takes the fee from `token_out` and sends it to the `fee_to` address the caller names, so any keeper can claim it. The owner must still receive at least the oracle floor after the fee, else the transaction reverts. A keeper needs a trustline for the quote asset to receive fees paid in TUSDC; `npm run demo` and `npm run e2e` add it.
- **History from chain events.** Each keeper tick and each dashboard load reads `order_executed` events for the vault and adds any missing fill to the attempts table. A cold start or a lost SQLite file does not erase fills; waiting and failed rows stay local.
- **SQLite is a cache only.** `data/autopilot.db` holds vaults, orders, attempts and prices for fast UI reads. Deleting it does not lose funds or chain state; read-only `/app?vault=<C...>` still works and the keeper rebuilds orders from the chain.

Repository map: `contracts/vault`, `contracts/factory` (Rust/Soroban), `packages/sdk` (contract calls, quote, oracle, math, events), `apps/keeper` (keeper loop, SQLite), `apps/web` (Next.js UI + API routes), `scripts/` (deploy, seed, doctor, e2e, move-price, demo), `deployments/testnet.json` (public addresses), `docs/` (evidence, spikes, liquidity).

---

## 3. Deployed contracts (Stellar testnet)

From `deployments/testnet.json` (public addresses only, no secrets):

| Item | Address |
|---|---|
| Factory | `CCE3ZFKP7JAVMXETFGMENXOZA5ZIYHQJYJHXFXSNUIQIIYVR4LD2AD5R` |
| Aquarius router | `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD` |
| Reflector external feed | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| XLM (native SAC) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| TUSDC (test token) SAC | `CBFJB4R6NY5BUOHNKCFDSDCTH4CZCQNKZPOHZNVINIPSQXBHYFANBHBI` |
| TUSDC issuer (testnet only) | `GCNG6FRBXZCP6MXAYCJ6BOWHCXPSYCHVRDXEY43LHSANGBV4ZBPXUFBL` |
| Demo pool (XLM/TUSDC) | `CDJGE5DRAJ74IOKGUWVKUF3LYPBSMX7FAXPAVE3VJOSFSBHOG23LQHWB` |
| Deployed at ledger | `6471865` (factory deploy tx ledger; earlier factory `CBGZQSA…35UQ` deployed at ledger `6383502`; see `docs/evidence.md`) |

Explorer links: `https://stellar.expert/explorer/testnet/contract/<address>` and `.../tx/<hash>`.

---

## 4. Evidence (real testnet transactions)

Full append-only log with ledger numbers: [`docs/evidence.md`](docs/evidence.md). Sample rows from the end-to-end run on 2026-12-27 on the current factory (vault `CBDMD5KNP6TQWC63YM7TNG6IJFJE25JQBEVHMTOHKSRJ7VD4Z7QI3VPE`):

| What it proves | Tx hash |
|---|---|
| Factory created a vault | `b772e4dd36f777a623a4747c8d806203a6fb0599047d62a65e3f8b6a48b9e694` |
| Keeper filled DCA order #1 (10 TUSDC -> XLM), no manual execute call | `3a3165e42f82938a69d3e051a7799f5a2ccb8ef881f68e19b727d47c1c7a9e8d` |
| Owner cancelled DCA order #1 | `75af7b49950a0156e05cf61a6a3432076388ecb5c267335af6fcae37d23664bd` |
| Keeper filled buy-the-dip trigger #2 | `f14dfcdaca63ea7fc0bf484544cffcf5c29869181bc606543d116467a3aae3ae` |
| Keeper filled limit sell trigger #3 (5 XLM -> TUSDC) and paid the 25 bps keeper fee | `3ee759d699e39140d8490a8caec21552610ead62b60eb4b63fc8fba5dca15c9d` |
| Keeper filled stop-loss trigger #4 (5 XLM -> TUSDC) | `de6081084dff48f2792a45433e63b46d2a6f8384b79eb9c3180bb9f43fb71ea2` |
| Owner withdrew TUSDC (test token) | `61ee0c53afea55598b9e2b831c65f84d7747052c882fbc47cc7c17991d76fe13` |
| Owner withdrew XLM | `55bde5bf6e8a0b26b60c3c066bd659ac8346431a706541273bf92d7586d2f80f` |

Testnet pool transactions (init and deposit) are recorded in the shell output of `npm run seed`; only tx hashes that were actually observed are listed in `docs/evidence.md`. `npm run e2e` adds one row per step each time it passes.

---

## 5. How to run

Requirements: Node `22.12+`. Rust with `cargo` and the pinned `soroban-sdk = 30.0.0` is needed for `npm test` (the contract tests) and to build the contracts. Stellar CLI `30.0.1` is only needed to build/deploy contracts. Without Rust, run `npx vitest run` for the SDK and keeper tests. `@stellar/stellar-sdk` is pinned to `17.4.0`.

Run steps (same as the [Judge quickstart](#judge-quickstart) above; the contracts are already deployed on testnet, see §3):

```bash
npm install                 # install workspaces (sdk, keeper, web)
cp .env.example .env        # fill or leave keys empty (testnet keys only)

npm run demo                # ONE COMMAND: starts web (http://localhost:3000) + keeper
npm run doctor              # health checks; exit 1 on failure
```

`npm run demo` prints the URL, starts the Next.js app and the keeper loop together, and stops both on Ctrl+C. If `KEEPER_SECRET` is missing, the demo script (testnet only) generates a key, saves it in `.env`, and funds it with Friendbot.

Run `npm run demo` before `npm run doctor` on a fresh clone. `doctor` needs a funded account to simulate from: `KEEPER_SECRET` or `DEPLOY_SECRET` must be set in `.env`. With the empty keys from `.env.example`, `doctor` fails four checks: factory deployed, factory config, oracle feed, and keeper funded. After `npm run demo` has created and funded `KEEPER_SECRET`, `doctor` passes with 9 checks. The oracle check can also fail for a short time when the Reflector feed is older than 300 s; rerun `npm run doctor` after the next feed update.

Only after a testnet reset (needs `DEPLOY_SECRET` and `ADMIN_SECRET` in `.env`):

```bash
npm run deploy              # build + deploy factory and TUSDC SAC; writes deployments/testnet.json
npm run seed                # create/seed the XLM/TUSDC demo pool (idempotent)
```

`npm run deploy` reuses a wasm that is already on-chain. If testnet storage rent makes the wasm upload or factory deployment fee exceed the uint32 fee limit (429.4967295 XLM), the script switches to the Stellar CLI (`stellar`, or the path in `STELLAR_CLI`) for that step. The Stellar CLI wraps the fee in a fee bump. Stellar CLI 30.0.1 must be installed for this path; the script stops with a clear error if it is missing. The script never prints the secret.

Other commands:

```bash
npm test                    # cargo test --workspace + vitest (sdk + keeper)
npm run build               # build the web app (Next.js, webpack mode)
npm run dev                 # web only (port 3000)
npm run keeper              # keeper loop only
npm run verify              # check every tx hash and contract address in the docs against testnet
npm run e2e                 # full testnet flow; appends rows to docs/evidence.md
npm run move-price -- --to 0.095    # move the demo pool price (down/up) for trigger demos
npm run seed                # rebuild/top up the demo pool after a testnet reset
```

Env vars (names only; secrets live in `.env` which is gitignored — never commit it):

| Name | Used by | Secret? |
|---|---|---|
| `STELLAR_NETWORK` | all | no |
| `RPC_URL`, `HORIZON_URL`, `AQUARIUS_API_URL` | keeper, web, scripts | no |
| `DEPLOY_SECRET` | deploy, seed, web fee-bump sponsor when testnet rent pushes a fee past the uint32 limit (testnet only) | **yes** |
| `KEEPER_SECRET` | keeper, web tick | **yes** |
| `ADMIN_SECRET` | seed, move-price, web demo faucet (TUSDC issuer, testnet only) | **yes** |
| `KEEPER_INTERVAL_MS` (default 15000), `KEEPER_DRY_RUN` (0/1) | keeper | no |
| `DEMO_MAX_ORDER_XLM` (default 20) | keeper, web | no |
| `DATA_DIR` (default `./data`) | keeper, web | no |
| `DEMO_TICK_TOKEN` | web faucet and keeper tick (`npm run demo` generates it when empty) | **yes (demo only)** |
| `DEMO_ENDPOINTS` (0/1; empty = on locally, off on Vercel and Netlify) | web demo endpoints: `/api/faucet`, `/api/keeper/tick`, `/api/demo-token` | no |
| `KEEPER_TICK_TOKEN` (24+ chars) | web `/api/keeper/tick` when the Netlify scheduled function calls it with `x-keeper-tick-token` | **yes (public host only)** |

### Web app

- `/` — landing page: what Autopilot does, how it works, order types, the on-chain checks, eight real testnet transactions with explorer links, FAQ and honest limits. Links to `/app`.
- Loading: the first dashboard view (vault snapshot, prices and demo-endpoint status) is prepared on the server, so `/app?vault=<C...>` arrives with data. A route loading screen shows while the server prepares it, and links warm the route on hover. The top bar shows only for actions (wallet connect, transactions, keeper tick); skeletons show only for data that loads after the page is on screen.
- Theme: light and dark mode. The page follows your system setting first, and the "Dark mode" / "Light mode" button in the header saves your choice in the browser.
- Order preview: the order form shows a plain estimate before you sign. It says whether the order would fill now or wait (target not reached, or pool quote below the slippage floor). The vault still checks the real output on-chain.
- Keeper status: the dashboard shows the last keeper try in plain words, and says whether the host has a background keeper.
- `/app` — the product dashboard: connect wallet (Varial/Freighter, xBull, Lobstr, Albedo, Hana, Rabet via Stellar Wallets Kit), create vault, deposit/withdraw XLM and TUSDC, create DCA / limit sell / stop-loss / buy-the-dip orders, cancel, pause/resume, recent keeper attempts with tx links, live Reflector price and demo pool price, "Run keeper now".
- Read-only mode: `/app?vault=<C...>` works with no wallet.
- Vault lookup after refresh: if the local SQLite cache has no vault for a connected wallet (for example after a refresh on the public host), the server reads the factory's vault list from the chain and returns the owner's newest vault. The dashboard also writes `?vault=<C...>` into the URL when the vault loads, so a refresh or a shared link opens it directly.
- Test funds (testnet only): shown before and after vault creation, with buttons for Friendbot XLM, TUSDC trustline and 500 test TUSDC from the issuer. The wallet must be on Test Net; connect fails closed with a clear message when the wallet reports Main Net. The faucet needs the demo token (`DEMO_TICK_TOKEN`, generated by `npm run demo`); limits are one mint per address per 10 minutes, 1,000 test TUSDC per address total, and one Friendbot call per address per 60 s. TUSDC is a test token.
- Fee-bump fallback: when testnet storage rent pushes a wallet action past the uint32 fee limit (observed on `create_vault`), the web app returns an inner transaction with a low fee for the wallet to sign. `/api/tx/submit` wraps the signed inner transaction in a fee bump paid by `DEPLOY_SECRET` on testnet. The sponsor pays only for single calls that the app builds (`factory.create_vault`, or `deposit`, `withdraw`, `create_dca`, `create_trigger`, `cancel_order`, `set_paused` on a vault owned by the signer), and only up to a fixed cap of 30,000 XLM in stroops. Other transactions are rejected. Client-supplied fee-bump XDR is still rejected. The sponsor also has small limits per server instance: 10 fee bumps per address per hour and 200 per day in total; over a limit the route answers 429. The counters live in memory and reset on restart.
- Loading feedback: a thin bar at the top for wallet connect, transactions and keeper tick; skeleton cards for prices, vault and orders for data that loads after the page is on screen; and route loading screens (for example "Preparing your vault") with a moving runner while the server prepares the dashboard. All motion turns off with `prefers-reduced-motion`.
- API: `/api/health`, `/api/state`, `/api/orders`, `/api/quote`, `/api/prices`, `/api/keeper/tick`, `/api/tx/build`, `/api/tx/submit`, `/api/faucet`, `/api/demo-token`. `/api/faucet` needs the `x-demo-tick-token` header that matches `DEMO_TICK_TOKEN` and runs only where demo endpoints are on; `/api/demo-token` returns the demo token only to same-origin requests from the dashboard page. These demo endpoints are off on a public host (Vercel sets `VERCEL=1`; Netlify sets `NETLIFY=true` during build and `SITE_ID` at runtime): `/api/demo-token` answers `{ "enabled": false, "token": null }`, the faucet answers 403, and the dashboard hides the faucet buttons and "Run keeper now". Set `DEMO_ENDPOINTS=1` to turn them on, or `DEMO_ENDPOINTS=0` to turn them off anywhere. `/api/keeper/tick` accepts either the demo token where demo endpoints are on, or the `x-keeper-tick-token` header that matches `KEEPER_TICK_TOKEN` (used by the Netlify scheduled function). It fails closed with 403 when neither token matches. Read-only pages do not need tokens.

---

## 6. Testnet limits and design responses

Public testnet pools are thin and mispriced. Measured on December 21, 2026, XLM -> test USDC quotes ranged from 1.5662 (1 XLM) to 1.269 (500 XLM), and the reverse route gave nonsense. The classic SDEX testnet book is broken.

Our responses (details in [`docs/testnet-liquidity.md`](docs/testnet-liquidity.md)):

- **Triggers read Reflector, not pool prices.** Targets are near the live testnet price. The pool only executes.
- **Seeded demo pool.** XLM/TUSDC, seeded with 50,000 XLM + 5,000 TUSDC (0.10 TUSDC per XLM), pool fee 0.30%. TUSDC exists only in our pool, so routes stay inside it. Measured on December 22, 2026 after the two e2e rehearsals: 47,828.2241070 XLM and 5,228.0121359 TUSDC, pool mid 0.1093080 TUSDC per XLM; 10 XLM -> 1.0895745 TUSDC, price impact about 1 bps.
- **Move the pool to follow the oracle.** The Reflector feed moves every ~5 minutes; the demo pool does not. On December 22 the oracle dropped to 0.1102 while the pool stayed at 0.1118, so the e2e DCA buy waited (`price_off_market`) and did not fill. `npm run move-price -- --to 0.1060` moved the pool below the oracle; `npm run e2e` then passed twice. Buy-XLM orders (DCA buy, buy-the-dip) need the pool at or below the oracle; sell-XLM orders need it at or above. If it is not, the order waits.
- **Small demo orders: 5–20 XLM.** Over 2% slippage is impossible to accept: the vault caps max slippage at 200 bps.
- **Quote worse than the oracle floor = waiting, not a fill.** A mispriced pool cannot execute an order.
- **Stale oracle or no route = waiting.** No funds move; the keeper records a waiting row and retries with 60 s backoff.
- **Reset safety.** `npm run deploy` + `npm run seed` rebuild everything after a testnet reset; `npm run seed` is idempotent and tops up a pool below 80% of seed on either side; `npm run move-price -- --to 0.095` moves the pool for stop-loss/limit demos; `npm run doctor` proves health.

---

## 7. What is real, what is test-only, what is not built

**Real on testnet (verified with tx hashes in `docs/evidence.md`):**
- Vault + factory contracts with unit tests (20 vault + 4 factory cases: auth, validation, timing, triggers, stale/future oracle, slippage floor, vault slippage cap, keeper fee paid and floor after fee, swap-chain validation, re-entrancy lock, router-short revert, pause, cancel, double-execute, insufficient balance, buy-the-dip math, factory pinned config and limits).
- Keeper loop with SQLite cache: executes due DCA and triggered orders without manual calls, waits on stale oracle/off-market quote, backs off, never logs secrets. Keeper vault discovery reads the factory `next_salt` and derives each vault address from its salt. Filled attempts are also rebuilt from `order_executed` chain events on each tick and dashboard load.
- SDK (typed contract calls, Aquarius quote client, Reflector read/normalize, floor math, keeper fee math, event decode) with vitest tests (82 TypeScript tests with keeper and web helpers).
- Web app with wallet connect, vault creation, deposit/withdraw, order creation/cancel, pause, attempts table, read-only mode.
- Scripts: deploy, seed, doctor, move-price, e2e, demo.

**Test-only:**
- TUSDC: our test token (7 decimals, issuer in `deployments/testnet.json`). It has no value and is not USDC.
- Everything is on Stellar testnet. No mainnet deployment, no real funds.
- The web demo faucet mints test TUSDC and calls Friendbot. It needs the demo token and has per-address limits. It is not part of the product.

**Not built (stretch, after the MVP):**
- Passkey smart account (Smart Account Kit / OpenZeppelin).
- Delegated-auth keeper via CAP-71 (`PolicyDelegate` contract). Designed in `ARCHITECTURE.md` §14, not built.
- Soroswap fallback venue (needs an API key).
- A general event indexer. The keeper reads `order_executed` events for its vaults on each tick (see `apps/keeper/src/history.ts`); it does not index other contracts.

**Honest limits:**
- Not audited. Not mainnet-ready.
- Funds sit in the user's own vault contract. Only the owner can withdraw, cancel, pause or change settings, but the contract holds the funds. We do not call this a "non-custodial smart account".
- One pair (XLM + TUSDC), one venue (Aquarius), one oracle (Reflector). TUSDC is treated as pegged to 1 USD for the oracle normalization; mainnet would use real USDC.
- Reflector's testnet feed updates about every 5 minutes. When the oracle is older than 300 s, orders wait and `doctor` fails the oracle check until the next update.
- SQLite is a cache. Deleting `data/autopilot.db` loses local waiting/failed rows (not funds or fills; fills rebuild from chain events). `npm run deploy` + `npm run seed` are needed after a testnet reset.
- The keeper fee is 25 bps of the swap output, paid in the output token. On testnet the quote token is TUSDC (no real value). A keeper needs a trustline for the quote asset to receive fees from sell-XLM orders.
- The keeper soft-caps sell-XLM orders at `DEMO_MAX_ORDER_XLM` (default 20 XLM). This is a demo guard, not a product limit.
- A Vercel deploy has no background keeper, and the demo faucet, "Run keeper now" and demo token are off on a public host by default (`DEMO_ENDPOINTS=1` turns them on). The Netlify deploy in this repo sets `KEEPER_TICK_TOKEN`, so the Netlify scheduled function in `netlify/functions/keeper-tick.mts` runs `/api/keeper/tick` every minute. The keeper runs locally with `npm run demo` or `npm run keeper`.
- On Netlify the keeper's SQLite cache and vault list live in `/tmp` per instance. Each tick reads vaults again from the factory salt list, so a cold start finds them. Filled attempts now rebuild from `order_executed` chain events (they appear after the first tick that scans the event window); local waiting/failed rows are lost on a cold start. The scheduled keeper runs once a minute, not every 15 s.

---

## 8. Tests

```bash
npm test         # cargo test --workspace (contracts) + vitest (sdk + keeper)
npx vitest run   # SDK + keeper tests only; no Rust needed
npm run e2e      # full testnet flow: vault, deposit, DCA fill by keeper, cancel,
                 # buy-the-dip fill, limit sell fill, stop-loss fill, withdraw;
                 # appends to docs/evidence.md
npm run build
npm run typecheck
```

`npm test` needs Rust (`cargo`) for the contract tests. Without Rust, run `npx vitest run` to run the 82 TypeScript tests (SDK, keeper and web helpers).

`scripts/e2e.ts` is the release gate. It creates a fresh testnet owner, mints test TUSDC, creates a vault, deposits, creates a DCA, lets the keeper fill it, cancels, creates a buy-the-dip trigger, lets the keeper fill it, creates a limit sell trigger and lets the keeper fill it, creates a stop-loss trigger and lets the keeper fill it, then withdraws everything and asserts zero balances. Before the XLM buy steps it moves the demo pool 150 bps below the Reflector oracle, and before the XLM sell steps it moves the pool 150 bps above it (same logic as `move-price`). The run therefore does not depend on where the pool price was left. It needs `KEEPER_SECRET`, `ADMIN_SECRET` and `DEPLOY_SECRET` in `.env`.

---

## 9. License

MIT. See [`LICENSE`](LICENSE).
