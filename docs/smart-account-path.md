# Smart-account path (design only, not built)

**Status: design note plus one testnet-only contract prototype. No smart account,
passkey flow, or deployment exists. Nothing here is audited.**
A DCA policy prototype is in `contracts/policy` (see Prototype slice below). It is not
wired to CAP-71 or OpenZeppelin. The current product still uses a per-user Autopilot
vault. Users must deposit into that vault today. This note scopes the path that removes
that step.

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

Status: testnet-only contract-level prototype, not deployed, not wired, not audited.
No real funds.

- Code: `contracts/policy` (`autopilot-smart-policy`, contract `SmartAccountDcaPolicy`).
- Scope: one order type (DCA) for one smart account per policy contract.
- The constructor pins the testnet XLM SAC and testnet USDC SAC, router, oracle, max
  slippage and max oracle age. It rejects a quote asset other than testnet USDC.
- `create_dca`, `cancel_rule` and `set_paused` require the smart-account address. The
  rule stores one pair, amount per run, total budget, interval, expiry, slippage cap and
  status.
- `enforce` models the check that a smart account's auth path would run before a
  router call. It checks the account user, pinned router and `swap_chained` function,
  exact input amount, token pair, 1-4 hop swap chain, due interval, expiry, pause,
  oracle freshness and slippage floor, and the account token balance. It then advances
  the remaining budget and next run, and completes the rule when the budget cannot pay
  for another run.
- Tests: 11 Rust tests in `contracts/policy/src/test.rs` cover constructor limits and
  the testnet pair, account auth, create/cancel/pause, sell and buy floor math, DCA
  runs and completion, wrong call shape, bad chains, stale and future oracle, expiry,
  low balance, no-rule fail-closed, and deterministic floor invariants.
- Not built in this slice: CAP-71 `__check_auth` delegation, OpenZeppelin `Policy`
  trait adapter, passkey client and recovery, keeper call shape, keeper fee transfer,
  post-swap received-amount check, and audit. `enforce` has no auth in the prototype
  and must not be deployed standalone. In real use it must run only inside the smart
  account auth path. No deployment and no real funds.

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
the browser. The account can attach a policy contract to a `CallContract` context rule.
The account calls `execute(target, fn_name, args)`, and `__check_auth` enforces the
matching context rule and its policies.

Proposed flow:

1. The user creates a passkey smart account. The account holds XLM and USDC.
2. The user adds an Autopilot policy contract to a context rule for the router (or for
   the Autopilot rule contract).
3. The Autopilot policy holds order state keyed by `(smart_account, context_rule_id)`,
   like the OpenZeppelin spending-limit policy. The owner changes orders through a
   passkey-authorized call.
4. A keeper sends a transaction that calls the smart account's `execute` with the
   router call. The context rule selects the Autopilot policy.
5. The policy's `enforce` runs with the authorization context and checks the same rule
   set as Option A: due/trigger, oracle freshness, floor, budget, pair, and fee.
6. The account pays the router and receives the output. The owner keeps custody in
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
   DCA prototype slice covers a first part of this list; trigger rules, fee limits,
   fee recipient and the smart-account adapter remain.
2. A minimal smart-account adapter or an OpenZeppelin policy implementation.
3. SDK support for the chosen auth entries. CAP-71 needs
   `SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES`, delegated signatures, and a second
   simulation pass as described in CAP-71-01.
4. Browser passkey flow and recovery. A user who loses a passkey needs a recovery path.
5. Keeper support for the new execute call shape. The keeper should remain keyless with
   respect to user funds.
6. Fee collection from the smart account. Today the vault pays the fee from swap output.
   In the smart-account path, either the policy allows a bounded fee transfer or the
   swap sends the fee through a separate allowed call.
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
  `packages/accounts` (`stellar-accounts` 0.8.0).
- Smart Account Kit: `stellar/smart-account-kit`.
