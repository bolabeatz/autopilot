# Demo video script (about 3 minutes)

Use this script to record the Autopilot demo video. Testnet only. Say the limits out loud.

## Before you record

1. In the repo folder, run `npm run demo` and keep it open. It starts the web app on `http://localhost:3000` and the keeper loop (tick every 15 s).
2. In a second terminal, run `npm run doctor`. Wait until it prints `all 9 checks passed`.
3. Open these tabs in the browser:
   - `http://localhost:3000` (landing page)
   - `http://localhost:3000/app?vault=CBEPERGQ4PUIPGLZWGKE7EMWCE4PF5YBMH6J4SQSDTGQYKOT2FV6UYME` (read-only dashboard, no wallet)
   - `https://stellar.expert/explorer/testnet/contract/CBGZQSAP5OVSBDLPUOHVD3SDBPXTCDCYMEYNC6YTZI5KHPSXYVR335UQ` (factory)
4. Have a testnet wallet ready on Test Net with a little test XLM. Albedo, Varial and Freighter work.
5. Check that the pool is near the oracle price. Read the Reflector oracle price `P` on the dashboard (for example `0.1197`). Buy-XLM orders need the pool at or below `P`; sell-XLM orders need the pool at or above `P`. To move it: `npm run move-price -- --to <value>`.

Do not show `.env`, secret keys, or signed XDR on screen.

## Scene 1 — Problem and product (0:00–0:30)

Show the landing page.

Say: Autopilot is a set-and-forget order desk on Stellar. You sign one rule with your wallet. An open keeper runs the rule when it is due. The rule lives in your own vault contract, so the keeper holds no funds and needs no trust.

Point at the order types: recurring buy or sell (DCA), limit sell (take profit), stop-loss, buy-the-dip.

Show the banner at the top: "Testnet — test funds only. TUSDC is a test token."

## Scene 2 — Read-only dashboard (0:30–1:00)

Open the read-only dashboard tab (`/app?vault=CBEPERG...`).

Show: XLM and TUSDC balances read from the chain, the Reflector oracle price, the demo pool price, and the keeper attempts table with tx links.

Say: No wallet is connected here. State comes from the chain. The SQLite file is only a cache.

## Scene 3 — Create a rule and let the keeper fill it (1:00–1:55)

1. Connect the testnet wallet. If the wallet reports Main Net, connect stops with a clear error.
2. Open the local dashboard (`/app`), click "Create vault" and sign. If a fee bump is needed, the app pays the outer fee on testnet and the wallet signs the inner transaction.
3. Use the test funds panel: "Get test XLM (Friendbot)", "Add TUSDC trustline", "Get 500 test TUSDC" (test token, no value).
4. Deposit 100 XLM and 40 test TUSDC.
5. Create a recurring buy (DCA) order: 10 TUSDC -> XLM every 1 minute, 4 runs.
6. Wait 60 s. The first run is due one interval after you create the order. Then the next keeper tick (15 s) fills it, or click "Run keeper now" after the 60 s has passed. Show the new attempt row. Click its tx hash on stellar.expert.

Say: The keeper called `execute(order_id, min_out, swap_chain_xdr)`. The vault checked the due time, the oracle freshness, the slippage floor and the received amount before it sent the swap. `execute` has no auth, and it cannot choose the recipient, the amount, the router or the token.

## Scene 4 — Triggers (1:55–2:35)

1. Create a buy-the-dip order: buy XLM with 10 test TUSDC when the oracle price is at or below a target near the live price. If the pool is above the oracle, run `npm run move-price -- --to <P * 0.985>` first.
2. Wait for the keeper tick. Show the fill and the tx link.
3. Create a stop-loss order (sell 5 XLM when the oracle price is at or below a target). Run `npm run move-price -- --to <P * 1.015>` if the pool is below the oracle so the sell route quotes at or above the floor.
4. Wait for the keeper tick. Show the fill and the tx link.

Say: Triggers read the Reflector oracle, not the pool price. If the oracle is stale or the quote is below the floor, the order waits and no funds move.

## Scene 5 — Close (2:35–3:00)

Show `docs/evidence.md` and the README section "What is real, what is test-only, what is not built".

Say: The repo has real testnet tx hashes for factory deploy, vault creation, DCA fill, buy-the-dip fill, limit sell fill, stop-loss fill, cancel and withdraw. The judge quickstart needs no secrets: `npm run demo`, then `npm run doctor` (9 of 9 checks), then open the dashboard.

State the honest limits: testnet only, no real funds, TUSDC is a test token, not audited, not mainnet-ready, one pair (XLM + TUSDC), one venue (Aquarius), one oracle (Reflector). The keeper holds no funds. Passkey accounts, delegated-auth keeper, a second venue and an event indexer are not built.
