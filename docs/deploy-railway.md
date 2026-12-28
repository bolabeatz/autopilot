# Public host guide (Railway)

Railway is the main public host since 2026-12-28. It runs current `main` code and is not blocked by Netlify credits.

## Project layout

- Project: `autopilot` (`1c904a73-6030-418c-bcba-304f4ffe22a3`), environment `production` (`25f39342-97af-4963-99fa-8fa0aaf2a747`), workspace `bolabeatz`.
- Service `web` (`95c3243f-fe90-4abf-be9d-cc5ab8c9ab7e`):
  - Build command: `npm run build`
  - Start command: `npm run start -w web`
  - Domain: https://autopilot-stellar.up.railway.app (target port 3000). The earlier assigned domain `web-production-8b170dbf.up.railway.app` was renamed and now answers 404. `autopilot.up.railway.app` is not available: another Railway app already uses it.
  - Health check: HTTP `/api/health`
  - Variables: `KEEPER_SECRET`, `ADMIN_SECRET`, `DEPLOY_SECRET`, `DATA_DIR=/tmp/autopilot-data`, `NEXT_PUBLIC_SITE_URL=https://autopilot-stellar.up.railway.app`, `PORT=3000`
- Service `keeper` (`474a7c83-a149-4ecf-8de3-3c7eda5644ed`):
  - Build command: `echo no build for keeper`
  - Start command: `npm run keeper`
  - Variables: `KEEPER_SECRET`, `KEEPER_INTERVAL_MS=15000`, `KEEPER_DRY_RUN=0`, `DEMO_MAX_ORDER_XLM=20`, `DATA_DIR=/tmp/autopilot-data`
- The testnet-only secrets were copied from the local `.env` file (the same values as Netlify production). They live only in Railway service variables, not in the repo. `DEMO_ENDPOINTS` is not set, so the demo faucet and "Run keeper now" stay off.

## Notes

- Railway injects `PORT` and probes the health check on that port. The web start script listens on port 3000 (`next start -H 0.0.0.0 -p 3000`), so the `web` service sets `PORT=3000`. Without it, Railway probed port 8080, the deploy stayed in DEPLOYING, and the domain answered 404 "Application not found".
- `.railwayignore` keeps local artifacts (`.env*`, `node_modules`, `.next`, `.netlify`, `.agents`, `.claude`, `brag-output`, `data`, `target`) out of the upload. The first upload without it was 270 MB and the upload endpoint answered HTTP 413.
- Railway does not run Netlify scheduled functions. The `keeper` service is the public keeper and runs every 15 s. Commit `2c0029d` makes the standalone keeper call `discoverVaults` from the factory before each tick: a fresh SQLite cache has no vaults, and the old keeper loop only refreshed vaults that were already in the cache.
- SQLite lives in `/tmp/autopilot-data` inside each service, so `web` and `keeper` keep separate caches. Filled attempts are rebuilt from `order_executed` chain events on dashboard load and tick. Waiting and failed rows are local cache only.
- Deploys upload the current local tree (like `railway up`), not a GitHub hook. To deploy commit `X`:
  - `RAILWAY_TOKEN=<project token> npx @railway/cli up --service web --detach`
  - `RAILWAY_TOKEN=<project token> npx @railway/cli up --service keeper --detach`
  - Make a project token in Railway → Project → Settings → Tokens (or `projectTokenCreate` in the GraphQL API).
- Token for automation: `RAILWAY_API_TOKEN` (account token, Freebuff project secret) creates the project, services, variables and domains through the Railway GraphQL API (`https://backboard.railway.com/graphql/v2`). The CLI `railway link` answered `Unauthorized` with this account token; the CLI deploys used a project token instead.

## Checks (2026-12-28, commit `2c0029d`)

- `web` deployment `1465ebdc-22af-4758-a2a1-4c19c1572ba5`: SUCCESS.
- `keeper` deployment `ddcefeea-9d26-4ccc-b186-d286af9d41df`: SUCCESS. Logs: `[keeper] started for GAEHJTD72ELYGBK4UWPZPGWZYBSKFURCEKGBU32G2QWDSVYYYDNCS4FW every 15000 ms`, `[keeper] discovered 5 vault(s) from the factory`, `[keeper] history: added ... filled attempt(s) from chain events`, then a tick every 15 s.
- `GET /` → 200, contains `id="demo"`, the testnet wording and the `app?vault=CDGZ…F4ZG2J` link.
- `HEAD /brag.mp4` → 200, `content-type: video/mp4`, `content-length: 24176556`, `accept-ranges: bytes`.
- `GET /api/health` → `ok: true` (all checks passed at check time).
- `GET /app?vault=CDGZ…F4ZG2J` → 200, shows "Pool price is 1.1% below the oracle price" and `Fresh` (snapshot at check time).
- `GET /api/state?vault=CDGZ…F4ZG2J` → 200; `GET /api/state?vault=CD5LPA2J…QPK` → 200 with 4 orders and 4 attempts. `GET /app?vault=CD5LPA2J…QPK` → 200 and shows the 4 older fill tx links, so the cold-start rebuild works on the new host.
- Old Netlify production keeper: `KEEPER_DRY_RUN=1` was added to the Netlify production environment on 2026-12-28. Netlify applies an environment change to a deployed site only after a new production deploy, and Netlify production deploys are still blocked on credits. So the old Netlify keeper can still run next to the Railway keeper until a Netlify production deploy happens. Both use the same testnet keeper key (`GAEHJTD…CS4FW`). A duplicate fill reverts on chain, so a race can only add a failed attempt in the local cache of the slower keeper.

## Backups and history

- Netlify draft deploy `6b321f94e4d4ad24f689de48` (https://6b321f94e4d4ad24f689de48--autopilot-stellar.netlify.app) still works as a static backup: video player, `/brag.mp4`, `CDGZ…` button, dashboard warnings, cold-start attempts. It has no keeper secret (deploy-preview context).
- Netlify main site https://autopilot-stellar.netlify.app still runs app code `8982d89` until Netlify credits are added. See `docs/deploy-netlify.md`.
