# Audit readiness package

**Status: not an audit.** No independent auditor has been engaged. No audit report,
attestation or audit letter exists for Autopilot. This document is the package we can
hand to an auditor, plus the gaps we already know about.

**Testnet only. No mainnet deployment. No real funds.**

## 1. What to audit

| Area | Files | Notes |
|---|---|---|
| Vault | `contracts/vault/src/lib.rs`, `errors.rs`, `math.rs`, `oracle.rs`, `types.rs`, `test.rs` | Holds funds, stores orders, checks rules, calls the router, pays keeper fees. |
| Factory | `contracts/factory/src/lib.rs`, `test.rs` | Pins vault wasm hash, quote asset, router, oracle and keeper fee rate; creates one vault per owner. |
| Oracle aggregator | `contracts/oracle/src/lib.rs`, `test.rs` | Reads Reflector primary and Chainlink fallback; normalizes to 7 decimals; fails closed. |
| SDK | `packages/sdk/src/contracts.ts`, `quote.ts`, `oracle.ts`, `math.ts`, `events.ts` | Builds calls, reads quotes/prices, computes floors, decodes events. |
| Keeper | `apps/keeper/src/loop.ts`, `chain.ts`, `decide.ts`, `history.ts`, `db.ts` | Open keeper loop, quote/floor checks, resend/flight rules, cache store. |
| Scripts | `scripts/deploy.ts`, `seed-pool.ts`, `doctor.ts`, `e2e.ts`, `verify.ts` | Deployment and testnet release gate. |
| Web signing helpers | `apps/web/lib/client-tx.ts`, `fee-bump.ts`, `apps/web/app/api/tx/*` | Transaction building, sponsor fee-bump allowlist and quotas. |

Deployed testnet addresses are in `deployments/testnet.json`. The current factory is
`CBJS6WRKGVWAZIQFGF7VOIWLQMBMSNYSXZQKFQ7YGHDHQUR5SP2GFGPE`; the oracle aggregator is
`CC6FHHC44B7YJWNWVJHJYZ7FNOK2WJMHS6BGB75IQBZ3TEKAJ34J4AIW`.

## 2. Security model and invariants

The keeper holds no funds and has no privileged role. Every value-moving path is
checked inside the vault.

| # | Invariant | Where enforced |
|---|---|---|
| I1 | Only the owner can withdraw, cancel, pause, or change slippage. | `owner.require_auth()` on owner calls. |
| I2 | Withdrawals go only to the owner. | Hard-coded recipient in `withdraw`. |
| I3 | Only the pinned router is called. No arbitrary contract call. | `Config.router`; one fixed call shape. |
| I4 | Orders use only the pinned XLM/quote pair. | `check_pair`, `check_single_asset`. |
| I5 | Output is at least the oracle floor and at least `min_out`. | Floor math, `min_out` check, balance delta. |
| I6 | Owner net after keeper fee stays at or above the oracle floor. | `net < floor` reverts. |
| I7 | No order spends more than its remaining budget. | `Order.remaining_in`. |
| I8 | DCA runs at most once per interval. | `next_run_at` advances before the external call. |
| I9 | Triggers need a fresh oracle price and the right side. | Oracle timestamp + trigger check. |
| I10 | Paused vault moves no order funds. | `Config.paused` check in `execute`. |
| I11 | Swap chain starts at `token_in`, links hop by hop, ends at `token_out`, max 4 hops. | `validate_swap_chain`. |
| I12 | A re-entrant `execute` fails. | Instance `Locked` flag, reverted with the transaction. |
| I13 | Oracle fails closed when both sources are stale or disagree by more than 5%. | `contracts/oracle/src/lib.rs`. |
| I14 | Factory limits: slippage <= 200 bps, oracle age <= 300 s, keeper fee <= 100 bps. | Factory constructor and `create_vault`. |
| I15 | The keeper can name only `fee_to`, order id, `min_out`, and an opaque route. It cannot pick recipient, token or amount. | `execute` arguments and vault state. |

## 3. Trust assumptions

- Stellar/Soroban host implementation and the Protocol 27 auth model.
- XLM SAC and official Circle testnet USDC SAC addresses (the vault hard-codes the
  testnet XLM SAC address).
- Aquarius router behavior for `swap_chained` and its auth sub-invocation.
- Reflector SEP-40 external feed and Chainlink Data Feeds proxy, including their
  timestamps and values. Testnet USDC is treated as pegged to 1 USD.
- Owner key security and the wallet or smart account that signs owner actions.
- Off-chain keeper availability. An offline keeper delays fills but cannot move funds.
- Sponsor secret (`DEPLOY_SECRET`) only pays testnet fee bumps inside the allowlisted
  route and fixed cap.

## 4. Known findings and pre-audit gaps

These are deliberate limits or open items. They are not an audit result.

1. **Not mainnet-ready.** `Vault::__constructor` uses `XLM_SAC_TESTNET` directly. A
   mainnet deployment needs a code change and a new factory, not only new addresses.
2. **One pair, one venue, one oracle.** The factory pins one quote asset, one router and
   one oracle. There is no multi-pair or multi-venue selection today.
3. **Testnet USDC peg.** The oracle normalizes XLM/USD and treats testnet USDC as 1 USD.
   That is a testnet assumption. Mainnet USDC depeg or oracle-source selection needs
   its own review.
4. **No upgrade path or admin.** Contracts are immutable after deploy. A bug needs a new
   deployment. This is a safety trade-off, but owners must know it.
5. **Keeper races.** Two keepers can submit the same order. The chain picks one winner;
   the other pays its network fee and gets `OrderNotActive`, `NotDue`, or a similar
   revert. That is expected, not a fund loss, but it is operator cost.
6. **Arbitrary `fee_to`.** The caller names any address. The fee is still paid from
   swap output, and owner net must clear the oracle floor. An auditor should confirm
   there is no path where a keeper redirects principal.
7. **Off-chain sponsor quotas are in memory.** The web fee-bump sponsor resets its
   per-address and daily counters on restart. It is testnet-only and allowlisted.
8. **Smart-account path is not production-ready.** See `docs/smart-account-path.md`. A
   testnet-only DCA policy prototype exists in `contracts/policy` with 29 Rust tests.
   It implements OpenZeppelin's `Policy` trait (`stellar-accounts` pinned to commit
   `e330dec`, tag `v0.9.0-rc.2`) and has unit tests through a minimal OpenZeppelin smart
   account's real auth path. Testnet-only SDK and keeper helpers can build policy-only
   OpenZeppelin auth payloads and separate swap and fee transfer transactions, with 45
   focused TypeScript tests. An optional testnet-only env config loads the smart account,
   swap rule, XLM and USDC fee rules, pinned router and tokens, fee recipient, an
   explicit `SMART_ACCOUNT_TICK_ENABLED` flag and policy contract address;
   `npm run smart-account:dry-run` builds both transactions without signing or sending.
   An opt-in keeper tick pass runs only when `SMART_ACCOUNT_TICK_ENABLED=1`; it reads the
   policy rule and views, sends the swap, and sends the fee after a confirmed swap.
   `npm run smart-account:ticks -- --policy C...` and the read-only web page
   `/operator/smart-account?policy=C...` list saved tick rows with swap and fee hashes,
   waiting reasons and failures. A 300 s per-policy lock in the shared store stops two
   keepers from sending at the same time; keepers with separate stores can still race and
   the policy rejects the duplicate claim on chain.
   They are not wired to CAP-71 or a deployed passkey account; they are not deployed, and
   the dry run and tick pass have not run on live testnet.
   The policy does not move the keeper fee or swap output, and the path is not audited.
   Do not include it in a mainnet audit until the client path, live account flow,
   tested transfer path and audit exist.
9. **No independent external user group yet.** Existing fills come from project and
   test accounts, including two separate project-run testnet keeper keys. Those two
   keys are run by the project, not by outside keepers.
10. **No audit of dependencies or infrastructure.** Railway, Postgres, web hosting and
    the Aquarius/Soroswap APIs are outside the contract audit unless separately scoped.

## 5. Checks to run before an audit handoff

```bash
# Rust contract tests (78 tests: 50 vault/factory/oracle + 28 policy prototype)
PATH="$HOME/.cargo/bin:$PATH" npm run test:contracts

# TypeScript tests (SDK, keeper, web)
npx vitest run

# Shared Postgres integration test, temporary server
npm run test:postgres

# Static checks and production build
npm run typecheck
npm run build

# Testnet proof check (needs network; no secrets printed)
npm run verify
```

Current local results on 2027-01-01: 79 Rust tests passed (50 vault/factory/oracle +
29 policy prototype); 162 TypeScript tests passed with 2 Postgres tests skipped unless
`npm run test:postgres` is used; typecheck and web build passed. `docs/evidence.md` is
the append-only proof log.

## 6. Questions for the auditor

- Can any caller other than the owner move vault principal or change the owner?
- Can a malicious `swap_chain_xdr` make the vault call an unintended contract or spend
  a different token?
- Can reentrancy through a token or pool callback re-enter `execute` or skip the lock?
- Is the floor math correct for both sell-XLM and buy-XLM, including rounding, the fee
  deduction, and the 200 bps cap?
- Can a stale, future, missing, or disagreeing oracle source produce a fill?
- Does the factory pin all safety-critical addresses and limits for every vault?
- Does the fee path pay only from swap output and preserve the owner floor after fee?
- Do the sponsor allowlist, caps, and route checks reject arbitrary transactions?
- What breaks if the router returns less than `min_out` or reverts mid-swap?
- Are storage TTL bumps sufficient for orders and config over their intended lifetime?

## 7. Handoff checklist

- [ ] Freeze commit hash and record it in the audit engagement.
- [ ] Provide `contracts/`, `packages/sdk/`, `apps/keeper/`, `scripts/` and
  `deployments/testnet.json`.
- [ ] Give the auditor the testnet factory and oracle addresses, plus sample fills in
  `docs/evidence.md`.
- [ ] State clearly that mainnet is out of scope until the hard-coded testnet XLM SAC
  is replaced and re-reviewed.
- [ ] Decide whether the web sponsor and off-chain keeper are in scope.
- [ ] Publish the audit report and fixes before any mainnet pilot.
