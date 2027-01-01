# Public host guide (Railway)

Railway is the main public host since 2026-12-28. It runs current `main` code and is not blocked by Netlify credits.

## Project layout

- Project: `autopilot` (`1c904a73-6030-418c-bcba-304f4ffe22a3`), environment `production` (`25f39342-97af-4963-99fa-8fa0aaf2a747`), workspace `bolabeatz`.
- Service `web` (`95c3243f-fe90-4abf-be9d-cc5ab8c9ab7e`):
  - Build command: `npm run build`
  - Start command: `npm run start -w web`
  - Domain: https://autopilot-stellar.up.railway.app (target port 3000). The earlier assigned domain `web-production-8b170dbf.up.railway.app` was renamed and now answers 404. `autopilot.up.railway.app` is not available: another Railway app already uses it.
  - Health check: HTTP `/api/health`
  - Variables: `KEEPER_SECRET`, `ADMIN_SECRET`, `DEPLOY_SECRET`, `DATA_DIR=/data`, `DEMO_MAX_ORDER_XLM=1000`, `NEXT_PUBLIC_SITE_URL=https://autopilot-stellar.up.railway.app`, `PORT=3000`, `DATABASE_URL` (Railway variable reference to `${{Postgres.DATABASE_URL}}`; secret, never in the repo).
  - Optional monitor variables: `ALERT_WEBHOOK_URL` (secret; set in Railway variables only, never in the repo), `MONITOR_SCHEDULE` (on by default on Railway; `0` = off), `MONITOR_INTERVAL_MS` (default 900000 = 15 min), `MONITOR_INITIAL_DELAY_MS` (default 15000 = 15 s), `MONITOR_GRACE_SECS` (120), `MONITOR_PENDING_TIMEOUT_SECS` (300), `MONITOR_STALE_KEEPER_SECS` (900)
  - Volume: `web-volume` (`40bbd41c-9b34-4a89-8d71-568516bd320d`), mount path `/data`
- Service `keeper` (`474a7c83-a149-4ecf-8de3-3c7eda5644ed`):
  - Build command: `echo no build for keeper`
  - Start command: `npm run keeper`
  - Variables: `KEEPER_SECRET`, `KEEPER_INTERVAL_MS=15000`, `KEEPER_DRY_RUN=0`, `DEMO_MAX_ORDER_XLM=1000`, `DATA_DIR=/data`, `DATABASE_URL` (Railway variable reference to `${{Postgres.DATABASE_URL}}`; secret, never in the repo).
  - Volume: `keeper-volume` (`01288ee4-faed-41ab-8688-c03fa7102542`), mount path `/data`
- Service `Postgres` (`695fbe27-f5f5-420f-932d-e5fe9e026ecc`):
  - Source image: `postgres:17-alpine`
  - Deployment: `453a3778-959b-4c78-a661-175ea209d402` (SUCCESS, 2026-12-30T10:23:11Z)
  - Variables: `POSTGRES_USER=postgres`, `POSTGRES_DB=autopilot`, `PGDATA=/var/lib/postgresql/data/pgdata`, `POSTGRES_PASSWORD` (generated secret, stored only in Railway), `DATABASE_URL` (composed from those values and `RAILWAY_PRIVATE_DOMAIN`; resolves to `postgres.railway.internal:5432`, database `autopilot`)
  - Volume: `postgres-volume` (`c2d9aa22-e2a7-432d-99d3-4e023d22f721`), mount path `/var/lib/postgresql/data`, region `iad`; no public domain
- The testnet-only secrets were copied from the local `.env` file (the same values as Netlify production). They live only in Railway service variables, not in the repo. `DEMO_ENDPOINTS` is not set, so the demo faucet and "Run keeper now" stay off.

## Notes

- Railway injects `PORT` and probes the health check on that port. The web start script listens on port 3000 (`next start -H 0.0.0.0 -p 3000`), so the `web` service sets `PORT=3000`. Without it, Railway probed port 8080, the deploy stayed in DEPLOYING, and the domain answered 404 "Application not found".
- `.railwayignore` keeps local artifacts (`.env*`, `node_modules`, `.next`, `.netlify`, `.agents`, `.claude`, `.cloud-attachments`, `.local-drafts`, `skills-lock.json`, `data`, `target`) out of the upload. The first upload without it was 270 MB and the upload endpoint answered HTTP 413.
- Railway does not run Netlify scheduled functions. The `keeper` service is the public keeper and runs every 15 s. Commit `2c0029d` makes the standalone keeper call `discoverVaults` from the factory before each tick: a fresh SQLite cache has no vaults, and the old keeper loop only refreshed vaults that were already in the cache.
- Old SQLite caches remain on persistent volumes at `/data` inside each service (`DATA_DIR=/data`, checked via `RAILWAY_VOLUME_MOUNT_PATH=/data` on the web service). Since the shared Postgres rollout on 2026-12-30, both services use the one shared Postgres database instead; the SQLite files stay as the rollback fallback and still hold the waiting/failed rows from before rollout. Filled attempts are rebuilt from `order_executed` chain events on dashboard load and tick. Before 2026-12-29 the cache lived in `/tmp/autopilot-data`, so waiting/failed rows could be lost on redeploy.
- Missed-fill monitor schedule: `apps/web/instrumentation.ts` starts the monitor in the web server process when Next starts. On Railway (`RAILWAY_ENVIRONMENT` is set) it runs by default: first check 15 s after start, then every 15 min. Each check reads the shared Postgres cache store, logs `[monitor] check: ...`, and when an error finding exists (missed fill, stuck pending tx, stale keeper) it POSTs the summary to `ALERT_WEBHOOK_URL` (payload has `text`, `content` and `summary`). If `ALERT_WEBHOOK_URL` is not set it logs `[monitor] alert not sent: ALERT_WEBHOOK_URL is not set`. The webhook URL is never logged and is not stored in the repo. `/api/monitor` runs the same check on demand (HTTP 503 on error findings).
- Deploys upload the current local tree (like `railway up`), not a GitHub hook. To deploy commit `X`:
  - `RAILWAY_TOKEN=<project token> npx @railway/cli up --service web --detach`
  - `RAILWAY_TOKEN=<project token> npx @railway/cli up --service keeper --detach`
  - Make a project token in Railway → Project → Settings → Tokens (or `projectTokenCreate` in the GraphQL API).
- Token for automation: `RAILWAY_API_TOKEN` (account token, Freebuff project secret) creates the project, services, variables and domains through the Railway GraphQL API (`https://backboard.railway.com/graphql/v2`). The CLI `railway link` answered `Unauthorized` with this account token; the CLI deploys used a project token instead. Temporary project tokens created for a deploy are deleted after use.

## Shared database (provisioned and rolled out 2026-12-30)

One shared Postgres database now serves `web` and `keeper`, with SQLite as the local fallback. The `Postgres` service is in the `production` environment in region `iad`; `web` and `keeper` both set `DATABASE_URL` to the Railway reference `${{Postgres.DATABASE_URL}}`. Keeper was rolled out first, then web. The shared database started empty and was filled from the factory and chain events.

What the store does:

- `openStore` (`apps/keeper/src/db.ts`) picks Postgres when `DATABASE_URL` is set and SQLite in `DATA_DIR` when it is unset or empty. The interface is async and both backends have the same methods and behavior.
- If `DATABASE_URL` is set and the database cannot be reached or set up, `openStore` throws. The keeper exits at startup; web data requests return errors and `/api/health` reports `db writable` as false. There is no fallback to SQLite while `DATABASE_URL` is set.
- Both services create the schema under a Postgres transaction advisory lock (`pg_advisory_xact_lock`), so starting together is safe. The shared database starts empty: there is no migration of rows from either SQLite file. The chain is the source of truth, so the keeper rediscovers vaults from the factory and rebuilds fills from `order_executed` chain events.
- New shared schema stores `vaults`, `orders`, `attempts` and `kv`. The unused `prices` table is not created (an old SQLite file may still have it; the code ignores it).
- A partial unique index `idx_attempts_ok_tx` on `attempts(vault_id, tx_hash) WHERE result = 'ok'` with `ON CONFLICT DO NOTHING` stops `web` and `keeper` from adding duplicate successful rows for the same fill. Waiting and failed rows are not blocked.
- `npm run doctor`, `npm run monitor` and `npm run e2e` also use `DATABASE_URL` when it is set, and SQLite otherwise.
- New dependency: `pg` (and the type-only `@types/pg`).

Rollout done on 2026-12-30, in this order:

1. Added the `Postgres` service to the `autopilot` Railway project in the same `production` environment and region `iad`, with the private `postgres-volume` mounted at `/var/lib/postgresql/data`. No public domain was enabled.
2. Set `DATABASE_URL` on the `keeper` service to `${{Postgres.DATABASE_URL}}` and deployed `keeper` first (deployment `be203649-5326-4e00-b91d-eaf593235b8e`, SUCCESS at ~10:26:38 UTC). Logs showed `[keeper] store: shared Postgres (DATABASE_URL)`, `discovered 11 vault(s) from the factory`, history rebuild lines from `order_executed` events, and a normal tick.
3. Set `DATABASE_URL` on the `web` service to the same `${{Postgres.DATABASE_URL}}` and deployed `web` second (deployment `85a748dc-475f-4c15-8ceb-5d5386528963`, SUCCESS at 10:28:46 UTC). Logs showed the monitor schedule and `[monitor] check: active=1 due=0 missed=0 stuck=0 findings=0 ok=true`.
4. Live checks after both deploys: `/api/health` returned `ok: true` with `db writable` detail `shared Postgres database is writable`; `/api/monitor` returned `ok: true` with `activeOrders: 1` from the shared rows populated by keeper; `/` returned HTTP 200.
5. The old `/data/autopilot.db` SQLite volumes remain mounted for rollback. No cleanup was done.

Rollback:

1. Remove `DATABASE_URL` from `web` and `keeper` (or unset it) and redeploy or restart both.
2. Each service falls back to its own `/data/autopilot.db` SQLite file again. The old waiting/failed rows are still there; the shared Postgres rows stay in Postgres but are no longer read. Chain state and funds are not touched.
3. Roll back both services together. If only one service is switched back, `web` and `keeper` use different stores again.

Limits of this rollout:

- No row migration from SQLite to Postgres. Local waiting/failed history does not move; filled attempts rebuild from chain events on the next ticks and dashboard loads.
- Both services must set the same `DATABASE_URL`; a typo or a database outage while the variable is set fails closed rather than switching to SQLite.
- Shared-DB mode was checked locally against a temporary Postgres instance (two simultaneous processes, shared reads/writes, duplicate fill dedupe, advisory-lock schema creation) and with SQLite tests, and is now running on Railway with both services verified. `npm run test:postgres` now starts a temporary Postgres 17.12 server and runs that integration test automatically without a manual database.
- The shared database has no rows copied from the old SQLite caches. Waiting and failed rows created before rollout stay only in the old SQLite files until rollback.

## Checks (2027-01-01 08:14-08:16 UTC, main deployed, commit `a9dff7f`)

- Merge: `main` fast-forwarded from `c123726` to `a9dff7f` and pushed to `origin/main` (smart-account backoff, per-policy store lock and landing proof strip).
- `web` deployment `7ec238f5-7185-4e5f-8151-a2e4c2e3461f`: SUCCESS (created 2027-01-01T08:13:56Z, success at ~08:15:25Z). Uploaded the local tree at `a9dff7f` with `railway up --service web --detach`.
- `keeper` deployment `ad47dd9f-9fb9-4efd-891f-2db880ac5135`: SUCCESS (created 2027-01-01T08:14:10Z, success at ~08:15:51Z). Uploaded the local tree at `a9dff7f` with `railway up --service keeper --detach`.
- Live checks: `GET /` -> HTTP 200 and shows the updated proof strip: `Ledger 6500147 – 6500419`, `Factory deployed 447093e7…9ba00d`, and the new vault, keeper fills, cancel and withdraw rows. `GET /api/health` -> `ok: true` (current factory, oracle feed, demo pool quote, keeper funded, shared Postgres database writable). `GET /api/monitor` -> `ok: true`, `activeOrders: 1`, no findings.
- Temporary project tokens `deploy-main-web-2027-01-01` and `deploy-main-keeper-2027-01-01` were deleted after use; the project token list is empty.

## Checks (2026-12-30 10:28-10:29 UTC, Railway Postgres provisioned, keeper then web rolled out)

- `Postgres` service `695fbe27-f5f5-420f-932d-e5fe9e026ecc`, image `postgres:17-alpine`, deployment `453a3778-959b-4c78-a661-175ea209d402`: SUCCESS, volume `postgres-volume` (`c2d9aa22-e2a7-432d-99d3-4e023d22f721`) READY at `/var/lib/postgresql/data` in region `iad`. Logs: `PostgreSQL 17.12`, `listening on IPv4 address "0.0.0.0", port 5432`, `database system is ready to accept connections`. No public domain.
- `DATABASE_URL` variable on both `keeper` and `web` is `${{Postgres.DATABASE_URL}}`; the resolved value points to `postgres.railway.internal:5432`, database `autopilot`, with a password set. The password value is not logged or stored in the repo.
- `keeper` deployment `be203649-5326-4e00-b91d-eaf593235b8e` (created 2026-12-30T10:25:06Z): SUCCESS at ~10:26:38 UTC, replaces `e86ee933-6e39-484a-9336-cf89426a5c01`. Logs: `[keeper] store: shared Postgres (DATABASE_URL)`, `[keeper] started for GAEHJTD72ELYGBK4UWPZPGWZYBSKFURCEKGBU32G2QWDSVYYYDNCS4FW every 15000 ms`, `[keeper] discovered 11 vault(s) from the factory`, chain-event history added fills, `[keeper] tick {"checked":1,...,"triggerWaiting":1}`. The keeper created the schema on the empty shared database.
- `web` deployment `85a748dc-475f-4c15-8ceb-5d5386528963` (created 2026-12-30T10:27:11Z): SUCCESS at 10:28:46 UTC, replaces `bf6afd9b-2dcc-4c42-96eb-fba49a83f7bc`. Logs: `✓ Ready in 118ms`, `[monitor] schedule enabled: first check in 15000 ms, then every 900000 ms`, `[monitor] check: active=1 due=0 missed=0 stuck=0 findings=0 ok=true`.
- Live checks: `GET /` → HTTP 200; `GET /api/monitor` → HTTP 200 `{"ok":true,"activeOrders":1,"dueOrders":0,"missedFills":0,"stuckPending":0,"findings":[]}`; `GET /api/health` → HTTP 200 `ok: true` with checks including `db writable` → `shared Postgres database is writable`.
- Shared-database proof: keeper logged the shared Postgres store and populated the fresh shared database (11 vaults, active order); web's `/api/health` reported the shared Postgres store writable and `/api/monitor` read `activeOrders: 1` from those shared rows. Both services reference the same `Postgres` service `DATABASE_URL`.
- Temporary project tokens for the two uploads were deleted after use; token list cleanup reported deleted for both. `.railwayignore` now also excludes `.local-drafts/`.

## Checks (2026-12-30 09:53 UTC, web redeployed with monitor schedule, commit `5dabbdd`)

- `web` deployment `bf6afd9b-2dcc-4c42-96eb-fba49a83f7bc` (created 2026-12-30T09:52:03Z): SUCCESS at 2026-12-30T09:53:35Z. It replaces `19e13fad-e608-4c9d-9bed-f98db7dc2c6e`.
- Startup logs: `✓ Ready in 187ms`, `[monitor] schedule enabled: first check in 15000 ms, then every 900000 ms`, then `[monitor] check: active=1 due=0 missed=0 stuck=0 findings=0 ok=true`.
- Live checks: `GET /api/monitor` → HTTP 200 `ok: true` (activeOrders 1); `GET /api/health` → HTTP 200 `ok: true`; `GET /` → HTTP 200.
- `ALERT_WEBHOOK_URL` was not set in the `web` service variables at deploy time. Add it in Railway → service `web` → Variables to turn on alert POSTs; the URL is a secret and stays out of the repo. The scheduler reads variables at server start, so redeploy (or add the variable, which triggers a deploy) after setting it.
- Temporary project tokens for this deploy were deleted.

## Checks (2026-12-29 07:55 UTC, web redeployed from `main`)

- `web` deployment `879263b8-82e8-4c67-b7b0-e0c0907035bb` (2026-12-29T07:55:29Z): SUCCESS, volume `/data`, build `npm run build`, start `npm run start -w web`. It uploads the local tree at `main` (`0cc2421`), so the web service now has the history sync overlap fix `f2e27e1` too. It replaces deployment `0a2a4998-b938-4eae-ba2b-172c3ff3c40a` (build `07610ba`).
- Site checks after the deploy: `GET /` → 200; `GET /app?vault=CCPRLNVC…OP4` → 200 (contains "Pool price is 0.2% below the oracle price" and "Testnet — test funds only. USDC on testnet has no real value."); `GET /api/state?vault=CCPRLNVC…OP4` → 200 with 16 ok attempts, DCA #1 `completed`, trigger #2 `active`, balances 40 XLM + 80.5547714 testnet USDC; `GET /brag.mp4` → 200 `video/mp4`; `GET /brag.jpg` → 200 `image/jpeg`.
- `GET /api/health` → `ok: true`, all 7 checks pass (oracle price7 `1105767`, age 106 s; demo pool quote: 10 XLM -> `38094603` raw USDC vs floor `10947093`, 10 USDC -> `902299181` raw XLM vs floor `895306153`).
- `keeper` deployment stays `e86ee933-6e39-484a-9336-cf89426a5c01` (SUCCESS, 07:45:33Z).

## Checks (2026-12-29 07:45 UTC, keeper redeployed from `main`)

- `keeper` deployment `e86ee933-6e39-484a-9336-cf89426a5c01`: SUCCESS (build command `echo no build for keeper`, start `npm run keeper`, volume `/data`). It uploads the local tree at `main` (`f2e27e1` history sync overlap fix `RESCAN_OVERLAP_LEDGERS = 120` plus the two docs commits after it). Logs: `[keeper] started for GAEHJTD72ELYGBK4UWPZPGWZYBSKFURCEKGBU32G2QWDSVYYYDNCS4FW every 15000 ms`, then a tick every 15 s: `[keeper] tick {"checked":1,"executed":0,"waiting":0,"failed":0,"pending":0,"notDue":0,"triggerWaiting":1}`. The one checked vault is the demo vault `CCPRLNVC…OP4` (its limit-sell trigger waits for the target price); no `history sync failed` line. The `web` service is still on deployment `0a2a4998-b938-4eae-ba2b-172c3ff3c40a` (build `07610ba`) and was not redeployed.
- Previous `keeper` deployment `525fca53-0c65-4ee6-aa60-2a26312877fe` (build `07610ba`) is superseded.

## Checks (2026-12-29 06:17-06:31 UTC, code commit `07610ba`)

- `web` deployment `0a2a4998-b938-4eae-ba2b-172c3ff3c40a`: SUCCESS. Previous deployment in the same release: `2947a435-3c04-4b7f-808f-1a4ffe6c2ba9` (first build with the new factory, fresh demo vault and `/data` volume; the later one adds the oracle-aggregator UI wording).
- `keeper` deployment `525fca53-0c65-4ee6-aa60-2a26312877fe`: SUCCESS. Logs: `[keeper] started for GAEHJTD72ELYGBK4UWPZPGWZYBSKFURCEKGBU32G2QWDSVYYYDNCS4FW every 15000 ms`, `[keeper] discovered 3 vault(s) from the factory`, `[keeper] history: added 1 filled attempt(s) from chain events`, then a tick every 15 s; it later discovered more vaults as e2e created them.
- Live keeper fills on the new factory: fresh demo vault `CCPRLNVC…OP4` DCA order #1 at tx `965574b80383ec5b69a0215dbd80689faedf208133e711dc9f250a4b69937492` (ledger 6500335, oracle price7 1112709) and `137d358bf8335ea4f45314d71d726fc63d90a07e3bca6d98feca685ff1df860b` (1798525641, oracle price7 1114227); it also filled e2e vault `CBM5QJIQ…BWWL` and `CD7CY6XI…XK73` (shared factory vault discovery).
- `GET /` → 200, contains `id="demo"`, the testnet wording and the `app?vault=CCPRLNVC…OP4` link.
- `HEAD /brag.mp4` → 200, `content-type: video/mp4`, `content-length: 24176556`, `accept-ranges: bytes`.
- `GET /api/health` → `ok: true` (all 7 website checks passed at check time; `doctor` checks 11 items including oracle sources).
- `GET /app?vault=CCPRLNVC…OP4` → 200, shows the oracle card and "Pool price is …% below the oracle price" (snapshot at check time), balances and orders.
- `GET /api/state?vault=CCPRLNVC…OP4` → 200 with 2 orders (DCA #1 active, limit-sell trigger #2 active) and 2 Railway keeper attempts with tx links; balances 110 XLM + 53.9529673 testnet USDC at snapshot time.
- `GET /api/health` oracle row showed the Chainlink fallback price (`1114306`, age 3 s) at 06:30 UTC, and the website check `oracle sources` passes against the new factory.

## Older checks (2026-12-28, commit `2c0029d`, history)

- `web` deployment `1465ebdc-22af-4758-a2a1-4c19c1572ba5`: SUCCESS; `keeper` deployment `ddcefeea-9d26-4ccc-b186-d286af9d41df`: SUCCESS. Those deployments used `DATA_DIR=/tmp/autopilot-data`, `DEMO_MAX_ORDER_XLM=20` and the old factory `CA6MFB…SFG`; they are superseded by the 2026-12-29 release above.
- Old Netlify production keeper: `KEEPER_DRY_RUN=1` was added to the Netlify production environment on 2026-12-28, but Netlify applies an environment change only after a new production deploy, and Netlify production deploys are still blocked on credits.

## History

- The old Netlify hosts (draft deploy `6b321f94e4d4ad24f689de48` and the main site `autopilot-stellar`) now return 503. They were the earlier public host and are history only; they are not backup links. See `docs/deploy-netlify.md`.
- Old vaults `CDGZLSRD4Q5ARRT7GBSRFDEKCCYAY6K5V7L6JZGGOMJ3DIMLSWF4ZG2J` (drained) and `CD5LPA2JF3EG5AUVAU6FKKDP2TT4VAQLWT7X2NOJ7SNTEDUVYUPLNQPK` stay in `docs/evidence.md` as history only.
