# DoraHacks submission draft

Fill the two placeholders below before you submit. Deadline: Dec 29, 2026, 20:00 UTC.

- Demo video: `TBD (record with docs/demo-script.md, about 3 minutes)`
- Public app URL: https://autopilot-stellar.netlify.app (read-only demo vault: https://autopilot-stellar.netlify.app/app?vault=CBEPERGQ4PUIPGLZWGKE7EMWCE4PF5YBMH6J4SQSDTGQYKOT2FV6UYME)

## Project name

Autopilot — set-and-forget orders on Stellar

## One-line pitch

You sign one rule with your wallet. An open keeper runs it when it is due. Your own vault contract checks every condition before funds move.

## Description

Autopilot is a set-and-forget order desk on Stellar testnet. It supports four rules: recurring buy or sell (DCA), limit sell, stop-loss and buy-the-dip. Each user gets a vault contract from a factory. Funds and rules live in the vault, not in a bot.

The keeper calls `execute(order_id, min_out, swap_chain_xdr)`. It has no auth and cannot choose the recipient, the amount, the token or the router. The vault rechecks the due time or trigger, the Reflector oracle age (under 300 s), the slippage floor (1% default, 2% cap) and the real received token amount before the swap goes through. Any failed check reverts the whole transaction.

The web app shows oracle and pool prices, order previews, order lists, keeper attempts with explorer links, and a read-only dashboard that works with no wallet. It has a light/dark mode and a public-host switch that turns demo-only endpoints off on a public URL.

## What is real on testnet

- Factory, vault, TUSDC test token (SAC), Aquarius demo pool and Reflector oracle are deployed on Stellar testnet.
- Real tx hashes in `docs/evidence.md`: factory deploy, vault creation with the web app, deposits, DCA fill, buy-the-dip fill, limit sell fill, stop-loss fill, cancel, pause/resume and withdraw. `npm run verify` checks each hash and contract address against testnet.
- The keeper executed fills with no manual call.
- The public Netlify host runs a background keeper every minute: a Netlify scheduled function calls `/api/keeper/tick` with a shared token. It finds vaults from the factory contract and fills due orders.
- A judge can run `npm run demo` and `npm run doctor` (9 of 9 checks) with no secrets, then open the dashboard.

## What is test-only and what is not built

- Testnet only. No real funds. TUSDC is a test token with no value.
- Not audited, not mainnet-ready.
- One pair (XLM + TUSDC), one venue (Aquarius), one oracle (Reflector).
- The keeper holds no funds; it pays only network fees.
- Not built: passkey accounts, delegated auth, a second venue, an event indexer.
- The public Netlify host has a background keeper (once a minute). The demo faucet and "Run keeper now" are off there. A Vercel deploy has no background keeper.

## Links

- Repo: https://github.com/bolabeatz/autopilot
- Proof log: `docs/evidence.md`
- Recording script: `docs/demo-script.md`
