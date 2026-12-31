# Keeper fee and revenue model

**Testnet only. Testnet USDC has no real value. No mainnet deployment, no real funds, no protocol revenue today.**

## How the fee works today

- **Rate:** 25 bps (0.25%) of the swap output. The factory pins the rate when it is deployed; the contract cap is 100 bps (1%).
- **Who pays:** the order owner, out of the output of the fill. The fee is taken from `token_out` before the owner's balance increases.
- **Who receives it:** the keeper operator names its own address as `fee_to` in the open `execute` call. The vault sends the fee to that address in `token_out`.
- **Owner protection:** after the fee, the owner must still receive at least the oracle floor (oracle price minus the order's slippage, default 1%, hard cap 2%), or the whole transaction reverts. A keeper cannot lower the owner's result below the floor.
- **No protocol cut:** the full fee goes to the keeper operator. There is no treasury address, token, or team fee in the contracts.
- **Competing keepers:** `execute` has no auth and no allowlist. Any keeper can fill an order. The first valid transaction wins and receives the fee; other keepers pay no fee when their transaction fails or is not needed, except the network fee of any transaction they sent.

## Operator economics

A keeper operator has these costs:

- Stellar network fees for each attempted fill and for the XLM reserve of its account.
- A testnet USDC trustline (for sell-XLM orders, where the fee is paid in testnet USDC).
- Hosting: a small VPS, container, or cron job. The keeper is a single Node process with a local SQLite cache or its own Postgres database.
- Time to watch alerts and keep the account funded.

Revenue is `fee rate x filled volume`. Break-even formula:

```
monthly fill volume needed = monthly operator cost / (fee rate x average fill size)
```

At the 25 bps rate, the operator earns 0.0025 of each fill's output value. Examples (illustrative numbers, not a forecast or a real mainnet offer):

| Average fill output | Fee at 25 bps | Fills per month to cover a $50/month cost |
|---|---|---|
| $100 | $0.25 | 200 |
| $500 | $1.25 | 40 |
| $2,500 | $6.25 | 8 |

The keeper's soft guard `DEMO_MAX_ORDER_XLM` (default 1,000 XLM on testnet) limits the size of sell-XLM orders it will fill. It is a safety guard, not a protocol limit.

## Current testnet reality

- On testnet, fees are paid in testnet assets with no market value. They prove the payment path works; they are not revenue.
- The fee path is covered by contract tests (fee is paid to `fee_to`; owner net stays at or above the floor after the fee; fee above the cap is rejected) and by testnet fills in `docs/evidence.md`.
- Two project-run testnet keeper keys have testnet fills and fees: `GCXM2DAD…NL6B` earned `0.3375009` XLM on one fill, and `GB23QFKB…M3SZ` earned `0.4862007` XLM + `0.0412265` USDC on four fills. The project runs both keys; they are not outside keepers. Network fees are paid by each keeper in XLM. Testnet USDC has no value.
- Public view: <https://autopilot-stellar.up.railway.app/keepers>. It reads `order_executed` fees from chain events and the transaction signer from Horizon, and caches the result up to 60 seconds. It is a read-only testnet dashboard, not revenue reporting.
- The fee is fixed at 25 bps by the factory. The contracts do not support changing the rate after deploy, splitting the fee with a protocol treasury, or charging a subscription.

## What is needed for a real revenue model

These are not built, and most need a mainnet decision and an audit first:

1. A mainnet deployment after an independent audit. The current contracts are testnet only and pinned to the testnet XLM SAC address.
2. A decision on the rate on mainnet: keep 25 bps, or set a different factory rate at deploy (up to 100 bps).
3. If the project itself should earn revenue, a protocol fee split in the vault would be needed: a second fee share to a treasury address, still taking the fee from the output and keeping the owner's net at or above the oracle floor. This changes the contract and needs tests and an audit.
4. Sustained outside operation: two separate project-run testnet keys have testnet fills now, with public addresses, fees and transactions in `docs/evidence.md`. They are not outside keepers. Real revenue still needs actual outside operators, mainnet, and an independent audit. See `docs/keeper-operators.md` for how any operator can run one.

## Limits

- Not audited. Do not call this fee model "production" or "profitable".
- Testnet USDC has no value. Testnet figures prove the mechanism, not an income.
- The operator pays network fees for failed attempts, so very small orders can cost more in fees and maintenance than they earn at 25 bps.
