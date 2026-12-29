# Day-1 spikes (S1–S6): results

> **History note (2026-12-29):** these are the Day-1 spike notes from December 21, 2026. They record the retired TUSDC test token and the original Reflector-only oracle. The current release uses official Circle testnet USDC and the oracle aggregator (Reflector primary + Chainlink fallback). See `README.md` and `docs/testnet-liquidity.md`.

**Date:** 2026-12-21
**Network:** Stellar testnet, protocol 30 (RPC `https://soroban-testnet.stellar.org`, passphrase `Test SDF Network ; September 2015`)
**Status:** All six spikes ran on testnet with real transactions. S1, S2, S3, S4 and S5 pass. S6 is proven for network limits and TTL extension; the long-wait check is not practical and uses the documented limit.

> Scratch work for these spikes (test contract, keys, command logs) was kept outside the repo.
> No secret keys are recorded here. All addresses and tx hashes are public testnet values.

## Summary

| # | Question | Result | Key evidence |
|---|---|---|---|
| S1 | Aquarius router swap from a contract `sender` using `swap_chain_xdr` | **PASS** | Contract-as-sender swaps on public and seeded pools; balance delta matches return value |
| S2 | Create a pool and add liquidity from scripts | **PASS** | Pool `CAOY4YLSAT7ATBRLKBQXZXPGFSZZEGNUSRKT2ZT32IFFTAAYRLKRHMEY` created and seeded 50,000 XLM + 5,000 TUSDC |
| S3 | Reflector testnet feed: address, key format, decimals, freshness | **PASS** | Feed `CCYOZJCO...` (external CEX/DEX), `decimals = 14`, `Other("XLM")`, base USD, fresh within 300 s |
| S4 | Aquarius `find-path` fields and `swap_chain_xdr` for a contract sender | **PASS** | `success`, `swap_chain_xdr`, `amount`, `amount_with_fee`, `pools`, `tokens` verified; XDR decoded on-chain |
| S5 | TUSDC as a Stellar Asset Contract (issuer + SAC + mint) | **PASS** | SAC `CCN2YY3N...`, `decimals = 7`, minted 100,000 TUSDC |
| S6 | Soroban storage TTL needed for orders/config | **PASS (limits)** | Network max TTL = 3,110,400 ledgers (~180 days); extension tx succeeded |

## Environment used for the spikes

- Stellar CLI `30.0.1` and rust `1.91.0` with target `wasm32v1-none` (soroban-sdk `30.0.0`).
- Packages pinned in the docs: `soroban-sdk 30.0.0`, Stellar CLI `30.0.1`. The SDK build script requires `STELLAR_CLI_VERSION` when `cargo build` is called directly; `stellar contract build` works when `overflow-checks = true` is in the release profile.
- Test key `spike`: `GCI4LQTQCGOENQZMSKLWZDHPTU7XWJ6CKRCSE6GBBDAZNO6JZ74BAFOO` (funded by Friendbot).

---

## S1 — Aquarius router swap from a contract sender

### Answer

The router function is:

```rust
fn swap_chained(
    env: Env,
    user: Address,
    swaps_chain: Vec<(Vec<Address>, BytesN<32>, Address)>,
    token_in: Address,
    in_amount: u128,
    out_min: u128,
) -> u128
```

- Router: `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD`.
- Each hop is `(pool tokens sorted by contract id, pool index/hash BytesN<32>, token_out)`.
- `user` can be a contract address. The router calls `token_in.transfer(user, router, in_amount)` and pays `token_out` back to `user`.
- There is no recipient argument. Output always goes to `user` (the vault). This matches the vault design.
- The vault must authorize the router's token pull before calling the router. This is **required**; see the auth note below.

### The contract sender auth rule (important)

When contract `A` (vault) calls router `B`, and `B` calls `token.transfer(from = A, to = B, amount)`, the token requires `A`'s authorization. This is a deeper call, so `A` must call `env.authorize_as_current_contract(...)` for the token transfer **immediately before** invoking the router.

```rust
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};

env.authorize_as_current_contract(vec![
    &env,
    InvokerContractAuthEntry::Contract(SubContractInvocation {
        context: ContractContext {
            contract: token_in.clone(),
            fn_name: Symbol::new(&env, "transfer"),
            args: vec![
                &env,
                me.into_val(&env),          // vault
                router.into_val(&env),      // Aquarius router
                amount_in.into_val(&env),   // i128
            ],
        },
        sub_invocations: vec![&env],
    }),
]);
// Next call MUST be the router call.
env.invoke_contract(&router, &Symbol::new(&env, "swap_chained"), args);
```

Notes from the spike:
- `authorize_as_current_contract` applies to the **next** contract call only. A `token.balance()` call placed between the authorization and the router call consumes it, and the router call then fails with `Error(Auth, InvalidAction)`. Read balances **before** the authorization.
- Without this authorization, the simulation fails with: `[recording authorization only] encountered unauthorized call for a contract earlier in the call stack`.

### Spike contract used

A small scratch contract (`spike-router`) was deployed on testnet. It held XLM, called `swap_chained` with itself as `user`, decoded `swap_chain_xdr` (base64 SCVal) with `soroban_sdk::xdr::FromXdr` into `Vec<(Vec<Address>, BytesN<32>, Address)>`, and returned the `token_out` balance delta.

Final scratch contract: `CANHRI7W2M3KMXCGSCNCN2RSD734BZAYPZILVZXFXVOLAXTMV64NREKY`.

### Measured swaps

| Swap | Venue | Quote | Real received (raw) | Tx |
|---|---|---|---|---|
| 5 XLM → test USDC | public 4-hop route | 472,069,680 | 472,069,680 (47.206968 USDC) | `a8c1ec7373d625647023f4968b90009c1dfd2f9669c0460fd2cc222fc017785b` |
| 5 XLM → TUSDC | seeded pool | 4,984,503 | 4,984,503 (0.4984503 TUSDC) | `c3dfd1176378e486713b0e3d961f11987efd98618d662d1e75b9489a3add7f42` |
| 4,000,000 raw TUSDC (0.4 TUSDC) → XLM | seeded pool | 39,884,776 | 39,884,776 (3.9884776 XLM) | `f6fed0a2e5a077c6078bbfc28be3fb53f977e6160312f68b09ee0474ee86c2d5` |

Balance delta was measured by comparing the contract's `token_out` balance before and after the call. It matched the returned amount and the API quote in every case. A too-high `out_min` reverts with router error `2006 OutMinNotSatisfied`; insufficient `token_in` reverts with token error `10`.

Example command (sending `swap_chain_xdr` to the CLI requires **hex**, not base64):

```bash
stellar contract invoke --id $SPIKE_CONTRACT --source spike --network testnet \
  -- swap_bytes \
  --router CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD \
  --token_in CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
  --token_out CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ \
  --amount_in 50000000 --out_min 4000000 \
  --swap_chain_xdr "$(python3 -c "import base64;print(base64.b64decode(open('quote.swap_chain_xdr.b64').read().strip()).hex())")"
```

The keeper/SDK passes `swap_chain_xdr` as `Bytes` in the `execute` call. On-chain decoding with `FromXdr::from_xdr(&env, &swap_chain_xdr)` worked. `Bytes` values are 482 bytes of binary (964 hex chars) for the one-hop seeded route.

---

## S2 — Create a pool and add liquidity

### Answer

Pool creation and seeding from the CLI works on testnet with the router.

1. Tokens must be **sorted ascending by contract address** (not by symbol). With TUSDC `CCN2YY...` and XLM native SAC `CDLZFC...`, the order is `[TUSDC, XLM]`. Wrong order → error `2002 TokensNotSorted`.
2. `fee_fraction` is in 1/10,000 units. `30` = 0.30%.
3. `init_standard_pool` takes a **1 AQUA fee** (`10,000,000` raw) from the user to the new pool. The user account needs an AQUA trustline and AQUA balance. AQUA testnet asset: `AQUA:GAHPYWLK6YRN7CVYZOO4H3VDRZ7PVF5UJGLZCSPAEIKJE2XSWF5LAGER`, SAC `CDNVQW44C3HALYNVQ4SOBXY5EWYTGVYXX6JPESOLQDABJI5FC5LTRRUE`. For our spike, 2 XLM was swapped to AQUA through Aquarius to get the fee.
4. `deposit` takes `tokens` (sorted), `pool_index`, `desired_amounts` (same order as tokens), and `min_shares`.

### Measured

- `init_standard_pool(user, [TUSDC, XLM], 30)` → pool index `9ac7a9cde23ac2ada11105eeaa42e43c2ea8332ca0aa8f41f58d7160274d718e`, pool address `CAOY4YLSAT7ATBRLKBQXZXPGFSZZEGNUSRKT2ZT32IFFTAAYRLKRHMEY`.
  Tx: `104f4fd96440d41db345e2b05add2aec7b1f00d8497780b09056d8a87f223e85`
- `deposit(user, [TUSDC, XLM], pool_index, [50_000_000_000, 500_000_000_000], 0)` (5,000 TUSDC + 50,000 XLM) → shares `158113883008`.
  Tx: `37a2ad3c025e2756bcd772fe500bbe0c824f3475ee60502b614aa2e242aa6576`
- `get_pool([TUSDC, XLM], pool_index)` returns `CAOY4YLSAT7ATBRLKBQXZXPGFSZZEGNUSRKT2ZT32IFFTAAYRLKRHMEY`.
- Pool price: 0.10 TUSDC per XLM, fee 0.30%.

### Quotes on the seeded pool (Aquarius API v2 `/find-path/`, indexed immediately)

| Input | Output (raw) | Human |
|---|---|---|
| 5 XLM (`50,000,000`) | `4,984,503` | 0.4984503 TUSDC |
| 20 XLM (`200,000,000`) | `19,932,051` | 1.9932051 TUSDC |
| 10 TUSDC (`100,000,000`) | `995,015,938` | 99.5015938 XLM |
| 1 TUSDC (`10,000,000`) | `99,700,013` | 9.9700013 XLM |
| 0.4 TUSDC (`4,000,000`) | `39,884,776` | 3.9884776 XLM |

### Notes for `seed-pool.ts`

- TUSDC SAC deploy + mint need a classic trustline on the issuer recipient `G...` account before `mint` (else token error `13`: "trustline entry is missing for account"). Contracts do not need this; the router sets up `trust` for contract users.
- Pool creation needs AQUA. Add a `seed` step to swap a small amount of XLM to AQUA, or fund a dedicated holder account.
- Use exact amount strings (stroops) and keep tokens sorted by address.

---

## S3 — Reflector oracle read

### Answer

Reflector testnet feeds (SEP-40), all with `decimals() = 14`:

| Feed | Contract ID | `base()` | Assets |
|---|---|---|---|
| Stellar DEX | `CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP` | — | `Stellar(SAC address)` list |
| External CEX/DEX | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` | `Other("USD")` | `Other("BTC")`, …, `Other("XLM")`, `Other("USDC")`, `Other("EURC")` |
| Fiat exchange rates | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` | — | — |

**Use `CCYOZJCO...` (external feed) with `Asset::Other(Symbol("XLM"))` for the XLM/USD price.** Do not use the DEX feed for XLM/USD triggers: its assets are SAC tokens, not native XLM.

### Measured (2026-12-21)

- RPC `getLatestLedger`: sequence 6366282, `closeTime = 1797855066`.
- `decimals()` on all three feeds: `14`.
- `base()` on external feed: `Other("USD")`.
- `lastprice(Other("XLM"))` → `{ price: "11158471646884", timestamp: 1797855000 }`.
  - Raw 14 decimals: `0.11158471646884` USD per XLM.
  - Timestamp age at read: ~66 s (fresh, below 300 s).
  - Normalized to 7 decimals: `price7 = raw * 10^7 / 10^14 = 1_115_847` → **0.1115847 USD per XLM**.
- `lastprice(Other("USDC"))` → `{ price: "99983887556396", timestamp: 1797855000 }` = 0.9998389 USD per USDC.
- XLM/USDC cross price from the two feeds: `1_115_847 * 10^7 / 9_998_389 = 1_116_027` → ~0.1116027 USDC per XLM.

### Key finding: no XLM/TUSDC feed

Reflector has **no XLM/TUSDC** feed. The external XLM feed is priced in USD. For the vault, use the XLM/USD price as the trigger price and label the quote asset as pegged to 1 USD (TUSDC = test dollar). If we want stricter isolation, the vault can accept `oracle_asset = Other("XLM")` and `oracle_decimals` in config; `price7 = raw * 10^7 / 10^oracle_decimals`. Document this USD-pegged assumption in the README.

### Suggested normalization helper

```rust
// Feed gives decimals() = 14. Normalize to 7 decimals, round down.
// price7 = raw_price * 10^7 / 10^oracle_decimals
```
Use `checked_mul`/`checked_div`. Confirm `decimals()` at deploy/doctor time; do not hard-code 14 without checking.

---

## S4 — Aquarius `find-path` fields and `swap_chain_xdr`

### Answer

Endpoint: `POST https://amm-api-testnet.aqua.network/api/external/v2/find-path/` (no API key).

Request body (verified working):

```json
{
  "token_in_address": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  "token_out_address": "CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ",
  "amount": "50000000"
}
```

Response fields seen:

```json
{
  "success": true,
  "swap_chain_xdr": "AAAAEAAAAAEAAAAE...",
  "pools": ["CAOY4YLS..."],
  "tokens": ["native", "TUSDC:GBAKLV2P..."],
  "tokens_addresses": ["CDLZFC3...", "CCN2YY3..."],
  "amount": 4984503,
  "amount_with_fee": 4984503
}
```

- `success` is a boolean. Check it first; `false` means no route.
- `amount` and `amount_with_fee` are integers in base units (7 decimals for XLM/TUSDC). For the seeded pool they were equal; on the public USDC route they were also equal. Use `amount_with_fee` as the quote output (worst-case after fee).
- `swap_chain_xdr` is base64 XDR of an `ScVal`. It is a `Vec` of hops `(Vec<Address>, BytesN<32>, Address)`. Decoding with `soroban_sdk::xdr::FromXdr` on-chain worked.
- For the seeded route, `swap_chain_xdr` is a single hop; public routes can have 4 hops with intermediate test tokens (e.g. native → test USDC → EURC → ETH → USDC).
- Passing the XDR to `stellar contract invoke` for a `Bytes` parameter needs **hex** (base64 fails with "value is not parseable to Some(Bytes)"). The SDK can pass `Bytes::from_slice(base64_decode(...))` directly.
- Dry run: simulated `swap_bytes` succeeded for public 4-hop and seeded routes before sending. Simulation output showed router `swap` events with exact `amount` values.

### Public vs seeded quote warnings

- Reverse route on public test pools is still nonsense: 10 USDC → `16,841,879,941` raw XLM (~1,684 XLM). Do not use public test pools as a price source.
- Public XLM → USDC route for 5 XLM returned 47.206968 USDC in one run, while earlier PRD measurements showed 7.8165 USDC for the same size. The public route changes; confirm it is not used for pricing or trigger logic.

---

## S5 — TUSDC as a Stellar Asset Contract

### Measured

- Issuer account: `GBAKLV2PG5SA7OVTADGFWE6VK7HQFCBEV7M57UQT2IFA57TITIZM3HS4` (testnet only).
- Asset: `TUSDC:GBAKLV2PG5SA7OVTADGFWE6VK7HQFCBEV7M57UQT2IFA57TITIZM3HS4`.
- Deploy command:
  ```bash
  stellar contract asset deploy --asset "TUSDC:$ISSUER" --source spike --network testnet
  ```
  → SAC contract `CCN2YY3NHDWMYYEKSAL24XJBI5SRZ5E56YXEJUFRK5QOLIQK6SB3U7YZ`.
  Deploy tx: `01ce647d1a216515f2bf181849836b7cec81509686f3a6a33d67da50dad035df`.
- `decimals()` = **7**.
- Mint needs a trustline on a classic `G...` recipient. First attempt failed with token error `13` ("trustline entry is missing for account"). After `change-trust` for `TUSDC:<issuer>` on the recipient:
  ```bash
  stellar tx new change-trust --line "TUSDC:$ISSUER" --source spike --network testnet
  stellar contract invoke --id $TUSDC_SAC --source tusdc-issuer --network testnet \
    -- mint --to $RECIPIENT --amount 1000000000000
  ```
  Minted 100,000 TUSDC (raw `1,000,000,000,000`).
  Mint tx: `0e13b9c6112944ad48f03eed84616b522e202783fd23b25425b3fb6181503947`.
- `balance(id)` then returned `"1000000000000"`.
- Contract accounts can receive TUSDC through the router without a trustline (the router calls `trust` on the user contract). Only classic `G...` accounts need `change-trust`.
- Result: the issuer key is a normal testnet account. Keep it out of the repo (`.env` only). `seed-pool.ts` must do deploy + trustline + mint in the right order.

---

## S6 — Soroban storage TTL

### Measured

- Testnet ledger close time is **5 s** (observed: ledgers 6366282 → 6366627 over closeTime 1797855066 → 1797856791 = 345 ledgers in 1725 s).
- Current ledger at test: `6366627`.
- Network maximum TTL extension: **3,110,400 ledgers** (~180 days at 5 s). `stellar contract extend --ledgers-to-extend 20000000` failed with:
  `error: Ledgers to extend (20000000) exceeds network maximum (3110400)`.
- Extending the seeded pool contract instance by 1,000,000 ledgers succeeded:
  `New ttl ledger: 9476940` (about 3,110,313 ledgers ahead of the current ledger).
  Tx: `8830f0ba786fe4fcdb4ae4961f3798909ae6dde56b716a6c851b178a2a7b3e00`.
- Docs snapshot (Protocol 30, testnet): `max_entry_ttl = 3,110,400`, `min_persistent_entry_ttl = 120,960` (~7 days), `min_temp_entry_ttl = 720` (~1 hour).

### Decision for the vault

- Use **persistent** storage for `Config`, `Order(u64)`, `OrderIds`, `NextOrderId`.
- Bump TTL by **~30 days = 518,400 ledgers** on every write and on every `execute` (below the 3,110,400 max with margin).
- Do not rely on default TTL (minimum persistent TTL is only ~7 days).
- Long-wait test was not run (waiting 30 days is not practical). The TTL extension transaction above proves the extension call works on testnet; the ledger-close time and max limit are confirmed from RPC and the network error message.

---

## Recommended next steps from these findings

1. Vault `execute` must build and place the `authorize_as_current_contract` entry right before the router call, using exactly `[vault, router, amount_in]` for `token_in.transfer`. Add a unit test with `MockRouter` that calls `token.transfer(from = vault, to = router, amount)` and no auth mocks.
2. Keep `swap_chain_xdr` as `Bytes`; decode with `soroban_sdk::xdr::FromXdr` into `Vec<(Vec<Address>, BytesN<32>, Address)>` for `swap_chained`.
3. `seed-pool.ts`: issue TUSDC (trustline + mint), swap a little XLM to AQUA for the pool creation fee, `init_standard_pool` with tokens sorted by address and fee 30, then `deposit` with 50,000 XLM + 5,000 TUSDC.
4. Oracle helper: external feed `CCYOZJCO...`, `Asset::Other("XLM")`, `decimals() = 14`, normalize to 7 decimals; treat TUSDC as pegged to USD.
5. Router fee is 0.30% on the seeded pool; keeper quote check must use `amount_with_fee` and `min_out = max(quote_min_out, oracle_floor)`.
6. Add `stellar contract extend` logic in `deploy`/`seed`/`doctor` for contract instance and vault persistent keys (target ~30 days = 518,400 ledgers).
