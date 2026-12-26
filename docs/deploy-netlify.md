# Public host guide (Netlify)

This guide puts the web app on a public URL with Netlify. Netlify sets `NETLIFY=true` during the build and `SITE_ID` at runtime. On that host the demo endpoints (`/api/faucet`, `/api/keeper/tick`, `/api/demo-token`) are off by default, and there is no background keeper. The read-only dashboard, order preview, proof strip, light/dark mode and share card work without secrets.

Testnet only. Test funds only. TUSDC is a test token.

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
   | `ADMIN_SECRET` | your testnet issuer key | testnet only |
   | `DEPLOY_SECRET` | your testnet sponsor key | testnet only |
   | `NEXT_PUBLIC_SITE_URL` | `https://<your-domain>` | optional; Netlify sets `URL` for the share card links |

   Leave `DEMO_ENDPOINTS` unset so the demo endpoints stay off on the public host. Leave `DEMO_TICK_TOKEN` unset too.
4. Deploy. Read the deploy log and check that the Next.js runtime ran (the log shows the Next.js adapter and the server function). Then open `https://<your-domain>/app?vault=CBEPERGQ4PUIPGLZWGKE7EMWCE4PF5YBMH6J4SQSDTGQYKOT2FV6UYME` and check:
   - the testnet notice is at the top;
   - oracle and pool prices show numbers (no error text);
   - the faucet buttons and "Run keeper now" are not shown;
   - the keeper line says this public host has no background keeper;
   - `/api/demo-token` answers `{"enabled":false,"token":null}`;
   - the landing page shows eight testnet proof links, and the share card image loads.
5. Add the public URL to `README.md` (top of the Judge quickstart) and to `docs/submission.md`.

`netlify.toml` already has the plugin block below. Keep it: without the plugin, Netlify uploads only the static `.next` files, the pages and `/api/health` answer 404, and the build log has no "Using Next.js Runtime" line.

```toml
[[plugins]]
  package = "@netlify/plugin-nextjs"
```

Do not add the plugin to `package.json`. Netlify installs it during the build.

## What the first deploy did (2026-12-26)

- Site: `autopilot-stellar`, id `ee797d67-7dbd-4cc0-b069-f270b9b5656c`, URL https://autopilot-stellar.netlify.app, team `bolabeatz`.
- Environment variables set on the site: `DATA_DIR`, `KEEPER_SECRET`, `ADMIN_SECRET`, `DEPLOY_SECRET` (secrets, production context), `NEXT_PUBLIC_SITE_URL`. `DEMO_ENDPOINTS` and `DEMO_TICK_TOKEN` are unset.
- The site was deployed with the Netlify CLI from a local build, not with the Git import in step 1. The site is not linked to GitHub, so a push does not deploy it. To deploy again from this repo:

  ```bash
  npm install --no-save --package-lock=false @netlify/plugin-nextjs@5.16.13
  REPO="$PWD"
  (cd /tmp && npx netlify-cli@latest deploy --build --prod --site ee797d67-7dbd-4cc0-b069-f270b9b5656c --cwd "$REPO")
  ```

  The plugin install uses `--no-save`, so `package.json` and the lockfile do not change. The `cd /tmp` and `--cwd` form skips the Netlify CLI workspace prompt (this repo is an npm workspace with three packages) while the build still runs at the repo root. Do not pass `--filter web`: that moves the build to `apps/web` and breaks the config paths.
- The new site first asked visitors to log in with Netlify (`sso_login: true`, the team default). It was set to public with a site update (`PATCH /api/v1/sites/<id>` with `{"sso_login":false}`), or in the UI under project configuration, Access & security, Visitor access. If you create a new site, check this setting before you share the URL.
- Checks after the deploy: `/`, `/app` and `/app?vault=<demo vault>` answer 200; the testnet notice is present; oracle and pool prices show numbers; no faucet or "Run keeper now" controls; the keeper line says the public host has no background keeper; `/api/demo-token` answers `{"enabled":false,"token":null}`; `/api/faucet` and `/api/keeper/tick` answer 403; `/api/health` answers 200; `/api/state`, `/api/orders` and `/api/prices` answer 200; the landing page has all eight proof links; the share card image answers `image/png`.

## Honest limits on a public host

- No background keeper runs on Netlify. Orders fill when a keeper runs elsewhere (`npm run demo` or `npm run keeper`).
- SQLite in `/tmp` is per-instance cache. The chain is the source of truth.
- The demo faucet, demo token and "Run keeper now" are off unless you set `DEMO_ENDPOINTS=1` on purpose. They also need `DEMO_TICK_TOKEN` and a keeper.
- The fee-bump sponsor has small in-memory limits (10 per address per hour, 200 per day) that reset on a cold start.
- The API routes use the Node.js runtime and the native module `better-sqlite3`. Netlify does not support native modules or the filesystem in Node.js Middleware. This app has no middleware, so keep API routes on the Node.js runtime.
- Netlify Functions can have a cold start, so the first request after a quiet period can be slow.
- The Git import path in step 1 has not been run from this repo. The first deploy used the CLI local build (see above). If you switch to Git import, the CLI needs a local plugin install that Git builds do not need.
