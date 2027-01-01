# Smart-account path (design note plus testnet prototype)

**Status: design note plus one testnet-only contract prototype wired to OpenZeppelin's
`Policy` trait in tests, with testnet-only SDK/keeper auth builders for the swap and
fee calls. No deployed smart account, passkey flow, or deployment exists. Nothing here
is audited.**
A DCA policy prototype is in `contracts/policy` (see Prototype slice below). It uses
OpenZeppelin's `stellar-accounts` policy interface, not CAP-71. The current product
still uses a per-user Autopilot vault. Users must deposit into that vault today. This
note scopes the path that removes that step.

## Goal

Let a user keep funds in their own smart wallet and authorize an Autopilot rule
contract to trade for them. The user signs one rule. A keeper later executes inside the
rule. The user does not move funds into a new vault.

## What the current vault does

- `contracts/vault` holds XLM and testnet USDC.
- The owner deposits, withdraws, creates orders, cancels, and pauses.
- `execute` is open. Any keeper can call it, and the vault checks the rule on-chain.
- Factory creates one vault per owner with pinned router, oracle and quote asset.

The current vault is already a contract wallet in behavior, but it is a separate
contract from the user's wallet. Moving funds into it is the extra step.

## Prototype slice (2026-12-31)

Status: testnet-only contract-level prototype, wired to OpenZeppelin's `Policy` trait
in tests, not deployed, not audited. No real funds.

- Code: `contracts/policy` (`autopilot-smart-policy`, contract `SmartAccountDcaPolicy`).
- Dependency: `stellar-accounts` pinned to OpenZeppelin `stellar-contracts` commit
  `e330dec8ca6091cb837e7ce86ac49cf4e006f4b7` (tag `v0.9.0-rc.2`), which uses
  `soroban-sdk` 30. The crates.io 0.8.0 package uses `soroban-sdk` 28 and is not used.
- Scope: one order type (DCA) for one smart account per policy contract.
- The constructor pins the testnet XLM SAC and testnet USDC SAC, router, oracle, max
  slippage, max oracle age and keeper fee rate (at most 100 bps). It rejects a quote
  asset other than testnet USDC and a fee rate above 100 bps.
- `create_dca`, `cancel_rule` and `set_paused` require the smart-account address. The
  rule stores one pair, amount per run, total budget, interval, expiry, slippage cap,
  one allowed keeper fee recipient and status. The account or the policy contract itself
  cannot be the fee recipient.
- **OpenZeppelin wiring.** `SmartAccountDcaPolicy` implements the `stellar-accounts`
  `Policy` trait (`install`, `enforce`, `uninstall`). `install` and `uninstall` require
  smart-account auth and accept only `CallContract` context rules for the pinned router
  (swap) or the pinned XLM/USDC token contracts (fee transfer). Other rule types,
  duplicates and a different smart account are rejected.
- **Swap check.** On a router `swap_chained` auth context, `enforce` reads the real
  five call arguments (`user`, `swaps_chain`, `token_in`, `in_amount`, `out_min`). It
  checks the configured smart account, installed rule, pinned router, function, input
  token, exact input amount, pair, 1-4 hop swap chain, due interval, expiry, pause,
  oracle freshness and slippage floor, and the account token balance. It caps the fee at
  the configured bps of `min_out` and requires `min_out` minus that cap to stay at or
  above the oracle floor. It then advances the remaining budget and next run, completes
  the rule when the budget cannot pay for another run, and stores one pending fee
  allowance for that run.
- **Fee check.** On a token `transfer` auth context for the pinned XLM or USDC token,
  `enforce` reads `from`, `to` and `amount`. It checks the smart account as sender, the
  rule's allowed fee recipient, a positive amount at or below the cap, the pending
  output token, and one claim per run. Pause, expiry and rule status do not block a fee
  claim for a run that already passed `enforce`. The policy checks the call context; it
  does not move tokens.
- **SDK and keeper auth support (testnet-only).** `packages/sdk/src/smart-account.ts`
  builds the OpenZeppelin `AuthPayload` (empty `signers` map and one context rule ID),
  the router `swap_chained` auth entry (five arguments, swap rule ID), the separate token
  `transfer` fee auth entry (three arguments, fee rule ID), and prepared transactions
  that attach each entry. The transaction builders reject a non-testnet passphrase.
  `apps/keeper/src/smart-account.ts` exports `submitSmartAccountSwap` and
  `submitSmartAccountFeeTransfer`. Each builds one transaction, generates a fresh
  positive i64 nonce, defaults `signatureExpirationLedger` to latest ledger + 100, signs
  the envelope with the keeper key and submits. The fee transfer is a separate
  transaction and is not sent automatically after a swap.
- **Env/config and dry run (testnet-only).** `apps/keeper/src/smart-account-env.ts`
  loads optional `SMART_ACCOUNT_*` values: smart account, swap rule ID, XLM and USDC fee
  rule IDs, router, XLM/USDC token contracts and fee recipient. It rejects a non-testnet
  network, unpinned router or token addresses, duplicate rule IDs and a fee recipient
  equal to the smart account. `npm run smart-account:dry-run` reads this config, fetches
  a testnet Aquarius quote for XLM or USDC in, and builds and prepares both the swap and
  fee transactions. It uses `KEEPER_SECRET` only for the source public key; it does not
  sign or send either transaction.
- **Opt-in keeper tick pass (testnet-only).** `apps/keeper/src/smart-account-tick.ts`
  adds one smart-account pass per keeper tick, behind the explicit
  `SMART_ACCOUNT_TICK_ENABLED=1` flag and `SMART_ACCOUNT_POLICY` in the same env file.
  With the flag off (the default) the tick loop does not load this config and does not
  call any smart-account view or helper. With the flag on, each tick reads the policy
  `get_config`, `get_rule`, `is_paused` and `get_pending_fee` views, checks that the env
  values match the policy, then checks rule status, expiry, due time, pause, oracle
  freshness, smart account balance and a fresh Aquarius quote against the rule's floor
  after the policy keeper fee. When all checks pass it sends the router swap with the
  swap rule ID; only after a confirmed swap does it send the separate token fee transfer
  with the fee rule ID for the output token. It rejects a non-testnet passphrase before
  any RPC call. The pass runs after the vault loop and does not write vault attempt
  rows. It records each result in the keeper store `smart_account_ticks` table (policy,
  smart account, time, action, reason, swap hash, fee hash, `min_out`, fee amount), and
  `getSmartAccountTicks(policy, limit)` lists rows newest first. `npm run smart-account:ticks -- --policy <C...>` (or set `SMART_ACCOUNT_POLICY`) prints these rows newest first with time, action, reason, swap hash, fee hash, `min_out` and fee amount; `--limit` defaults to 20.   It reads the same store as the keeper (SQLite `DATA_DIR` or `DATABASE_URL`) and does not change data. A read-only web page at `/operator/smart-account?policy=<C...>` shows the same recent rows with action, reason, swap hash, fee hash and amounts, with links to the testnet explorer; it rejects a non-testnet network env.   Repeated waiting rows
  with the same reason and repeated `swap_pending` or `fee_pending` rows for the same transaction
  hash use the same 60 s backoff as the vault attempts path. A new pending hash is saved at once.
  Before a new swap, a
  later tick checks any pending swap or fee transaction hash
  saved in the keeper key/value store. If the pending swap is confirmed, the tick clears
  its state and claims any unclaimed fee from `get_pending_fee`. If the pending swap or
  fee failed, the tick clears its state and records a `swap_failed` or `fee_failed` row
  for a later retry. If it is still not found after 300 s, the tick clears its state and
  records a waiting timeout row for a later retry. A corrupt pending state stops the pass
  with `rpc_error` before any send. Pending state also saves the swap hash and the known
  `min_out` and fee amount, so fee pending and recovered rows keep both hashes and the
  amounts when known. An unclaimed fee from an earlier run
  is claimed with the fee rule for its token, after the tick checks that its token is
  pinned and its recipient matches the env. A pending swap or fee is not sent again
  until its saved hash resolves or times out.
- The old unauthenticated model entries `enforce` and `enforce_fee` were removed. Only
  the OpenZeppelin `Policy` entries, rule actions and views are public.
- Tests: 29 Rust tests in `contracts/policy/src/test.rs`. They cover constructor limits
  and the testnet pair, account auth, create/cancel/pause, fee recipient validation,
  config slippage cap and minimum amounts, sell and buy floor math, DCA runs and
  completion, rule replacement, wrong call shape, bad and multi-hop chains, stale and
  future oracle, expiry, exact oracle age (300 s), exact future time tolerance (60 s)
  and exact expiry (`now == expires_at`) boundaries, low balance, no-rule fail-closed,
  fee caps, net-after-fee floor, one-time fee claims, fee claim after completion,
  replacement of an unclaimed fee allowance, failed swaps without a fee allowance,
  buy-side fee checks, zero fee, the `get_pending_fee` view, deterministic floor
  invariants, and five OpenZeppelin tests. The OpenZeppelin tests
  use a minimal test smart account with real `do_check_auth`, policy-only context rules
  and real host auth entries. They check install/uninstall validation, a swap and USDC
  fee transfer through the account auth path, and an XLM fee transfer through the XLM
  fee rule auth path (fee before swap, fee above cap, valid fee claim, and rejection of
  a second claim). They also check rejection of a swap before due and below the floor
  without advancing the rule. One cross-layer test decodes the same payload fixture that the
  SDK test checks against   `buildOpenZeppelinAuthPayload(2)` with the contract's Rust
  `AuthPayload` type, then re-encodes it. Added 45 focused TypeScript tests: 7 in
  `packages/sdk/src/__tests__/smart-account.test.ts`, 4 in
  `apps/keeper/src/__tests__/smart-account.test.ts`, 5 in
  `apps/keeper/src/__tests__/smart-account-env.test.ts`, 3 in
  `apps/keeper/src/__tests__/smart-account-dry-run.test.ts`, 21 in
  `apps/keeper/src/__tests__/smart-account-tick.test.ts`, 2 in
  `apps/keeper/src/__tests__/smart-account-ticks.test.ts`, and 3 in
  `apps/web/lib/__tests__/smart-account-ticks.test.ts`. They check the payload
  layout and shared fixture, swap and fee call arguments, one auth entry per
  transaction, the testnet passphrase guard, keeper nonce and expiration defaults,
  signing, submission through a mock RPC server, env field validation, the tick flag
  and policy requirement, and pinned testnet values. The dry-run tests use a mock RPC
  server and a mock Aquarius quote and check that both transactions are built with no
  signatures and no send call. The tick tests use a mock RPC server and mock Aquarius
  quote to check one swap plus fee with the env rule IDs for both token directions,
  blocked cases (not due, paused, stale oracle, expired, no rule, low balance,
  off-market quote, config mismatch), no fee after a failed swap, the disabled flag,
  the non-testnet rejection before RPC calls, and that `tick` runs the pass only when
  the smart-account option is provided. The tick tests also cover recovery: a saved
  pending swap that confirms and then claims its unclaimed fee, a still-pending swap
  that waits without a new send, a failed pending swap that clears its state, an
  unclaimed fee claimed even when the rule is not due, a pending fee transaction that
  waits then clears, a failed pending fee transaction that retries on a later tick, a
  failed fee claim that retries on a later tick, timed-out pending swap and fee states,
  a corrupt pending state that stops the pass, a pending state save failure row, and that one
  result row is saved with hashes, amounts, waiting reason, or failure reason, and that
  the same waiting reason is skipped within 60 s and saved again after 60 s or when the
  reason changes. Repeated `swap_pending` and `fee_pending` rows for the same hash are
  skipped within 60 s and saved again after 60 s; a new pending hash is saved at once.   The keeper store test checks that `smart_account_ticks` rows are
  filtered by policy and listed newest first, and that `kv_locks` locks are exclusive,
  expire and release only for the owner. Tick tests check that a held lock stops a
  second keeper (`tick_locked`) and that two concurrent ticks share one per-policy lock
  so only one sends. The CLI view tests check policy and limit
  parsing and formatting of swap and fee hashes, waiting reasons and failures. The web
  view tests check query and env parsing, the testnet-only guard, loading recent rows and
  amount formatting.
- **Still unwired / limits.** No deployment and no testnet transaction. The smart
  account in tests is a minimal test contract, not a passkey account from Smart Account
  Kit. The owner admin flow for `create_dca`, `cancel_rule` and `set_paused` is not wired
  to a passkey context rule or `execute`; tests mock the smart-account auth for those
  actions. The SDK/keeper auth helpers use only policy-only rules with an empty signers
  map; they do not sign with a passkey, do not use a passkey verifier, and run only in
  the opt-in tick pass and dry run. Optional smart-account env vars exist, but there is no
  deployment data or installed-account proof yet; callers must supply the real smart
  account, rule IDs, router, token, recipient and rule state. The tick pass is wired
  behind `SMART_ACCOUNT_TICK_ENABLED=1`, but it has not run against a live smart account
  or policy contract: both must be deployed and their context rules installed first.
  Its tests use a mock RPC server and a mock Aquarius swap chain, not a live testnet RPC
  or real Aquarius router. The pass does not write vault attempt rows; it writes result
  rows to the `smart_account_ticks` table, and pending swap and fee transaction hashes
  live in the existing keeper key/value store. The tick pass takes a 300 s per-policy
  lock in that store (`kv_locks`) before it reads pending state or sends. A second keeper
  that shares the store gets a `tick_locked` waiting row instead of sending; keepers with
  separate stores can still race on chain, where the policy rejects the duplicate swap
  or fee claim. If a keeper dies after a send before it saves the hash, the duplicate is
  still rejected on chain. The dry-run command makes read-only testnet RPC and
  Aquarius calls when run; it has not been run on live testnet because no smart account
  or policy is deployed. The fee transfer helper is separate and does not run
  automatically after a swap; the caller must check swap success first.
  There is no real Aquarius call in the policy auth-path test: the mock router only
  checks the user auth and returns `out_min`, and the mock token and oracle sit at the
  testnet addresses. The policy does not move swap output or the fee, and it does not
  check received swap output. The fee cap uses `min_out`, not the actual swap output;
  an unclaimed fee allowance stays claimable after completion or cancel until claimed
  or replaced by a later run. Signer/passkey verification, passkey recovery, CAP-71 delegation,
  live testnet proof and audit are still not built. Do not deploy this contract as is.
  No deployment and no real funds.

## Option A: CAP-71 delegated auth for a custom smart account

CAP-71 is Final and part of Protocol 27. It has two parts. The relevant part for this
path is CAP-71-01, authentication delegation for custom accounts.

- A custom smart account implements `__check_auth`. Inside it, it can call
  `delegate_account_auth(address)` to hand authentication to another contract.
- The delegated address receives the same signature payload and the same authorization
  context as the top-level account.
- The client sends `SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES` with the delegated
  signature in the authorization entry.
- `get_delegated_signers_for_current_auth_check` lets the account read the delegated
  signer list. The account must verify that each signer belongs to it and call
  `delegate_account_auth` for each one.

Proposed flow:

1. The smart account holds the funds. A passkey or another signer owns the account.
2. The user signs a rule contract call to create an order. The rule contract stores the
   order for that smart account: pair, amount, schedule or trigger, slippage, expiry.
3. The keeper builds the swap for the smart account. The account auth entry delegates
   to the Autopilot policy contract.
4. The smart account's `__check_auth` calls `delegate_account_auth(policy)`.
5. The policy checks the auth context:
   - target is the pinned Aquarius router and function;
   - the swap starts with the order's input token, ends with its output token, and
     stays within the hop limit;
   - the order is active, due or triggered, and not expired;
   - the oracle price is fresh and the trigger side is correct;
   - the amount is within the remaining budget;
   - `min_out` clears the oracle floor;
   - the keeper fee and recipient are allowed.
6. If every check passes, auth succeeds. The router pulls from the smart account and
   pays the output to it. A fee transfer, if separate, needs its own allowed context.
7. The owner can cancel, pause, or change the rule with the passkey.

Why this is a good fit: the funds stay in the user's own account, CAP-71 is designed
for policy delegation, and the chain still enforces every rule.

## Option B: OpenZeppelin smart account with a passkey and an Autopilot policy

OpenZeppelin's `stellar-accounts` crate provides a smart account with context rules,
signers, and policies. Smart Account Kit provides passkey creation and management in
the browser. A policy contract attaches to a `CallContract` context rule. When a
contract call requires the smart account's auth, `__check_auth` enforces the matching
context rule and its policies.

Tested flow (keeper swap and fee paths):

1. The user creates a passkey smart account. The account holds XLM and USDC.
2. The user adds the Autopilot policy contract to policy-only `CallContract` context
   rules for the router and for the XLM and testnet USDC token contracts. The owner
   management rule and passkey are not wired yet.
3. The Autopilot policy holds one rule for the configured smart account. The owner
   changes orders through a passkey-authorized call (not wired yet).
4. A keeper calls the router `swap_chained` with the smart account as `user`. The router
   requires the smart account auth; the context rule selects the Autopilot policy.
5. The policy's `enforce` runs with the real router call context and checks the same
   rule set as Option A: due, oracle freshness, floor, budget, pair, fee cap and
   recipient.
6. A keeper then calls the output token `transfer` from the smart account to the
   allowed fee recipient. The token requires the smart account auth; the token context
   rule selects the Autopilot policy for the one-time fee cap check. In real use the
   account pays the router, receives the output, and pays the bounded fee from its own
   balance. The auth-path test uses a mock router that returns `out_min` and a mock fee
   token, so only the fee transfer moves tokens in that test. The owner keeps custody in
   their own smart account.

Trade-offs: this path can reuse OpenZeppelin's account framework and
Smart Account Kit's passkey flow, but it depends on their contracts and client SDK.
Smart Account Kit says its integration software is not independently audited, and its
deployment artifacts use later source revisions than the earlier OpenZeppelin audit
scope. The Autopilot policy would be new and unaudited in either option.

## What can be reused from today

- Rule math and floor math: `contracts/vault/src/math.rs`, `packages/sdk/src/math.ts`.
- Oracle validation and fail-closed rules: `contracts/oracle`, `contracts/vault/src/oracle.rs`.
- Swap-chain validation idea: `Vault::validate_swap_chain`.
- Keeper loop, quote checks, retries, history sync, and fee calculation.
- Testnet USDC, demo pool, factory pattern, e2e and verify scripts.

## What must be built and reviewed

1. A policy/rule contract for the smart-account model, with unit and invariant tests:
   wrong router, wrong function, wrong token, wrong amount, stale oracle, wrong
   trigger, fee above cap, fee recipient not allowed, expired rule, paused rule. The
   DCA prototype slice covers the DCA part of this list through the OpenZeppelin policy
   entry, including fee cap and fee recipient checks on the real call contexts. Trigger
   rules, the actual swap output check, and the live account path remain.
2. An OpenZeppelin policy prototype is built. A deployed passkey smart account, its
   passkey management rule, and the policy install flow remain.
3. SDK support for the chosen auth entries. The OpenZeppelin path now has testnet-only
   SDK helpers for the `AuthPayload` context rule IDs and separate swap and fee auth
   entries. Passkey-signed signer maps and a passkey client flow remain. CAP-71 would
   need `SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES`, delegated signatures, and a second
   simulation pass as described in CAP-71-01.
4. Browser passkey flow and recovery. A user who loses a passkey needs a recovery path.
5. Keeper support for the new call path. Testnet-only keeper helpers now build, sign
   and submit the router swap and separate fee transfer for policy-only rules. An
   optional testnet-only env loader, dry-run command and opt-in tick pass now exist.
   A live two-key testnet run with a deployed smart account and policy remains. The
   keeper should remain keyless with respect to user funds.
6. Fee collection from the smart account. Today the vault pays the fee from swap output.
   In the smart-account path, the policy checks a separate token transfer context with
   an allowed recipient and a cap on `min_out`, and the keeper helper can build and
   submit that separate transfer for a policy-only rule. The policy does not move
   tokens, the helper does not run automatically after a swap, and neither checks the
   received swap output yet.
7. A full testnet run with two separate keeper keys and caches, a passkey smart account, fills,
   fees, cancel, pause, and withdrawals.
8. An independent audit before any mainnet use or real funds.

## Recommendation

Do not patch the existing vault to become a smart account. Build this as a separate
path after the current vault audit, starting with Option A's policy check at contract
level and one pair, then wire the passkey client. Keep the current vault as the stable
baseline. Do not claim the smart-account path works until it has its own testnet proof
and audit.

## References

- CAP-71 overview and CAP-71-01: `stellar/stellar-protocol` `core/cap-0071.md` and
  `core/cap-0071-01.md` (Final, Protocol 27).
- Soroban SDK auth types: `stellar/rs-soroban-sdk` `soroban-sdk/src/auth.rs`.
- OpenZeppelin Stellar contracts: `OpenZeppelin/stellar-contracts`,
  `packages/accounts` (`stellar-accounts`), pinned to commit
  `e330dec8ca6091cb837e7ce86ac49cf4e006f4b7` (tag `v0.9.0-rc.2`, `soroban-sdk` 30).
- Smart Account Kit: `stellar/smart-account-kit`.
