# DoraHacks submission draft

Only the demo video link is still open. Deadline: Dec 29, 2026, 20:00 UTC.

- Demo video: TBD. Record it with the script at https://github.com/bolabeatz/autopilot/blob/main/docs/demo-script.md (about 3 minutes).
- Public app URL: https://autopilot-stellar.netlify.app (read-only demo vault: https://autopilot-stellar.netlify.app/app?vault=CBEPERGQ4PUIPGLZWGKE7EMWCE4PF5YBMH6J4SQSDTGQYKOT2FV6UYME)
- Deployed commit: app code from `4fab8c28a6d60f8b5b2efce979cce87e79c87184` (first live with Netlify deploy `6b3012a3` on 2026-12-26 19:17 UTC). Netlify builds each push to `main`; a later doc-only push changes the deploy ID, not the app code.
- Public keeper fill tx: `64825c13049c37b6538d5bf6f6b7dfdcb88f14c938cdc9b2972f3dcd26851144` (vault `CB24SKGN…YER5`, ledger 6456522)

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
- The proof log https://github.com/bolabeatz/autopilot/blob/main/docs/evidence.md lists real tx hashes: factory deploy, vault creation with the web app, deposits, DCA fill, buy-the-dip fill, limit sell fill, stop-loss fill, cancel, pause/resume and withdraw. `npm run verify` checks each hash and contract address against testnet.
- The keeper executed fills with no manual call.
- The public Netlify host runs a background keeper every minute: a Netlify scheduled function calls `/api/keeper/tick` with a shared token. On 2026-12-26 at 17:31 UTC it filled DCA order #1 on vault `CB24SKGN…YER5` (5 test TUSDC -> 43.4045126 XLM, tx `64825c13049c37b6538d5bf6f6b7dfdcb88f14c938cdc9b2972f3dcd26851144`, ledger 6456522). The function log records `executed: 1`, and the tx source account is the keeper key set on the host. The owner then withdrew the XLM; the vault is empty. The other fills in https://github.com/bolabeatz/autopilot/blob/main/docs/evidence.md come from the local keeper.
- The Netlify site is linked to GitHub: a push to `main` builds and deploys it. The live app code is from commit `4fab8c2` (`4fab8c28a6d60f8b5b2efce979cce87e79c87184`); doc-only pushes after it do not change the app code. The site is public (no Netlify login).
- The read-only demo vault `CBEPERG…6UYME` shows 4 orders from the last end-to-end run on 2026-12-23: DCA #1 (cancelled after one fill), buy-the-dip #2, limit sell #3 and stop-loss #4 (all filled by the keeper). Its balances are 0 after the withdraw.
- A judge can run `npm run demo` and `npm run doctor` (9 of 9 checks) with no secrets, then open the dashboard.

## What is test-only and what is not built

- Testnet only. No real funds. TUSDC is a test token with no value.
- Not audited, not mainnet-ready.
- One pair (XLM + TUSDC), one venue (Aquarius), one oracle (Reflector).
- The keeper holds no funds; it pays only network fees.
- Not built: passkey accounts, delegated auth, a second venue, an event indexer.
- The public Netlify host has a background keeper (once a minute). The demo faucet and "Run keeper now" are off there. A Vercel deploy has no background keeper.
- On the public host, keeper attempt history lives in `/tmp` (one cache per instance). The keeper attempts table for the demo vault is empty there, but the chain shows the 4 finished orders.

## Links

- Repo: https://github.com/bolabeatz/autopilot
- Deployed commit (app code): https://github.com/bolabeatz/autopilot/commit/4fab8c28a6d60f8b5b2efce979cce87e79c87184
- Live app: https://autopilot-stellar.netlify.app
- Read-only demo vault: https://autopilot-stellar.netlify.app/app?vault=CBEPERGQ4PUIPGLZWGKE7EMWCE4PF5YBMH6J4SQSDTGQYKOT2FV6UYME
- Proof log: https://github.com/bolabeatz/autopilot/blob/main/docs/evidence.md
- Recording script: https://github.com/bolabeatz/autopilot/blob/main/docs/demo-script.md
