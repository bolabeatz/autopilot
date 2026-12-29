# Testnet liquidity — measured notes

**Current release (2026-12-29):** official Circle testnet USDC quote asset, concentrated XLM/USDC demo pool, oracle aggregator (Reflector primary + Chainlink fallback), soft demo order guard `DEMO_MAX_ORDER_XLM` default 1000 XLM. See `README.md` and `docs/evidence.md` for the live state.
**Status:** Testnet only. Testnet USDC and the retired TUSDC test token have no real value.

---

## Current state (2026-12-29)

| Item | Value |
|---|---|
| Quote asset | Official Circle testnet USDC `USDC`, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`, SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (no real value) |
| Demo pool | Concentrated XLM/USDC pool on the Aquarius router `CCY6DRXAKQULTNHQNNABG4A7Y6XQRK5KJM6OCY5YVCNIQIP5XLJZZPOF` (0.10% fee, full range) |
| Seed | 3,000 testnet USDC + 27,450 XLM (about 9.15 XLM per USDC, about 0.1093 USDC per XLM, near the oracle). `npm run seed` creates or tops up the pool |
| Router | `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD` |
| Oracle aggregator | `CC6FHHC44B7YJWNWVJHJYZ7FNOK2WJMHS6BGB75IQBZ3TEKAJ34J4AIW`: Reflector SEP-40 primary (max age 300 s), Chainlink XLM/USD fallback (max age 6 h), 500 bps agreement check when both are fresh, fail closed |
| Shared pools | Shared standard XLM/USDC pools are far from the oracle (about 0.38–0.39 USDC per XLM when measured on 2026-12-27). XLM buys route to the demo pool and XLM sells route to the deep shared pool. Both must clear the oracle floor |
| Order size | `DEMO_MAX_ORDER_XLM` default 1000 XLM is a soft keeper guard; the vault still caps slippage at 200 bps |
| `move-price` | Legacy for the retired TUSDC pool only. It does not move the concentrated pool. A direct swap through the demo pool moves its price |
| Health checks | `npm run doctor` and the hosted `/api/health` compare the demo pool quote with the oracle floor |

Pool price drifts up as buys use it. If the pool sits above the oracle floor, a buy waits (`price_off_market`); the floor is working. The minimum interval, slippage cap and oracle ages are in `ARCHITECTURE.md` (note: `ARCHITECTURE.md` is the Day-1 design record).

---

## History: December 21–27, 2026 (TUSDC test token, retired)

The measurements below were taken with the team-minted TUSDC test token before the quote asset moved to official Circle testnet USDC on 2026-12-27. TUSDC is retired and has no value.

### 1. Public Aquarius testnet pools (measured)

| What we measured | Result |
|---|---|
| Aquarius testnet API | 697 pools; `POST /find-path/` works with no key |
| XLM -> test USDC | 1 XLM -> 1.5662; 5 -> 7.8165; 50 -> 76.5754; 100 -> 150.218; 500 -> 634.32 (per-XLM rate 1.566 -> 1.269; ~19% hit at 500 XLM) |
| Test USDC -> XLM | Nonsense: 1, 10, 50 USDC -> 255, 1,684, 4,109 XLM (multi-hop via test-only tokens) |
| Classic SDEX testnet book (XLM/test-USDC) | Bids near 0.13, asks near 3.33 — broken |
| Soroswap testnet API | Works, needs a free `sk_` key |

Decisions:
- Use Aquarius, small orders only. Never route on SDEX testnet.
- Do not use public test pools as a price source. Triggers read Reflector (now the oracle aggregator).
- Seed our own XLM/TUSDC pool so quotes are deterministic.

### 2. Seeded demo pool

| Item | Value |
|---|---|
| Pair | XLM (native SAC) + TUSDC (our test token, 7 decimals) |
| Pool contract | `CDJGE5DRAJ74IOKGUWVKUF3LYPBSMX7FAXPAVE3VJOSFSBHOG23LQHWB` |
| Pool index | `9ac7a9cde23ac2ada11105eeaa42e43c2ea8332ca0aa8f41f58d7160274d718e` (standard pool, 30 bps = 0.30%) |
| Router | `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD` |
| Token order (router) | `[TUSDC, XLM]` — sorted ascending by contract bytes |
| Seed targets | 50,000 XLM + 5,000 TUSDC -> 0.10 TUSDC per XLM |
| Pool creation cost | 1 AQUA (`init_standard_pool`, 7 decimals) + AQUA trustline for the seeder |
| Seed script | `scripts/seed-pool.ts` (`npm run seed`), idempotent |

How `npm run seed` decides:
- Pool missing from `router.get_pools(tokens)` -> create pool, deposit the full seed in sorted token order, save `demoPool` in `deployments/testnet.json`.
- Pool found and both reserves >= 80% of seed targets -> "pool is healthy; nothing to do".
- Pool found but one side below target -> deposit the missing amounts in the current pool ratio. The router needs balanced amounts; unbalanced deposits failed with `Error(Contract, #10)`.
- The seeder is `DEPLOY_SECRET`; TUSDC is minted by `ADMIN_SECRET` (the issuer) after a classic `ChangeTrust` on the seeder account. XLM is collected by funding fresh accounts with Friendbot and sending their XLM to the seeder (testnet only).

Observed reserves after the seed and the demo price moves (December 21, 2026):
- Reserves: 47,281.2435962 XLM, 5,288.1603367 TUSDC; pool mid price 0.1118447 TUSDC per XLM. (Reserves drift during demos; `seed` tops up when either side falls below 80% of target.)

Observed reserves after the December 22, 2026 rehearsals:
- Reserves: 47,828.2241070 XLM, 5,228.0121359 TUSDC; pool mid price 0.1093080 TUSDC per XLM.
- On December 22 the Reflector feed moved down to 0.1102 while the pool was still at 0.1118. The e2e DCA buy (10 TUSDC -> XLM) then waited with `price_off_market` (oracle floor above the pool quote) and the run timed out. `npm run move-price -- --to 0.1060` moved the pool to 0.1059957 (about 430 bps below the 0.1107585 oracle); `npm run e2e` then passed twice. This is the designed behavior: an off-market pool makes the order wait, it does not fill at a bad price.

### 3. Measured quotes on the seeded pool

Aquarius `find-path`, XLM -> TUSDC, December 21, 2026 (raw units, 7 decimals):

| Amount in | `amount_with_fee` out | Output (TUSDC) |
|---|---|---|
| 1 XLM (`10000000`) | `1115068` | 0.1115068 |
| 5 XLM (`50000000`) | `5574874` | 0.5574874 |
| 10 XLM (`100000000`) | `11148573` | 1.1148573 |
| 20 XLM (`200000000`) | `22292447` | 2.2292447 |

Price impact at 10 XLM is about 1 bps (doctor check: `10 XLM -> 11148573 raw TUSDC, price impact 1 bps`). Demo orders were 5–20 XLM.

Measured again on December 22, 2026 after the two e2e rehearsals: doctor check `demo pool quote: 10 XLM -> 10895745 raw TUSDC, price impact 1 bps`; oracle price7 `1112237`, age 193 s.

### 4. Reflector oracle (triggers use this)

| Item | Value |
|---|---|
| Feed | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` (external feed, USD base, `Asset::Other("XLM")`, 14 decimals) |
| Normalization | `price7 = raw * 10^7 / 10^decimals`, 7 decimals, quote per 1 XLM |
| TUSDC handling | Treated as pegged to 1 USD for normalization (testnet only) |
| Freshness rule | max age 300 s; reject timestamps more than 60 s in the future |
| Observed | price7 `1111441` (0.1111441 TUSDC per XLM), age 130 s; testnet feed updates about every 5 minutes |

If the feed is older than 300 s, the vault rejects the execution, the keeper records `waiting: stale_oracle`, the UI shows the `Stale — orders wait` pill and the line "Stale oracle: no order can fill until the price updates (Reflector updates about every 5 minutes).", and `doctor` fails its oracle check until the next update. Since 2026-12-29 the oracle aggregator falls back to the Chainlink XLM/USD feed (max age 6 h) when Reflector is stale; see `README.md`.

### 5. Reset and demo steps (TUSDC history)

When testnet resets (or the pool is empty):

```bash
npm run deploy      # rebuild factory + TUSDC SAC; writes deployments/testnet.json
npm run seed        # create the pool (or top it up) and save demoPool
npm run doctor      # health checks; wait for a fresh oracle update if needed
```

Trigger demo (stop-loss / limit sell):

```bash
npm run move-price -- --to 0.095    # move the pool price down (sell XLM) or up (buy XLM with TUSDC)
npm run move-price -- --to 0.111
```

`move-price` swaps in the demo pool through `router.swap_chained` using `DEPLOY_SECRET` (testnet only). It sizes the swap with the constant-product formula (0.30% pool fee) and an Aquarius quote, and iterates up to 3 times to land within 50 bps of the target (override with `--tolerance-bps`). Remember: triggers compare the **Reflector** price, not the pool price. The pool is where the swap executes; if the pool quote is worse than the oracle floor, the order waits (`price_off_market`) instead of filling.

Observed on this deployment: `--to 0.111` landed 0.1110022; `--to 0.108` landed 0.1079977; `--to 0.1060` landed 0.1059957 (tx `6d8c726e91eb96cd5aa521f2b742d0c6cda7ee8e1ec317ad0b4c20bec8325a74`). After a testnet reset, re-run `npm run e2e` and re-record evidence in `docs/evidence.md`.

Before a rehearsal, compare the pool mid price (app price strip, `doctor` quote, or `move-price` output) with the Reflector oracle. Buy-XLM orders (DCA buy, buy-the-dip) fill only when the pool is at or below the oracle within the order's slippage cap; sell-XLM orders (DCA sell, limit sell, stop-loss) fill only when the pool is at or above the oracle within the cap. If the oracle has drifted, run `npm run move-price -- --to <TUSDC per XLM>` to bring the pool back.

## Update 2026-12-27: official testnet USDC quote asset

The quote asset moved from the team-minted TUSDC test token to the official Circle testnet USDC asset (`USDC`, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`, SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`; testnet asset, no real value). The earlier TUSDC factory `CCE3ZFK…D5R`, its pool and its vaults stay on chain and in `docs/evidence.md` as history.

Measured on December 27, 2026:

- The shared standard XLM/USDC pools on the Aquarius testnet router trade far from the Reflector USD oracle: 0.10% pool `CCGFVAHV…3OMU` about 0.384 USDC per XLM, 0.30% pool `CAYBMZYJ…5DJN5B` about 0.393, 1.00% pool `CDVB6O3W…MOTOD` about 0.387, while Reflector reported about 0.115 USD per XLM. `init_standard_pool` with fee 30 returned the existing shared pool, so a team-seeded standard pool cannot be created for this pair.
- The router's multi-hop buy route (4 hops) was thin: 10 USDC -> XLM quoted 96.84 XLM before a buy, then 79.96 XLM after one 10 USDC buy, below the oracle floor (about 85.97 XLM at 100 bps). The next buy order waited with `price_off_market`. The first two USDC e2e attempts failed on this step.
- Fix: the vault wasm now accepts swap chains of up to 4 hops (`MAX_SWAP_HOPS = 4`; the old limit was 3), and `npm run seed` creates a concentrated XLM/USDC pool on the Aquarius router (0.10% fee, tick spacing 20) and deposits 2,000 testnet USDC + 18,000 XLM through the router (full-range position, price about 9.15 XLM per USDC, about 0.1111 USDC per XLM). The USDC was bought with XLM on Aquarius (about 5,518 XLM for about 2,000 USDC at the testnet market price).
- Result: XLM buys route to the concentrated pool (about 8.95 XLM per USDC for 10 USDC, above the oracle floor) and XLM sells route to the deep shared pool (about 0.38 USDC per XLM, far above the floor). `npm run e2e` passed twice in a row on the new factory `CA6MFB…SFG` (vault `CD5LPA2J…QPK` on the second pass).
- The concentrated pool price drifts down as buys use it (constant product on the full-range position). With 2,000 USDC seeded, the buffer above the 100 bps floor is about 1.2% of price, roughly 100 USDC of net buys before buys start to wait again. `npm run seed` tops the pool up only when reserves fall below 80% of the seed. The current release seeds 3,000 testnet USDC + 27,450 XLM (see "Current state" above).
- `move-price.ts` was written for the standard TUSDC pool (deposit/withdraw quote to move reserves). It does not move the concentrated pool and is kept only for the retired TUSDC pool.
