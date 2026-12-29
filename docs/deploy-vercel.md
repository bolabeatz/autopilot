# Public host guide (Vercel)

> **History only (since 2026-12-28):** Railway is the main public host (see `docs/deploy-railway.md`). No Vercel deploy is live. This guide stays as an alternative host guide and as history.

This guide puts the web app on a public URL. Vercel sets `VERCEL=1`. On that host the demo endpoints (`/api/faucet`, `/api/keeper/tick`, `/api/demo-token`) are off by default, and there is no background keeper. The read-only dashboard, order preview, proof strip, light/dark mode and share card work without secrets.

Testnet only. Test funds only. USDC on testnet has no real value.

## Steps (account owner)

1. In Vercel, choose **Add New → Project** and import `https://github.com/bolabeatz/autopilot`.
2. Set **Root Directory** to `apps/web`. Keep the default Next.js build. The repo root is found from the bundle (see `findRepoRoot` in `apps/web/lib/server.ts` and `outputFileTracingIncludes` in `apps/web/next.config.ts`).
3. Add these environment variables (Production):

   | Name | Value | Notes |
   |---|---|---|
   | `DATA_DIR` | `/tmp/autopilot-data` | SQLite is a cache on a serverless host |
   | `KEEPER_SECRET` | your testnet keeper key | testnet only |
   | `ADMIN_SECRET` | your testnet faucet reserve key (sends testnet USDC) | testnet only |
   | `DEPLOY_SECRET` | your testnet sponsor key | testnet only |
   | `NEXT_PUBLIC_SITE_URL` | `https://<your-domain>` | used for the share card links |

   Leave `DEMO_ENDPOINTS` unset so the demo endpoints stay off on the public host. Leave `DEMO_TICK_TOKEN` unset too.
4. Deploy. Then open `https://<your-domain>/app?vault=CCMLMOXQOH5FDC77CV3IPXXMBB3U54UF3S7XNXG7X2WRMV7RU6A7ICVE` and check:
   - the testnet notice is at the top;
   - oracle and pool prices show numbers (no error text);
   - the faucet buttons and "Run keeper now" are not shown;
   - the keeper line says this public host has no background keeper.
5. Add the public URL to `README.md` (top of the Judge quickstart).

## Honest limits on a public host

- No background keeper runs on Vercel. Orders fill when a keeper runs elsewhere (`npm run demo` or `npm run keeper`).
- SQLite in `/tmp` is per-instance cache. The chain is the source of truth.
- The demo faucet and "Run keeper now" are off unless you set `DEMO_ENDPOINTS=1` on purpose.
- The fee-bump sponsor has small in-memory limits (10 per address per hour, 200 per day) that reset on restart.
