# Run your own keeper operator

**Testnet only. No allowlist. No API key from us. No dependency on the Railway service.**

Public page with recent fills, fees, and this guide: <https://autopilot-stellar.up.railway.app/keepers> (published 2026-12-30, cached up to 60 seconds).

The vault contract has an open `execute` path. Any funded Stellar testnet account can call it when an order is due or a trigger fires. The vault checks every rule on-chain and sends the 25 bps keeper fee to the `fee_to` address the caller names. This guide shows how to run your own keeper.

## What you need

- Node.js `22.12+` and this repo.
- Your own Stellar testnet account (`S...` secret) funded with XLM (at least 5 XLM for network fees and the account reserve).
- A testnet USDC trustline on your keeper account, so it can receive fees from sell-XLM orders. The keeper fee for buy orders is paid in XLM.
- A separate `DATA_DIR` (the keeper keeps a local SQLite cache by default; it does not need ours). Alternatively set `DATABASE_URL` to point to your own Postgres database; `DATA_DIR` is ignored then.

## Steps

```bash
npm install
cp .env.example .env

# Use your own testnet key. Do not reuse another operator's key.
export KEEPER_SECRET=S...            # your keeper account secret (testnet only)
export DATA_DIR=./data-my-keeper     # your own cache directory
export KEEPER_INTERVAL_MS=15000
npm run keeper
```

On start the keeper prints its public key and discovers vaults from the factory (`factory.next_salt`). It reads orders, the oracle price and a fresh Aquarius quote, and calls `vault.execute(fee_to, order_id, min_out, swap_chain_xdr)` with `fee_to` set to your keeper's own public key. The transaction is signed by your key, so the fill tx source account is your account.

Useful options:

- `KEEPER_DRY_RUN=1` logs what it would do without sending transactions.
- `DEMO_MAX_ORDER_XLM=20` lowers the soft guard for sell-XLM order size.
- `RPC_URL`, `AQUARIUS_API_URL`, `NETWORK_PASSPHRASE` default to Stellar testnet.

Check your keeper account has a testnet USDC trustline for the official testnet USDC issuer (`GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`). With a Stellar wallet on Test Net, add the asset `USDC` from that issuer; otherwise sell-XLM fills fail when the vault tries to send your fee.

## Monitor your keeper

Run the monitor against the same store (`DATA_DIR` for SQLite, or the same `DATABASE_URL` for Postgres):

```bash
DATA_DIR=./data-my-keeper npm run monitor
```

It exits 1 when a due DCA run is missed, a pending tx is stuck, or the keeper has not tried a due order recently. Set `ALERT_WEBHOOK_URL` (a secret, kept only in the environment) to post findings to a webhook.

## Proof on testnet

`docs/evidence.md` records the testnet proof that a separate keeper key can fill orders without the Railway service (2026-12-30). Two project-run testnet keeper keys signed fills, each with its own key and cache. They are project-run testnet keys, not outside keeper operators:

- The Railway keeper account is `GAEHJTD72ELYGBK4UWPZPGWZYBSKFURCEKGBU32G2QWDSVYYYDNCS4FW`.
- Project testnet keeper key 2, `GCXM2DAD32ONLW7OQAFHCB4MIAD6T4IMQKLEZXQT3KZQOMUULNKUNL6B`, ran with its own `KEEPER_SECRET` and `DATA_DIR=/tmp/autopilot-keeper2`, using only this repo and Stellar testnet RPC.
  - It filled DCA order #1 on vault `CDERIPC5F7Z7SM7KL7LZKBT5GWF7DYGCRJZRKR3BVJIEO6IYKV44DDOF` (10 testnet USDC -> XLM) in tx `336cfe39a48c6e89b361cf50bcedddd918c7f7db38cd488594c8ad3ccac4393a` (ledger 6519886). Horizon shows the tx source account and the invoke operation source as `GCXM2DAD32ONLW7OQAFHCB4MIAD6T4IMQKLEZXQT3KZQOMUULNKUNL6B`, not the Railway keeper.
  - Keeper fee from the `order_executed` event: `3375009` raw XLM = `0.3375009` XLM. Network fee from Horizon: `108098` stroops = `0.0108098` XLM.
  - The fill was sent by the local keeper tick with no manual `execute` call and no use of the Railway service.
  - The same run then stopped at buy-the-dip trigger #3: the public Railway keeper (`GAEHJTD7…S4FW`) filled trigger #3 in tx `c7aa0598…202d` (ledger 6519890) in the same ledger where the project testnet key 2 tx reverted with contract error `OrderNotActive`. Two keepers raced for the same order; the first valid fill won. The DCA fill proof above is not affected.
- Project testnet keeper key 3, `GB23QFKBSYW5XVL7O74V4IMHLCNEFF5BUJMZGXU7SSXZMQ73TX5OM3SZ`, ran with its own key and `DATA_DIR=/tmp/autopilot-keeper3`. It passed the full e2e. All four fills were signed by this key, not the Railway keeper:
  - DCA buy order #1: tx `2fd23265…e175`, ledger 6520025; keeper fee `0.2437972` XLM; network fee `0.0076471` XLM.
  - Buy-the-dip trigger #3: tx `dfe30f50…961c`, ledger 6520029; keeper fee `0.2424035` XLM; network fee `0.0041391` XLM.
  - Limit sell trigger #4: tx `5383fd18…d53c5b`, ledger 6520031; keeper fee `0.0226604` USDC; network fee `0.0089453` XLM.
  - Stop-loss trigger #5: tx `cfd24d5b…7e19`, ledger 6520033; keeper fee `0.0185661` USDC; network fee `0.0060176` XLM.
  - Totals for keeper 3: keeper fees `0.4862007` XLM + `0.0412265` USDC; network fees `0.0267491` XLM. The keeper account USDC balance was `412265` raw = `0.0412265` USDC, matching the two USDC fees.
- These are testnet assets only. Testnet USDC has no value. The public fee view at `/keepers` reads the same `order_executed` fees and Horizon signer data from chain, cached up to 60 seconds. The two keys are run by the project on testnet. No outside keeper operator has signed a fill yet.

## Limits

- Testnet only. Testnet USDC has no value; fees are testnet assets.
- The repo keeper is not audited and has no service-level guarantee. Run it at your own risk.
- Multiple keepers can race for the same order. Only the first valid fill is paid; the others pay the network fee for their attempt.
- The public fee view at `/keepers` shows fills and fees from chain events, cached up to 60 seconds. It is a read-only dashboard, not a registry or an earnings promise. On testnet, the factory `next_salt` list is the source of vaults; a keeper does not register anywhere.
