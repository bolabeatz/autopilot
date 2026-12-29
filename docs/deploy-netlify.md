# Public host guide (Netlify)

> **History only (since 2026-12-28/29):** Railway is the main public host. Netlify production deploys are blocked on account credits, so the Netlify main site serves an older build (app code `8982d89`) and the old demo vaults. The current release (oracle aggregator `CC6FH…AIW`, factory `CBJS6WRK…GFGPE`, fresh demo vault `CCPRLNVC…OP4`, persistent `/data` volumes) runs on Railway: see `docs/deploy-railway.md`. This Netlify guide stays for the backup/draft deploy and as history.

This guide puts the web app on a public URL with Netlify. Netlify sets `NETLIFY=true` during the build and `SITE_ID` at runtime. On that host the demo endpoints (`/api/faucet`, `/api/keeper/tick`, `/api/demo-token`) are off by default. The read-only dashboard, order preview, proof strip, light/dark mode and share card work without secrets.

Testnet only. Test funds only. USDC on testnet has no real value.

Netlify runs Next.js 13.5 and later with its Next.js runtime (the OpenNext adapter, `@netlify/plugin-nextjs`). `netlify.toml` lists this plugin. Netlify installs it at build time, so `package.json` has no new dependency.

## Steps (account owner)

1. In Netlify, choose **Add new project → Import an existing project**, then pick GitHub and `https://github.com/bolabeatz/autopilot`.
2. Check the build settings:
   - **Base directory:** empty (the repo root). The app needs the repo root for the workspace packages and `deployments/testnet.json`.
   - **Package directory:** `apps/web` (Netlify usually finds this workspace member for you).
   - **Build command:** `npm run build` (the root script runs `npm run build -w web`). This is set in `netlify.toml`.
   - **Publish directory:** `apps/web/.next`. This is set in `netlify.toml`.
   - **Node version:** 22, from `netlify.toml`.
3. Add these environment variables (Production, and Deploy previews if you want them):

   | Name | Value | Notes |
   |---|---|---|
   | `DATA_DIR` | `/tmp/autopilot-data` | SQLite is a cache on a serverless host |
   | `KEEPER_SECRET` | your testnet keeper key | testnet only |
   | `ADMIN_SECRET` | your testnet faucet reserve key (sends testnet USDC) | testnet only |
   | `DEPLOY_SECRET` | your testnet sponsor key | testnet only |
   | `KEEPER_TICK_TOKEN` | random string, 24+ chars | secret; lets the scheduled keeper call `/api/keeper/tick` |
   | `NEXT_PUBLIC_SITE_URL` | `https://<your-domain>` | optional; Netlify sets `URL` for the share card links |

   Leave `DEMO_ENDPOINTS` unset so the demo endpoints stay off on the public host. Leave `DEMO_TICK_TOKEN` unset too.
4. Deploy. Read the deploy log and check that the Next.js runtime ran (the log shows the Next.js adapter and the server function). Then open `https://<your-domain>/app?vault=CBEPERGQ4PUIPGLZWGKE7EMWCE4PF5YBMH6J4SQSDTGQYKOT2FV6UYME` and check:
   - the testnet notice is at the top;
   - oracle and pool prices show numbers (no error text);
   - the faucet buttons and "Run keeper now" are not shown;
   - the keeper line says a background keeper runs on this host every minute;
   - `/api/demo-token` answers `{"enabled":false,"token":null}`;
   - `/api/keeper/tick` without a token answers 403;
   - the landing page shows eight testnet proof links, and the share card image loads.
5. Add the public URL to `README.md` (top of the Judge quickstart).

`netlify.toml` already has the plugin block below. Keep it: without the plugin, Netlify uploads only the static `.next` files, the pages and `/api/health` answer 404, and the build log has no "Using Next.js Runtime" line.

```toml
[[plugins]]
  package = "@netlify/plugin-nextjs"
```

Do not add the plugin to `package.json`. Netlify installs it during the build.

## Background keeper on the public host

`netlify/functions/keeper-tick.mts` is a Netlify scheduled function with the schedule `* * * * *` (UTC, every minute). It calls the site's own `https://<site>/api/keeper/tick` route with the header `x-keeper-tick-token` set to `KEEPER_TICK_TOKEN`. It sends nothing when the token or the site URL is missing.

The tick route accepts either:

- the local demo token (`x-demo-tick-token` = `DEMO_TICK_TOKEN`) where demo endpoints are on, or
- the keeper token (`x-keeper-tick-token` = `KEEPER_TICK_TOKEN`) on the public host.

With neither token the route answers 403. The route never returns either token.

Before the tick, the route calls `discoverVaults` (`apps/keeper/src/sync.ts`). It reads the factory `next_salt` view and derives every vault address from the factory address and the salt (`packages/sdk/src/contract-id.ts`). Each new vault is cached in SQLite. This is needed because `/tmp` SQLite on a serverless host starts empty on a new instance. After discovery the normal keeper tick refreshes vaults, checks due orders against the chain, and fills or records waiting attempts.

## What the first deploy did (2026-12-26)

- Site: `autopilot-stellar`, id `ee797d67-7dbd-4cc0-b069-f270b9b5656c`, URL https://autopilot-stellar.netlify.app, team `bolabeatz`.
- Environment variables set on the site: `DATA_DIR`, `KEEPER_SECRET`, `ADMIN_SECRET`, `DEPLOY_SECRET`, `KEEPER_TICK_TOKEN` (secrets, production context), `NEXT_PUBLIC_SITE_URL`. `DEMO_ENDPOINTS` and `DEMO_TICK_TOKEN` are unset.
- The site was first deployed with the Netlify CLI from a local build, not linked to GitHub. Later on 2026-12-26 it was linked to `https://github.com/bolabeatz/autopilot`, branch `main`:
  - a Netlify deploy key was added to the GitHub repo (read-only);
  - the site `repo` settings were updated (provider `github`, repo `bolabeatz/autopilot`, branch `main`, command `npm run build`, publish dir `apps/web/.next`, functions dir `netlify/functions`);
  - a GitHub webhook (push, pull request, delete) was added and points at the site deploy hook.
  - Result: a push to `main` starts a Netlify Git build. The first Git build for commit `d602452` finished `ready` in 66 s and deployed the `keeper-tick` function with schedule `* * * * *`.
- The new site first asked visitors to log in with Netlify (`sso_login: true`, the team default). It was set to public with a site update (`PATCH /api/v1/sites/<id>` with `{"sso_login":false}`), or in the UI under project configuration, Access & security, Visitor access. If you create a new site, check this setting before you share the URL.
- To deploy by hand from this repo (optional; a push to `main` now deploys too):

  ```bash
  npm install --no-save --package-lock=false @netlify/plugin-nextjs@5.16.13
  REPO="$PWD"
  (cd /tmp && npx netlify-cli@latest deploy --build --prod --site ee797d67-7dbd-4cc0-b069-f270b9b5656c --cwd "$REPO")
  ```

  The plugin install uses `--no-save`, so `package.json` and the lockfile do not change. The `cd /tmp` and `--cwd` form skips the Netlify CLI workspace prompt (this repo is an npm workspace with three packages) while the build still runs at the repo root. Do not pass `--filter web`: that moves the build to `apps/web` and breaks the config paths.
- Checks after the Git deploy of `d602452`: `/`, `/app` and `/app?vault=<demo vault>` answer 200; the testnet notice is present; oracle and pool prices show numbers; no faucet or "Run keeper now" controls; the keeper line says "A background keeper runs on this host every minute."; `/api/demo-token` answers `{"enabled":false,"token":null}`; `/api/keeper/tick` without a token answers 403; `/api/health` answers 200; `/api/state`, `/api/orders` and `/api/prices` answer 200; the landing page has all eight proof links; the share card image answers `image/png`.
- Background keeper check (2026-12-26 17:05-17:06 UTC, deploy `0a77341`): the `keeper-tick` scheduled function ran at 17:05:08 and 17:06:08 UTC and logged `[keeper-cron] tick HTTP 200` with summary `{"checked":0,"executed":0,"waiting":0,"failed":0,"pending":0,"notDue":0,"triggerWaiting":0}`. A manual POST to `/api/keeper/tick` with a valid `x-keeper-tick-token` answered 200 in 1.7 s and logged `discovered 3 vault(s) from the factory`; a wrong token and no token both answered 403. No order filled during these checks because all three factory vaults had no active orders at that time.

## Honest limits on a public host

- Earlier on 2026-12-26 the host had no background keeper. That is no longer true: the Netlify deploy runs the scheduled keeper described above. A Vercel deploy still has no background keeper.
- The Netlify scheduled function has a 30 second execution limit and runs once a minute (UTC). The local keeper runs every 15 s. One tick reads at most 25 new factory vaults; the rest follow on later ticks.
- The keeper's SQLite cache and vault list live in `/tmp` per instance. Attempt history in the dashboard can be empty on a new instance; the chain is the source of truth.
- The scheduled keeper needs `KEEPER_SECRET` funded with testnet XLM for fees, and the demo pool near the oracle price. Orders wait when the oracle is stale or the pool quote is off-market; the keeper records a waiting attempt.
- The demo faucet, demo token and "Run keeper now" are off unless you set `DEMO_ENDPOINTS=1` on purpose. They also need `DEMO_TICK_TOKEN`.
- The fee-bump sponsor has small in-memory limits (10 per address per hour, 200 per day) that reset on a cold start.
- The API routes use the Node.js runtime and the native module `better-sqlite3`. Netlify does not support native modules or the filesystem in Node.js Middleware. This app has no middleware, so keep API routes on the Node.js runtime.
- Netlify Functions can have a cold start, so the first request after a quiet period can be slow.
- Git builds install `@netlify/plugin-nextjs` from `netlify.toml`. Only manual CLI deploys need the `--no-save` plugin install shown above.

## Demo video on the site (2026-12-28)

- `apps/web/public/demo.mp4` and `apps/web/public/demo.jpg` are the single copies of the video and poster (renamed from `brag.mp4` and `brag.jpg` on 2026-12-29; the earlier `brag-output/` working folder was removed on 2026-12-29). Next.js serves them as `/demo.mp4` and `/demo.jpg`, and a rewrite in `apps/web/next.config.ts` keeps the old `/brag.mp4` and `/brag.jpg` paths working after a redeploy. Keep `apps/web/public/` in git.
- The landing page has a "Watch the demo" section (`#demo`) with a `<video>` player (poster `/brag.jpg`) and an "Open the .mp4 file" link.
- `npm run build -w web` passed. A draft deploy (`netlify deploy` without `--prod`, with `@netlify/plugin-nextjs@5.16.13` installed `--no-save`) built and uploaded the site: draft deploy `6b321bb3fb7c23597b5ba2c5`, URL `https://6b321bb3fb7c23597b5ba2c5--autopilot-stellar.netlify.app`. Checks: `/brag.mp4` answered `200` with `content-type: video/mp4`, `content-length: 24176556`, `accept-ranges: bytes`; a `Range: bytes=0-1023` request answered `206`; `/brag.jpg` answered `200 image/jpeg`; `/` includes the player; `/app` answered `200`. In the preview browser the video element reported duration 154.0 s, 1920×1080, and played.
- The main site (`https://autopilot-stellar.netlify.app/brag.mp4`) still answers 404 and has no video player. Production deploys are blocked on this account: `POST /api/v1/sites/ee797d67-7dbd-4cc0-b069-f270b9b5656c/deploys` (no draft flag) answers `403 {"error":"Account credit usage exceeded - new deploys are blocked until credits are added"}`, and a push to `main` is skipped with "Skipped due to account credit usage exceeded". Add Netlify credits in the team billing settings, then run the production deploy or push to `main`.
- Draft deploys use the deploy-preview context. The site's secret environment variables (`KEEPER_SECRET`, `ADMIN_SECRET`, `DEPLOY_SECRET`, `KEEPER_TICK_TOKEN`) are set for the production context only, so on a draft URL `/api/health` reports `KEEPER_SECRET is not set` and the keeper routes do not work. The landing page, the video and the read-only dashboard work. Do not restore or promote a draft deploy to production without checking the environment variables first.

## Dashboard warnings and latest draft (2026-12-28)

- `apps/web/components/Dashboard.tsx` now shows a plain warning line under the oracle card when the oracle price is stale: "Stale oracle: no order can fill until the price updates (Reflector updates about every 5 minutes)." The oracle pill still says `Stale — orders wait`.
- The pool card now compares the demo pool mid price with the oracle price and shows a pill such as "Pool price is 0.8% below the oracle price". When the gap is more than 5%, the pill turns to the warning style and adds: "The vault fills only if the pool quote clears the oracle floor. When the pool stays far off, orders wait." Otherwise it adds: "The vault fills only if the pool quote clears the oracle price minus your slippage." Both numbers are 7-decimal raw values compared as `bigint`, no floating point for money.
- `npm run build -w web` passed. Draft deploy `6b321f94e4d4ad24f689de48` (URL `https://6b321f94e4d4ad24f689de48--autopilot-stellar.netlify.app`) built and uploaded. Checks on that draft: `/brag.mp4` answered `200 video/mp4` (24,176,556 bytes, `accept-ranges: bytes`); `/` links `app?vault=CDGZLSRD4Q5ARRT7GBSRFDEKCCYAY6K5V7L6JZGGOMJ3DIMLSWF4ZG2J` once and has `id="demo"`; `/app?vault=CDGZ…ZG2J` answered `200` and its HTML contains "Pool price is 0.8% below the oracle price", "clears the oracle price minus your slippage" and `Fresh`; `/api/state?vault=CDGZ…ZG2J` answered `200`. On this draft `/api/state?vault=CD5LPA2J…QPK` returns the 4 older fills as attempts (the cold-start fix `7e5b82d` is active). The earlier draft `6b321bb3fb7c23597b5ba2c5` also still serves the same `/brag.mp4`. The main site stays on `8982d89` until Netlify credits are added.

## Railway is now the main host (2026-12-28)

The site moved to Railway because Netlify production deploys are still blocked on account credits (`403 Account credit usage exceeded - new deploys are blocked until credits are added`). The Railway project `autopilot` runs current `main` code (`2c0029d`) at https://autopilot-stellar.up.railway.app with two services: `web` (Next.js app) and `keeper` (`npm run keeper` every 15 s). See `docs/deploy-railway.md` for details, variables and checks.

This Netlify site stays as the earlier host and static backup:

- Main site: still app code `8982d89`; `/brag.mp4` answers 404; the landing button opens the older `CD5LPA2J…QPK` vault. A production deploy needs credits.
- Draft deploy `6b321f94e4d4ad24f689de48` (https://6b321f94e4d4ad24f689de48--autopilot-stellar.netlify.app): still serves the current landing page, `/brag.mp4`, the `CDGZ…` button and the dashboard warnings. It has no keeper secret.
- `KEEPER_DRY_RUN=1` was added to the Netlify production environment on 2026-12-28 to pause the old scheduled keeper once a production deploy succeeds. Netlify applies an environment change to a deployed site only after a new production deploy, so the old scheduled keeper can still run until then.
