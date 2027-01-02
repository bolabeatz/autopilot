# Autopilot — set-and-forget orders on Stellar (testnet)

Autopilot is an order desk for Stellar. A user signs one rule with a wallet, and an open keeper executes it when the rule says so. The rules live on-chain in the user's own vault contract, so the keeper needs no trust and holds no funds.

**Testnet only. No real funds. USDC on testnet has no real value.**

---

## Quickstart

From clone to `npm run doctor` to the live web app. No secrets are needed: the demo script creates and funds a testnet keeper key for you.

Requirements: Node `22.12+`. Rust and Stellar CLI are not needed for this path.

```bash
git clone https://github.com/waypoint-works/autopilot.git
cd autopilot
npm install
cp .env.example .env        # leave keys empty; testnet only

npm run demo                # creates/funds a testnet keeper key, starts web + keeper on http://localhost:3000
```

Keep `npm run demo` running. In a second terminal:

```bash
cd autopilot
npm run doctor              # expect: all 11 checks passed; exit 0
```

Then open the live web app while `npm run demo` runs:

- Landing page: http://localhost:3000
- Dashboard: http://localhost:3000/app (connect a testnet wallet to create a vault and orders)
- Read-only dashboard, no wallet: http://localhost:3000/app?vault=CCPRLNVCSEPCJFBHB3DZD4INQZWBQJ7FLA5HAHFFLUCKYPU3JCTCWOP4

The same app is live on Railway (public host, no setup). The Railway project `autopilot` has two app services from this repo deployed from `main` (web and keeper both include the history sync overlap fix `1d4b9bd`) plus a `Postgres` service for the shared cache; the old SQLite volumes stay at `/data` on each app service for rollback:

- Landing page: https://autopilot-stellar.up.railway.app
- Read-only dashboard, no wallet: https://autopilot-stellar.up.railway.app/app?vault=CCPRLNVCSEPCJFBHB3DZD4INQZWBQJ7FLA5HAHFFLUCKYPU3JCTCWOP4
- Keeper guide and public fee dashboard: https://autopilot-stellar.up.railway.app/keepers
- Release status (2026-12-29 snapshot; shared Postgres since 2026-12-30): factory `CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE` pins oracle aggregator `CC6FHHC44B7YJWNWVJHJYZ7FNOK2WJMHS6BGB75IQBZ3TEKAJ34J4AIW` (Reflector primary + Chainlink XLM/USD fallback with a 6 h max age and a 5% agreement check); fresh demo vault `CCPRLNVCSEPCJFBHB3DZD4INQZWBQJ7FLA5HAHFFLUCKYPU3JCTCWOP4` started with 120 XLM + 50 testnet USDC; its DCA sell (5 XLM -> testnet USDC every 300 s, budget 80 XLM) is completed after 16 Railway keeper fills (80 XLM sold), and the vault holds 40 XLM + 80.5547714 testnet USDC with 1 active limit-sell trigger (snapshot 2026-12-29 07:50 UTC); the shared `Postgres` service holds the cache through `DATABASE_URL`, and the old SQLite volumes stay at `/data` for rollback only; `DEMO_MAX_ORDER_XLM` default is 1000 (was 20); full e2e pass in `docs/evidence.md`; `npm run verify` checks 370 tx hashes and 8 contracts.
- Demo video (2:34, narration + music): https://autopilot-stellar.up.railway.app/demo.mp4 (direct .mp4 on the site; source file: https://github.com/waypoint-works/autopilot/blob/main/apps/web/public/demo.mp4; recorded 2026-12-28 on the previous demo vault `CDGZ…ZG2J`; the old `/brag.mp4` path still works through a rewrite in `apps/web/next.config.ts`)
- Poster: https://autopilot-stellar.up.railway.app/demo.jpg (the old `/brag.jpg` path still works through the same rewrite)
- Host guide: [`docs/deploy-railway.md`](docs/deploy-railway.md)

The old Netlify hosts (both return 503 now) and the older vaults (`CDGZLSRD…ZG2J`, `CD5LPA2J…QPK`) and the earlier factory `CA6MFB…SFG` are history only. Netlify blocked production deploys on account credits (history details in [`docs/deploy-netlify.md`](docs/deploy-netlify.md)). The current demo vault is the fresh one on Railway above.

On Railway the `web` service runs the Next.js app and the `keeper` service runs `npm run keeper` every 15 s. One shared `Postgres` service now holds the cache: keeper was rolled out first and web second on 2026-12-30, and both use `DATABASE_URL` set to `${{Postgres.DATABASE_URL}}`. The shared database started empty and was filled from the factory and chain events. The old SQLite volumes at `/data` remain for rollback. Rollout and rollback details are in [`docs/deploy-railway.md`](docs/deploy-railway.md). The keeper calls `discoverVaults` from the factory before each tick, so a fresh cache on a new host finds the vaults (fix `bc386c5`). The demo faucet and "Run keeper now" are off there. The Netlify host used a scheduled function every minute (`netlify/functions/keeper-tick.mts`); that function stays in the repo and on the old Netlify build. Locally, `npm run demo` or `npm run keeper` runs the keeper loop every 15 s.

History (both Netlify hosts now return 503): the Netlify site was linked to this GitHub repo (`bolabeatz/autopilot`, branch `main`), so a push to `main` started a build and deploy, and the site was public (no Netlify login). On 2026-12-28, Netlify skipped every deploy after `48696ae` (`e0e15cd`, `2db0626`, `c4cca3f`, `3350dbf`) with "Skipped due to account credit usage exceeded", so the deploy ID did not change and the Netlify main site still runs app code `1455656`. On 2026-12-28 the Netlify API also rejected new production deploys with `403 Account credit usage exceeded - new deploys are blocked until credits are added`; draft deploys still work, so draft deploy `6b321bb3fb7c23597b5ba2c5` hosts the updated landing page with the demo video player and the file `/brag.mp4`. A later draft deploy `6b321f94e4d4ad24f689de48` adds the cold-start fill rebuild fix `e0e15cd`, the `CDGZ…` landing button and clearer dashboard warnings for a stale oracle and for a pool price more than 5% away from the oracle. On that draft, `/api/state?vault=CD5LPA2J…QPK` returns the 4 older fills as attempts, and `/app?vault=CDGZ…ZG2J` shows "Pool price is 0.8% below the oracle price" (snapshot at check time). The main domain stays on `1455656` until Netlify credits are added and a production deploy succeeds. On 2026-12-27 the quote asset moved to the official Circle testnet USDC asset (`USDC`, issuer `GBBD47…FLA5`, SAC `CBIELTK6…DAMA`; no real value). The factory was redeployed as `CA6MFBPDNSALJR6GTBTSVBIE6TY2FPXFEWWYSFB2DMTS7HW6JOK5CSFG` (deploy tx `4c4bca721e58b4da3681d36b56450970819286dc7c337ee0bf8e218cf7a7463d`, ledger 6472707) with a vault wasm that accepts swap chains of up to 4 hops (the testnet USDC router routes use up to 4). The end-to-end test passed twice in a row on this factory; the e2e vault `CD5LPA2JF3EG5AUVAU6FKKDP2TT4VAQLWT7X2NOJ7SNTEDUVYUPLNQPK` is from the second pass. History: the 2026-12-28 demo vault `CDGZLSRD4Q5ARRT7GBSRFDEKCCYAY6K5V7L6JZGGOMJ3DIMLSWF4ZG2J` (old factory `CA6MFB…SFG`, before the oracle aggregator) showed its two public keeper fills as attempts; its balances are 0 after the owner withdrew. On the current factory the scheduled public keeper filled both runs of recurring sell order #1 on that vault (5 XLM -> testnet USDC each): tx `3ec4abde91504b237df5e56b6e3f850e6ca73aaf5af78e01690926a22be319dc` (ledger 6482922) and tx `26cb863c502b93bb71e0698c8c32effaf645c7e8ce7acb9cfbb3e9945a0cb47f` (ledger 6482934). On the earlier factory `CCE3ZFK…D5R` (retired TUSDC test token), the scheduled public keeper filled limit sell trigger #3 on vault `CDVLETVBAKKIH2OJVFR7N73DMLM27GBQYDKRKAFPOZW7KOZDFSMQ44S7` at 15:16 UTC (tx `5afeffccbaf209cf666cf136c75e76388880ca4a84dade636dc149edcd6efc82`, ledger 6472183). Those earlier fills stay in `docs/evidence.md` as history. Commit hashes in this README use the rewritten history after the 2026-12-29 cleanup; `docs/evidence.md` has the old-to-new map.

`doctor` needs the funded keeper key that `npm run demo` writes to `.env`. With the empty keys from `.env.example`, `doctor` fails four checks: factory deployed, factory config, oracle feed, and keeper funded. If no oracle source is fresh (Reflector older than 300 s and the Chainlink fallback older than 6 h, or the two fresh sources differ by more than 5%), wait for the next update and run `npm run doctor` again.

Exact evidence links:

- Full append-only proof log: [`docs/evidence.md`](https://github.com/waypoint-works/autopilot/blob/main/docs/evidence.md)
- Current factory deploy tx: [`447093e7…a00d`](https://stellar.expert/explorer/testnet/tx/447093e7b7ace563acee9ecff73968c5e6fcb90203b9a91b2b303ae80b9ba00d)
- Current factory contract: [`CBJS6WRK…GFGPE`](https://stellar.expert/explorer/testnet/contract/CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE)
- Oracle aggregator deploy tx: [`dfc349c1…a61b`](https://stellar.expert/explorer/testnet/tx/dfc349c1f5ac233a6b37dda8b656a2d7b8523a3995a7340e82e3b9784c26a61b)
- Oracle aggregator contract: [`CC6FHH…AIW`](https://stellar.expert/explorer/testnet/contract/CC6FHHC44B7YJWNWVJHJYZ7FNOK2WJMHS6BGB75IQBZ3TEKAJ34J4AIW)
- Keeper DCA fill (10 testnet USDC -> XLM, 2026-12-29): [`689a290c…c6a`](https://stellar.expert/explorer/testnet/tx/689a290cf24fca95d2401713cd76960daa5d434838999c0aa4392967043ffc6a)
- Keeper buy-the-dip fill: [`9766cc6b…a18`](https://stellar.expert/explorer/testnet/tx/9766cc6babf7c93f4acd1838daf6cfe025126b675cf0c311373adb29bbfa6a18)
- Keeper limit sell fill (5 XLM -> testnet USDC): [`468da8ec…9f6`](https://stellar.expert/explorer/testnet/tx/468da8ecf900ab9a8c7b9f30de62fcdd6a564f52888e4b1b3191c4de2edf69f6)
- Keeper stop-loss fill (5 XLM -> testnet USDC): [`2cbee4e0…14f`](https://stellar.expert/explorer/testnet/tx/2cbee4e0563213429bcf7b444ee817f8d833d1233e618402fb6d7feaa770814f)
- Railway public keeper fill on the fresh demo vault (5 XLM -> testnet USDC): [`965574b8…492`](https://stellar.expert/explorer/testnet/tx/965574b80383ec5b69a0215dbd80689faedf208133e711dc9f250a4b69937492)
- Sample rows and details: [§4 Evidence](#4-evidence-real-testnet-transactions)
- Measured testnet liquidity and demo pool settings: [`docs/testnet-liquidity.md`](docs/testnet-liquidity.md)
- Demo video (2:34, narration + music): [`demo.mp4`](https://autopilot-stellar.up.railway.app/demo.mp4) (Railway site) — source file: [`apps/web/public/demo.mp4`](https://github.com/waypoint-works/autopilot/blob/main/apps/web/public/demo.mp4) — poster: [`apps/web/public/demo.jpg`](https://github.com/waypoint-works/autopilot/blob/main/apps/web/public/demo.jpg)
- Public host guide (Railway, main host): [`docs/deploy-railway.md`](docs/deploy-railway.md)
- Public host guide (Netlify, earlier host): [`docs/deploy-netlify.md`](docs/deploy-netlify.md)
- Keeper fee and revenue model: [`docs/fee-model.md`](docs/fee-model.md)
- Run a keeper operator: [`docs/keeper-operators.md`](docs/keeper-operators.md)
- Public keeper guide and live testnet fee dashboard: <https://autopilot-stellar.up.railway.app/keepers>
- Project-run testnet keeper key 2 fill (2026-12-30; `GCXM2DAD…NL6B`, not the Railway keeper; run by the project, not an outside keeper): [`336cfe39…393a`](https://stellar.expert/explorer/testnet/tx/336cfe39a48c6e89b361cf50bcedddd918c7f7db38cd488594c8ad3ccac4393a)
- Project-run testnet keeper key 3 fills (2026-12-30; separate key `GB23QFKB…M3SZ`, four fills, `E2E PASS`; run by the project, not an outside keeper): [`2fd23265…e175`](https://stellar.expert/explorer/testnet/tx/2fd232657457c4692954ed83691438aebd32c5c0c2abad0b5f22691f1ea2e175), [`dfe30f50…961c`](https://stellar.expert/explorer/testnet/tx/dfe30f50d724192e9b89910f4bf2dbcffbb8c79515f061f43522ef6a91aa961c), [`5383fd18…d53c5b`](https://stellar.expert/explorer/testnet/tx/5383fd183563e6964fb3053a8b8f1e65580c6bb87c057ee181d2504c20d53c5b), [`cfd24d5b…7e19`](https://stellar.expert/explorer/testnet/tx/cfd24d5bc7fe91e7a4a7b1162238eaaffb9e1deba08ac06ec5b86a51f40a7e19)
- Audit readiness package (not an audit): [`docs/audit-readiness.md`](docs/audit-readiness.md)
- Smart-account path (design note plus testnet prototype): [`docs/smart-account-path.md`](docs/smart-account-path.md)
- Day-1 spike results (Aquarius router, Reflector, TTL): [`docs/spikes.md`](docs/spikes.md)

Check every proof with one command: `npm run verify`. It reads every tx hash in this README and `docs/evidence.md`, plus the contract addresses in `deployments/testnet.json`, and checks each one on testnet. It exits 1 on any failed or missing proof.

---

## 1. What it does

| Order type | What it does |
|---|---|
| **Recurring buy / sell (DCA)** | Spend or sell a fixed amount on a fixed interval. Total budget limits the order. The first run is one interval after creation. |
| **Limit sell (take-profit)** | Sell XLM when the oracle price is at or above the target. One-shot, with optional expiry. |
| **Stop-loss** | Sell XLM when the oracle price is at or below the target. One-shot, with optional expiry. |
| **Buy-the-dip (limit buy)** | Spend testnet USDC to buy XLM when the oracle price is at or below the target. One-shot, with optional expiry. |

**Who it is for:** XLM holders, testnet USDC earners, and small treasuries that want to accumulate or take profit without watching charts or handing keys to a bot.

**Hero demo:** DCA. It depends on a timer and a fixed amount, not on a testnet pool price.

---

## 2. How it works

```
wallet ──signs──> vault contract (per user) ──calls──> Aquarius router (XLM/USDC pools)
                        │
                        ├── checks rules: due time, trigger, oracle freshness,
                        │   slippage floor, balance, received >= min_out
                        └── reads ──> oracle aggregator (Reflector primary, Chainlink fallback; XLM/USD, 7 decimals)

keeper (open, untrusted) ──execute(fee_to, order_id, min_out, swap_chain_xdr)──> vault
web app (Next.js) ── reads chain + cache store (SQLite or shared Postgres), builds txs, wallet signs
```

- **Chain enforces the rule.** The vault checks every rule at execution time. Any failed check reverts the whole transaction: no partial fill, no partial state. `execute` sets a re-entrancy lock, updates the order before it calls the router, and validates the full swap chain (1–4 hops, token continuity, starts at the order's input token and ends at its output token). A new order cannot raise the factory's slippage cap.
- **Pinned factory.** The factory constructor pins the vault wasm hash, the testnet USDC SAC, Aquarius router and the oracle aggregator (`autopilot-oracle`). `create_vault(owner, max_slippage_bps, max_oracle_age_secs)` takes only those three values, so a vault cannot pick another oracle or asset. Limits: slippage 0–200 bps, oracle age 1–300 s.
- **Open keeper.** `execute` has no auth. A caller can only pass `fee_to`, `order_id`, `min_out` and the opaque swap chain. The vault fixes the router, the pair, the recipient (the owner) and the amounts in config and order state.
- **Slippage guard.** The vault computes an oracle floor: expected output at the oracle price minus the order's max slippage (default 1%, hard cap 2%). It rejects `min_out` below the floor, then measures the real `token_out` balance increase of the vault and rejects a result below `min_out`.
- **One pair, one venue, one oracle contract.** XLM + testnet USDC on the Aquarius testnet router; one oracle contract (`autopilot-oracle`, `contracts/oracle`) reads the Reflector SEP-40 external feed first (max age 300 s, normalized from 14 to 7 decimals) and the Chainlink Data Feeds testnet XLM/USD proxy (`CBUF6…K6O4`, `data_id` `017be2f5…0000`, read at 8 decimals and truncated to 7) when Reflector is stale (max age 6 h). When both are fresh they must agree within 5% (500 bps), else the aggregator returns no price and orders wait (`stale_oracle`). Testnet USDC is treated as pegged to 1 USD. No SDEX on testnet.
- **Keeper fee (bounty).** The factory pins a 25 bps (0.25%) share, capped at 100 bps. On `execute`, the vault takes the fee from `token_out` and sends it to the `fee_to` address the caller names, so any keeper can claim it. The owner must still receive at least the oracle floor after the fee, else the transaction reverts. A keeper needs a trustline for the quote asset to receive fees paid in testnet USDC; `npm run demo` and `npm run e2e` add it. See [`docs/fee-model.md`](docs/fee-model.md) for the fee and revenue model, and [`docs/keeper-operators.md`](docs/keeper-operators.md) for how any operator can run a keeper.
- **History from chain events.** Each keeper tick and each dashboard load reads `order_executed` events for the vault and adds any missing fill to the attempts table. The sync re-scans the last 120 ledgers (about 10 minutes) behind its cursor on every call, so a fill event that the RPC returns late is not skipped; duplicate fills are skipped by tx hash. A cold start or a lost cache store does not erase fills; waiting and failed rows stay in the cache store.
- **The cache store is not the source of truth.** Locally, `data/autopilot.db` (SQLite) holds vaults, orders, attempts and key-value state for fast UI reads. When `DATABASE_URL` is set, `web` and `keeper` share one Postgres database instead. Deleting the cache does not lose funds or chain state; read-only `/app?vault=<C...>` still works and the keeper rebuilds orders from the chain.

Repository map: `contracts/vault`, `contracts/factory`, `contracts/oracle`, `contracts/policy` (Rust/Soroban), `packages/sdk` (contract calls, quote, oracle, math, events), `apps/keeper` (keeper loop, SQLite/Postgres cache store), `apps/web` (Next.js UI + API routes), `scripts/` (deploy, seed, doctor, e2e, move-price, demo, monitor), `deployments/testnet.json` (public addresses), `docs/` (evidence, spikes, liquidity, fee-model, keeper-operators, audit-readiness, smart-account-path).

---

## 3. Deployed contracts (Stellar testnet)

From `deployments/testnet.json` (public addresses only, no secrets):

| Item | Address |
|---|---|
| Oracle aggregator (`autopilot-oracle`, pinned by the factory) | `CC6FHHC44B7YJWNWVJHJYZ7FNOK2WJMHS6BGB75IQBZ3TEKAJ34J4AIW` |
| Factory (current, USDC quote, pins the oracle aggregator) | `CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE` |
| Aquarius router | `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD` |
| Reflector external feed (primary, 14 decimals) | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| Chainlink XLM/USD testnet proxy (fallback, 8 decimals) | `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4` (`data_id` `017be2f55a000332000000000000000000000000000000000000000000000000`) |
| XLM (native SAC) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| USDC (official Circle testnet asset) SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| USDC issuer (testnet only, no real value) | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| Demo pool (concentrated XLM/USDC, 0.10% fee) | `CCY6DRXAKQULTNHQNNABG4A7Y6XQRK5KJM6OCY5YVCNIQIP5XLJZZPOF` |
| Fresh demo vault (read-only demo, owner `GAXGVJ…GLIDI`) | `CCPRLNVCSEPCJFBHB3DZD4INQZWBQJ7FLA5HAHFFLUCKYPU3JCTCWOP4` |
| Deployed at ledger | `6500147` (factory deploy tx ledger; oracle aggregator deploy ledger `6500146`; earlier factory `CA6MFB…SFG` and TUSDC factories `CBGZQSA…35UQ`, `CCE3ZFK…D5R` are history; see `docs/evidence.md`) |

Explorer links: `https://stellar.expert/explorer/testnet/contract/<address>` and `.../tx/<hash>`.

---

## 4. Evidence (real testnet transactions)

Full append-only log with ledger numbers: [`docs/evidence.md`](docs/evidence.md). Sample rows from the full end-to-end pass on 2026-12-29 on the current factory (vault `CD7CY6XZIYEVWN5MNAFRXI3AK76WA47AL73373FGN7GHIHY4GACRXK73`):

| What it proves | Tx hash |
|---|---|
| Factory created a vault | `d49759143771581cad350cdd15f2e21d50c55e5cd533c9adb712d813b780ff3d` |
| Keeper filled DCA order #1 (10 testnet USDC -> XLM), no manual execute call | `689a290cf24fca95d2401713cd76960daa5d434838999c0aa4392967043ffc6a` |
| Keeper filled buy-the-dip trigger #2 (testnet USDC -> XLM) | `9766cc6babf7c93f4acd1838daf6cfe025126b675cf0c311373adb29bbfa6a18` |
| Keeper filled limit sell trigger #3 (5 XLM -> testnet USDC) and paid the 25 bps keeper fee | `468da8ecf900ab9a8c7b9f30de62fcdd6a564f52888e4b1b3191c4de2edf69f6` |
| Keeper filled stop-loss trigger #4 (5 XLM -> testnet USDC) | `2cbee4e0563213429bcf7b444ee817f8d833d1233e618402fb6d7feaa770814f` |
| Owner withdrew testnet USDC | `78483eb81f58aee65914d6b7f32b17f010c2c27dff8b715a45b7548d9585c3d2` |
| Owner withdrew XLM | `4ad477b33ccd73bf7545246ec6cdb631032ae1d3135ce0aff34a475adde49f7d` |
| Railway public keeper filled demo DCA order #1 on the fresh demo vault (`CCPRLNVC…OP4`, 5 XLM -> testnet USDC) | `965574b80383ec5b69a0215dbd80689faedf208133e711dc9f250a4b69937492` |

Demo pool setup transactions (concentrated pool creation, USDC purchase and seed deposit) are recorded in `docs/evidence.md` (ledgers 6472814, 6472825, 6472827). Only tx hashes that were actually observed are listed. `npm run e2e` adds one row per step each time it passes.

Oracle aggregator and fresh demo vault rows (2026-12-29, ledgers 6500145-6500147, 6500271-6500275, 6500335, 6500406) are in the new section at the end of `docs/evidence.md`: wasm upload, aggregator deploy, factory deploy, demo vault creation, 120 XLM + 50 testnet USDC deposits, the demo DCA order and limit-sell trigger, the Railway keeper fill `965574b8…492` (ledger 6500335), and the demo-pool swap `cb05ca87…5c0` (ledger 6500406). In the same pass, e2e observed the Chainlink fallback at 06:20:32 UTC (oracle price7 `1114306` while Reflector was stale). Earlier fills on vaults `CDGZLSRD…ZG2J`, `CD5LPA2J…QPK`, `CB24SKGN…YER5` and the TUSDC factory stay in `docs/evidence.md` as history; on 2026-12-28 the keeper account `GAEHJTD72ELYGBK4UWPZPGWZYBSKFURCEKGBU32G2QWDSVYYYDNCS4FW` held 0.0388187 testnet USDC (388,187 raw) in fees from the earlier fills. Testnet USDC has no real value.

---

## 5. How to run

Requirements: Node `22.12+`. Rust with `cargo` and the pinned `soroban-sdk = 30.0.0` is needed for `npm test` (the contract tests) and to build the contracts. Stellar CLI `30.0.1` is only needed to build/deploy contracts. Without Rust, run `npx vitest run` for the SDK and keeper tests. `@stellar/stellar-sdk` is pinned to `17.4.0`.

Run steps (same as the [Quickstart](#quickstart) above; the contracts are already deployed on testnet, see §3):

```bash
npm install                 # install workspaces (sdk, keeper, web)
cp .env.example .env        # fill or leave keys empty (testnet keys only)

npm run demo                # ONE COMMAND: starts web (http://localhost:3000) + keeper
npm run doctor              # health checks; exit 1 on failure
```

`npm run demo` prints the URL, starts the Next.js app and the keeper loop together, and stops both on Ctrl+C. If `KEEPER_SECRET` is missing, the demo script (testnet only) generates a key, saves it in `.env`, and funds it with Friendbot.

Run `npm run demo` before `npm run doctor` on a fresh clone. `doctor` needs a funded account to simulate from: `KEEPER_SECRET` or `DEPLOY_SECRET` must be set in `.env`. With the empty keys from `.env.example`, `doctor` fails four checks: factory deployed, factory config, oracle feed, and keeper funded. After `npm run demo` has created and funded `KEEPER_SECRET`, `doctor` passes with 11 checks. The oracle check can also fail for a short time when Reflector is stale and the Chainlink fallback is also older than 6 h, or when the two fresh sources differ by more than 5%; rerun `npm run doctor` after the next feed update.

Only after a testnet reset (needs `DEPLOY_SECRET` and `ADMIN_SECRET` in `.env`):

```bash
npm run deploy              # build + deploy factory with official testnet USDC quote; writes deployments/testnet.json
npm run seed                # buy USDC with XLM on Aquarius, create/seed the concentrated XLM/USDC demo pool, fund the faucet reserve (idempotent)
```

`npm run deploy` reuses a wasm that is already on-chain. If testnet storage rent makes the wasm upload or factory deployment fee exceed the uint32 fee limit (429.4967295 XLM), the script switches to the Stellar CLI (`stellar`, or the path in `STELLAR_CLI`) for that step. The Stellar CLI wraps the fee in a fee bump. Stellar CLI 30.0.1 must be installed for this path; the script stops with a clear error if it is missing. The script never prints the secret.

Other commands:

```bash
npm test                    # cargo test --workspace + vitest (sdk + keeper)
npm run test:postgres       # start a temporary Postgres 17.12 and run the shared store integration test
npm run build               # build the web app (Next.js, webpack mode)
npm run dev                 # web only (port 3000)
npm run keeper              # keeper loop only
npm run verify              # check every tx hash and contract address in the docs against testnet
npm run monitor             # missed-fill / stuck-pending / stale-keeper monitor; exits 1 on findings
npm run smart-account:dry-run  # testnet-only: build smart-account swap and fee txs without sending
npm run smart-account:ticks -- --policy C...  # read-only: list smart-account tick rows (newest first)
npm run e2e                 # full testnet flow; appends rows to docs/evidence.md
npm run seed                # rebuild/top up the demo pool and faucet reserve after a testnet reset
npm run move-price -- --to 0.095    # legacy: moves the retired TUSDC standard pool only; it does not move the concentrated USDC pool
```

Env vars (names only; secrets live in `.env` which is gitignored — never commit it):

| Name | Used by | Secret? |
|---|---|---|
| `STELLAR_NETWORK` | all | no |
| `RPC_URL`, `HORIZON_URL`, `AQUARIUS_API_URL` | keeper, web, scripts | no |
| `DEPLOY_SECRET` | deploy, seed, web fee-bump sponsor when testnet rent pushes a fee past the uint32 limit (testnet only) | **yes** |
| `KEEPER_SECRET` | keeper, web tick | **yes** |
| `ADMIN_SECRET` | seed, web demo faucet reserve (sends testnet USDC, testnet only) | **yes** |
| `KEEPER_INTERVAL_MS` (default 15000), `KEEPER_DRY_RUN` (0/1) | keeper | no |
| `DEMO_MAX_ORDER_XLM` (default 1000; was 20) | keeper, web | no |
| `DATA_DIR` (default `./data`) | keeper, web | no |
| `DATABASE_URL` (optional; unset or empty = local SQLite in `DATA_DIR`; when set, `web` and `keeper` share one Postgres database and fail closed if it is down) | keeper, web, scripts | **yes (includes credentials)** |
| `DEMO_TICK_TOKEN` | web faucet and keeper tick (`npm run demo` generates it when empty) | **yes (demo only)** |
| `DEMO_ENDPOINTS` (0/1; empty = on locally, off on Vercel and Netlify) | web demo endpoints: `/api/faucet`, `/api/keeper/tick`, `/api/demo-token` | no |
| `ALERT_WEBHOOK_URL` | `npm run monitor` and the Railway web in-process monitor schedule (optional; set in Railway variables only, never in the repo; unset by default) | **yes** |
| `MONITOR_GRACE_SECS` (120), `MONITOR_PENDING_TIMEOUT_SECS` (300), `MONITOR_STALE_KEEPER_SECS` (900) | `npm run monitor` and the web monitor schedule thresholds | no |
| `MONITOR_SCHEDULE` (on by default on Railway; `0` = off, `1` = force on) | web server in-process monitor schedule | no |
| `MONITOR_INITIAL_DELAY_MS` (15000), `MONITOR_INTERVAL_MS` (900000 = 15 min) | web server in-process monitor schedule | no |
| `KEEPER_TICK_TOKEN` (24+ chars) | web `/api/keeper/tick` when the Netlify scheduled function calls it with `x-keeper-tick-token` | **yes (public host only)** |
| `SMART_ACCOUNT_TICK_ENABLED` (0/1, default 0), `SMART_ACCOUNT_POLICY`, `SMART_ACCOUNT_ADDRESS`, `SMART_ACCOUNT_SWAP_RULE_ID`, `SMART_ACCOUNT_XLM_FEE_RULE_ID`, `SMART_ACCOUNT_USDC_FEE_RULE_ID`, `SMART_ACCOUNT_FEE_RECIPIENT` (optional pinned `SMART_ACCOUNT_ROUTER`, `SMART_ACCOUNT_XLM_TOKEN`, `SMART_ACCOUNT_USDC_TOKEN`) | testnet-only smart-account tick pass (off by default) and `npm run smart-account:dry-run`; not used by the vault loop | no |

### Web app

- `/` — landing page: what Autopilot does, how it works, order types, the on-chain checks, eight real testnet transactions with explorer links, FAQ and honest limits. Links to `/app` and `/keepers`.
- `/keepers` — public keeper guide and fee dashboard. It reads `order_executed` event fees for factory vaults and Horizon signer/network-fee data, caches the result up to 60 seconds, shows the two known project-run testnet keeper keys, and lists steps to run your own keeper. It is read-only and testnet-only. The two keys are run by the project, not by outside keepers.
- Loading: the first dashboard view (vault snapshot, prices and demo-endpoint status) is prepared on the server, so `/app?vault=<C...>` arrives with data. A route loading screen shows while the server prepares it, and links warm the route on hover. The top bar shows only for actions (wallet connect, transactions, keeper tick); skeletons show only for data that loads after the page is on screen.
- Theme: light and dark mode. The page follows your system setting first, and the "Dark mode" / "Light mode" button in the header saves your choice in the browser.
- Order preview: the order form shows a plain estimate before you sign. It says whether the order would fill now or wait (target not reached, or pool quote below the slippage floor). The vault still checks the real output on-chain.
- Keeper status: the dashboard shows the last keeper try in plain words, and says whether the host has a background keeper.
- `/app` — the product dashboard: connect wallet (Varial/Freighter, xBull, Lobstr, Albedo, Hana, Rabet via Stellar Wallets Kit), create vault, deposit/withdraw XLM and testnet USDC, create DCA / limit sell / stop-loss / buy-the-dip orders, cancel, pause/resume, recent keeper attempts with tx links, live Reflector price and XLM/USDC pool price, "Run keeper now".
- Read-only mode: `/app?vault=<C...>` works with no wallet.
- Vault lookup after refresh: if the cache store has no vault for a connected wallet (for example after a refresh on the public host), the server reads the factory's vault list from the chain and returns the owner's newest vault. The dashboard also writes `?vault=<C...>` into the URL when the vault loads, so a refresh or a shared link opens it directly.
- Test funds (testnet only): shown before and after vault creation, with buttons for Friendbot XLM, USDC trustline and 500 testnet USDC from the faucet reserve. The wallet must be on Test Net; connect fails closed with a clear message when the wallet reports Main Net. The faucet needs the demo token (`DEMO_TICK_TOKEN`, generated by `npm run demo`); limits are one send per address per 10 minutes and 1,000 testnet USDC per address total, and one Friendbot call per address per 60 s. The official testnet USDC issuer is not ours, so the faucet sends USDC from the `ADMIN_SECRET` reserve account. USDC on testnet has no real value.
- Fee-bump fallback: when testnet storage rent pushes a wallet action past the uint32 fee limit (observed on `create_vault`), the web app returns an inner transaction with a low fee for the wallet to sign. `/api/tx/submit` wraps the signed inner transaction in a fee bump paid by `DEPLOY_SECRET` on testnet. The sponsor pays only for single calls that the app builds (`factory.create_vault`, or `deposit`, `withdraw`, `create_dca`, `create_trigger`, `cancel_order`, `set_paused` on a vault owned by the signer), and only up to a fixed cap of 30,000 XLM in stroops. Other transactions are rejected. Client-supplied fee-bump XDR is still rejected. The sponsor also has small limits per server instance: 10 fee bumps per address per hour and 200 per day in total; over a limit the route answers 429. The counters live in memory and reset on restart.
- Loading feedback: a thin bar at the top for wallet connect, transactions and keeper tick; skeleton cards for prices, vault and orders for data that loads after the page is on screen; and route loading screens (for example "Preparing your vault") with a moving runner while the server prepares the dashboard. All motion turns off with `prefers-reduced-motion`.
- API: `/api/health`, `/api/monitor`, `/api/state`, `/api/orders`, `/api/quote`, `/api/prices`, `/api/keeper/tick`, `/api/tx/build`, `/api/tx/submit`, `/api/faucet`, `/api/demo-token`. `/api/monitor` is a read-only missed-fill check over the cache store; it answers 503 when it finds a missed fill, a stuck pending tx, or a stale keeper. `/api/faucet` needs the `x-demo-tick-token` header that matches `DEMO_TICK_TOKEN` and runs only where demo endpoints are on; `/api/demo-token` returns the demo token only to same-origin requests from the dashboard page. These demo endpoints are off on a public host (Vercel sets `VERCEL=1`; Netlify sets `NETLIFY=true` during build and `SITE_ID` at runtime): `/api/demo-token` answers `{ "enabled": false, "token": null }`, the faucet answers 403, and the dashboard hides the faucet buttons and "Run keeper now". Set `DEMO_ENDPOINTS=1` to turn them on, or `DEMO_ENDPOINTS=0` to turn them off anywhere. `/api/keeper/tick` accepts either the demo token where demo endpoints are on, or the `x-keeper-tick-token` header that matches `KEEPER_TICK_TOKEN` (used by the Netlify scheduled function). It fails closed with 403 when neither token matches. Read-only pages do not need tokens.

---

## 6. Testnet limits and design responses

The official testnet USDC asset lives in shared Aquarius pools that trade far from the Reflector USD oracle. Measured on December 27, 2026: the standard XLM/USDC pools traded at about 0.38–0.39 USDC per XLM, while Reflector reported about 0.115 USD per XLM (dated snapshot; the live oracle moves). The router's multi-hop buy route was thin: one 10 USDC buy moved it from 9.68 to about 8.0 XLM per USDC (below the oracle floor), so the next buy waited with `price_off_market`. The classic SDEX testnet book is broken.

Our responses (details in [`docs/testnet-liquidity.md`](docs/testnet-liquidity.md)):

- **Triggers read the oracle, not pool prices.** Targets are near the live testnet price. The oracle aggregator reads Reflector first and falls back to Chainlink when Reflector is stale. The pool only executes.
- **Price-aligned demo pool.** Our demo pool is a concentrated XLM/USDC pool on the Aquarius router (0.10% fee, full range), created and seeded by `npm run seed` with 3,000 testnet USDC + 27,450 XLM at about 9.15 XLM per USDC (about 0.1093 USDC per XLM, near the oracle), funded by buying USDC with XLM on Aquarius. XLM buys route to this pool, so they clear the oracle floor with a small price-impact buffer. XLM sells route to the deep shared pool at about 0.38 USDC per XLM, far above the floor. `npm run seed` is idempotent: it checks the pool reserves are at least 80% of the seed and tops up the faucet reserve to 1,000 testnet USDC. Buys move the pool price up; on 2026-12-28 buys pushed the pool to about 0.1143 USDC per XLM (above the oracle, about 0.1118; snapshot at recording time, 2026-12-28), and the 10 USDC -> XLM quote fell below the oracle floor. A 605.8803198 XLM -> USDC swap through the demo pool (tx `719fc84b9e902b0574e57c2aea60a9bd5f6a329ce1ab70bee8f1df321cec2daf`, ledger 6483243) restored it to 3,000.1870692 testnet USDC + 27,449.4001889 XLM at 0.1092988 USDC per XLM (pool mid price on 2026-12-28; oracle about 0.1118–0.1119, a snapshot at recording time on 2026-12-28; the live oracle moves). `npm run seed` tops up reserves but does not move the price; a swap through the pool does.
- **Pool price can differ from oracle price in the UI.** The dashboard shows the XLM/USDC pool mid price next to the oracle price; on testnet USDC they can differ by a lot. The vault only enforces the oracle floor as a minimum: a fill must pay at least the floor, so a sell can receive more than the oracle and a buy waits if its route pays less.
- **Soft demo guard: `DEMO_MAX_ORDER_XLM` default 1000 XLM (was 20; raised 2026-12-29).** Over 2% slippage is impossible to accept: the vault caps max slippage at 200 bps.
- **Quote worse than the oracle floor = waiting, not a fill.** A mispriced route cannot execute an order.
- **Stale oracle or no route = waiting.** No funds move; the keeper records a waiting row and retries with 60 s backoff. The Reflector testnet feed is briefly stale between its roughly 5-minute updates; the oracle aggregator then uses the Chainlink XLM/USD feed (max age 6 h) and fails closed when both are stale or differ by more than 5%.
- **Reset safety.** `npm run deploy` + `npm run seed` rebuild everything after a testnet reset; `npm run seed` recreates the concentrated pool or tops it up; `npm run doctor` proves health. `move-price.ts` was for the retired standard TUSDC pool and does not move the concentrated pool (the router returns the existing concentrated pool for a fee tier, and its price is set by the position liquidity).

---

## 7. What is real, what is test-only, what is not built

**Real on testnet (verified with tx hashes in `docs/evidence.md`):**
- Vault + factory + oracle aggregator contracts with unit tests and invariant/fuzz-style tests (23 vault + 7 factory + 20 oracle cases = 50 Rust tests: auth, validation, timing, triggers, stale/future oracle, slippage floor, vault slippage cap, keeper fee paid and floor after fee, swap-chain validation up to 4 hops, re-entrancy lock, router-short revert, pause, cancel, double-execute, insufficient balance, buy-the-dip math, factory pinned config and limits, oracle primary/fallback freshness, 5% agreement and fail-closed cases; plus deterministic randomized property tests for floor math, DCA/fee balance invariants, pause and validation invariants, factory fee bounds and validation, and oracle freshness/agreement rules).
- Keeper loop with cache store (local SQLite fallback or shared Postgres): executes due DCA and triggered orders without manual calls, waits on stale oracle/off-market quote, backs off, never logs secrets. Keeper vault discovery reads the factory `next_salt` and derives each vault address from its salt. Filled attempts are also rebuilt from `order_executed` chain events on each tick and dashboard load.
- Oracle aggregator crate (`contracts/oracle`): 20 Rust tests cover primary freshness, fallback path, future timestamps, 5% agreement, stale/fail-closed cases, price normalization, and a randomized property test that compares 2,000 random feed states with the freshness and agreement rules.
- SDK (typed contract calls, Aquarius quote client, oracle read/normalize with Chainlink fallback constants, floor math, keeper fee math, event decode, testnet-only OpenZeppelin smart-account auth builders, views and policy tick pass)   with vitest tests (162 TypeScript tests including keeper and web helpers; `npm run test:postgres` runs 2 Postgres integration tests against a temporary Postgres 17.12 server).
- Web app with wallet connect, vault creation, deposit/withdraw, order creation/cancel, pause, attempts table, read-only mode, and a public `/keepers` page with a keeper guide and a fee dashboard from chain events (cached up to 60 seconds).
- Two project-run testnet keeper keys with testnet fills and fees: `GCXM2DAD…NL6B` (1 fill, `0.3375009` XLM fee) and `GB23QFKB…M3SZ` (4 fills, `0.4862007` XLM + `0.0412265` USDC fees). The project runs both keys; they are not outside keepers. Network fees are paid by each keeper in XLM. Testnet assets only.
- Scripts: deploy, seed, doctor, e2e, demo (and the legacy move-price for the retired TUSDC pool).

**Test-only:**
- Testnet USDC is the official Circle testnet USDC asset (issuer `GBBD47…FLA5`). It has no real value and is not a mainnet asset.
- Everything is on Stellar testnet. No mainnet deployment, no real funds.
- The web demo faucet sends 500 testnet USDC from the `ADMIN_SECRET` reserve and calls Friendbot. It needs the demo token and has per-address limits. It is not part of the product.

**Not built (stretch, after the MVP):**
- Passkey smart account (Smart Account Kit / OpenZeppelin) and delegated-auth keeper via CAP-71. A contract-level DCA policy prototype exists in   `contracts/policy` with 29 Rust tests. It implements OpenZeppelin's `Policy` trait (`stellar-accounts` pinned to commit `e330dec`, tag `v0.9.0-rc.2`) and is tested with a minimal OpenZeppelin smart account in unit tests, including fee cap and fee recipient checks on the real call contexts. Testnet-only SDK and keeper helpers can build policy-only OpenZeppelin auth payloads and   separate router swap and fee transfer transactions, with 45 focused TypeScript tests. An optional testnet-only env config (`SMART_ACCOUNT_*` in `.env.example`) and `npm run smart-account:dry-run` build and simulate both transactions without signing or sending. An opt-in testnet-only keeper tick pass runs only when `SMART_ACCOUNT_TICK_ENABLED=1` and `SMART_ACCOUNT_POLICY` is set; each tick reads the policy rule, checks the oracle, balance and quote,   sends the swap, and sends the fee after a confirmed swap. A later tick checks saved pending swap and fee transaction hashes and reads the policy `get_pending_fee` view to claim an unclaimed fee. A 300 s per-policy lock in the shared store stops two keepers from sending at the same time; a second keeper gets a `tick_locked` waiting row. A corrupt pending state stops the pass before any send, and timed-out or failed pending rows clear state for a later retry. Each tick result is saved in the `smart_account_ticks` store table (`getSmartAccountTicks`), with action, reason, swap and fee hashes, `min_out` and fee amount; repeated waiting reasons and repeated pending rows for the same transaction hash use a 60 s backoff. `npm run smart-account:ticks -- --policy C...` prints these rows newest first with swap and fee hashes, waiting reasons and failures. The read-only web view at `/operator/smart-account?policy=C...` shows the same recent rows with links to the testnet explorer. It needs a deployed smart account, policy contract and installed context rules. They only use empty signers maps (no passkey signature), are not wired to CAP-71, a deployed passkey account, or a live testnet run, and the dry run and tick pass have not been run on live testnet yet. The policy does not move the keeper fee or swap output; it is not deployed and not audited. Design note: [`docs/smart-account-path.md`](docs/smart-account-path.md); earlier sketch in `ARCHITECTURE.md` §14.
- A second pair (one factory = one pair, XLM + testnet USDC), a second venue (Soroswap needs an API key; testnet SDEX book is broken), mainnet pilot with real funds.
- One outside user group with its own vault. Existing fills are from project and test accounts; the two separate keeper keys are also project-run testnet keys, not outside keepers.
- A general event indexer. The keeper reads `order_executed` events for its vaults on each tick (see `apps/keeper/src/history.ts`); the `/keepers` page scans factory vault events for its fee view.

**Honest limits:**
- Not audited. Not mainnet-ready. The contracts have unit tests and deterministic invariant/fuzz-style tests, and an audit readiness package in [`docs/audit-readiness.md`](docs/audit-readiness.md), but no independent audit has been engaged or completed.
- Funds sit in the user's own vault contract. Only the owner can withdraw, cancel, pause or change settings, but the contract holds the funds. We do not call this a "non-custodial smart account".
- One pair (XLM + testnet USDC), one venue (Aquarius), one oracle contract (`autopilot-oracle`: Reflector primary + Chainlink fallback). Testnet USDC is treated as pegged to 1 USD for the oracle normalization; shared testnet USDC pools do not trade near that peg, so the demo uses a concentrated pool just below the oracle for buys (0.1092988 USDC per XLM on 2026-12-28; oracle about 0.1118–0.1119, a snapshot at recording time on 2026-12-28; the live oracle moves) and the shared deep pool for sells.
- Reflector's testnet feed updates about every 5 minutes. When Reflector is stale (older than 300 s), the oracle aggregator uses Chainlink XLM/USD (max age 6 h; testnet Chainlink updates were measured hours apart). When no source is fresh, or both are fresh and differ by more than 5% (500 bps), orders wait (`stale_oracle`) and `doctor` fails the oracle check. If Reflector is stale and the Chainlink round is older than 6 h, orders wait until a source is fresh again (fail closed, no fill).
- The cache store is not the source of truth. Locally, SQLite (`data/autopilot.db`) is a cache; deleting it loses waiting/failed rows (not funds or fills; fills rebuild from chain events). With `DATABASE_URL` set, one shared Postgres database serves `web` and `keeper`; it starts empty (no SQLite row migration), so old local waiting/failed rows are not copied and fills rebuild from chain events. If a set `DATABASE_URL` is down, the services fail closed and do not fall back to SQLite. `npm run deploy` + `npm run seed` are needed after a testnet reset.
- The keeper fee is 25 bps of the swap output, paid in the output token. On testnet the quote token is testnet USDC (no real value). A keeper needs a trustline for the quote asset to receive fees from sell-XLM orders.
- The keeper soft-caps sell-XLM orders at `DEMO_MAX_ORDER_XLM` (default 1000 XLM; was 20 until 2026-12-29). This is a demo guard, not a product limit.
- A Vercel deploy has no background keeper, and the demo faucet, "Run keeper now" and demo token are off on a public host by default (`DEMO_ENDPOINTS=1` turns them on). The old Netlify host (now offline, returns 503) set `KEEPER_TICK_TOKEN` for the scheduled function in `netlify/functions/keeper-tick.mts`; on Railway the `keeper` service is the public keeper. The keeper runs locally with `npm run demo` or `npm run keeper`.
- On Railway `web` and `keeper` now use one shared Postgres database through `DATABASE_URL` (set to `${{Postgres.DATABASE_URL}}`); keeper was rolled out first and web second on 2026-12-30. The shared database started empty with no SQLite row migration, so older local waiting/failed rows stay only in the old `/data/autopilot.db` volumes, which remain mounted for rollback. A partial unique index on successful attempts (`attempts(vault_id, tx_hash) WHERE result='ok'`) with `ON CONFLICT DO NOTHING` stops duplicate fill rows. Filled attempts are still rebuilt from `order_executed` chain events. To roll back, remove `DATABASE_URL` from both services and redeploy them (see [`docs/deploy-railway.md`](docs/deploy-railway.md)).
- Missed-fill monitoring reads the cache store (`npm run monitor`, `/api/monitor`, and the Railway web service schedule). It reports a due DCA run with no fill, a stuck pending tx and a stale keeper on that cache. It does not read the chain directly. On Railway the `web` service runs the check in-process: first check 15 s after server start, then every 15 min (set `MONITOR_SCHEDULE=0` to turn it off, or change `MONITOR_INTERVAL_MS`). On error findings it posts to `ALERT_WEBHOOK_URL`; set that variable in the Railway `web` service variables (not in the repo). The URL is never logged.
- Any funded account can run its own keeper without our Railway service (see [`docs/keeper-operators.md`](docs/keeper-operators.md)). There is no keeper registry or allowlist. Multiple keepers may race for the same order; only the first valid fill is paid.
- On the old Netlify host (now offline, returns 503) the keeper's SQLite cache and vault list lived in `/tmp` per instance. Each tick reads vaults again from the factory salt list, so a cold start finds them. Filled attempts rebuild from `order_executed` chain events (they appear after the first tick that scans the event window); local waiting/failed rows are lost on a cold start. The scheduled keeper runs once a minute, not every 15 s.

---

## 8. Tests

```bash
npm test              # cargo test --workspace (contracts) + vitest (sdk + keeper)
npm run test:postgres # temporary Postgres 17.12 + shared store integration test
npx vitest run        # SDK + keeper + web tests only; no Rust needed
npm run monitor  # missed-fill / stuck-pending monitor over the cache store
npm run e2e      # full testnet flow: vault, deposit, DCA fill by keeper, cancel,
                 # buy-the-dip fill, limit sell fill, stop-loss fill, withdraw;
                 # appends to docs/evidence.md
npm run build
npm run typecheck
```

`npm test` needs Rust (`cargo`) for the contract tests. Without Rust, run `npx vitest run` to run the 162 TypeScript tests (SDK, keeper and web helpers; 2 Postgres integration tests are skipped unless `TEST_DATABASE_URL` is set or `npm run test:postgres` is used).

To run the Postgres integration test without a manual database:

```bash
npm run test:postgres
```

This starts a temporary Postgres 17.12 server with the `embedded-postgres` dev dependency on a free local port in a temp folder, creates a fresh `autopilot_test` database, runs `apps/keeper/src/__tests__/postgres.test.ts`, then stops the server and removes the folder. It needs no Docker or system Postgres, prints no password or connection URL, and does not touch any other database. The test checks schema creation under one Postgres advisory lock when two services start together, shared vault/order/attempt/key-value reads, and the partial unique index that deduplicates successful attempts across services.

To use an existing dedicated test database instead, set `TEST_DATABASE_URL=postgres://...` and run `npx vitest run apps/keeper/src/__tests__/postgres.test.ts`; the test drops and recreates its tables there.

`scripts/e2e.ts` is the release gate. It creates a fresh testnet owner, sends 50 testnet USDC from the faucet reserve (the official issuer is not ours, so there is no mint), creates a vault, deposits XLM and USDC, creates a DCA buy (10 USDC -> XLM every 60 s, budget 10 USDC: exactly one run), lets the keeper fill it, checks the one-fill result (order completed, nothing left), cancels a separate long-interval DCA sell order (5 XLM, every 3600 s) that cannot be due or filled during the test, creates a buy-the-dip trigger, lets the keeper fill it, creates a limit sell trigger and lets the keeper fill it, creates a stop-loss trigger and lets the keeper fill it, then withdraws everything and asserts zero balances. Buy-direction demo orders use the 200 bps slip cap (the vault maximum) so the fill passes when the demo pool sits near the oracle floor after buys. A one-run DCA budget and the long-interval cancel order keep the test stable when the local e2e keeper and the public Railway keeper both work on the shared factory vault; the chain still rejects a second fill of the same run (`NotDue` / `OrderNotActive`). It does not move the shared USDC pools: XLM buys route to the concentrated demo pool and XLM sells route to the shared deep pool, and the vault enforces the oracle floor for every fill. It needs `KEEPER_SECRET`, `ADMIN_SECRET` and `DEPLOY_SECRET` in `.env`.

---

## 9. License

MIT. See [`LICENSE`](LICENSE).
