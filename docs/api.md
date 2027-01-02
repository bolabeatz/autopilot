# API reference

Base URL for the hosted testnet app:
`https://autopilot-stellar.up.railway.app`

Autopilot has a Next.js web app and an HTTP API. All routes are **testnet
only**. Read-only routes need no login or wallet. The app contract calls are
built by `/api/tx/build` and signed in the user's wallet.

## Read-only routes

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | Health check for the app and its data store |
| GET | `/api/state?vault=<C...>` | Vault state: balances, orders, recent fills and keeper status |
| GET | `/api/orders?vault=<C...>` | Orders for a vault |
| GET | `/api/prices` | Live Reflector price and XLM/USDC pool price |
| GET | `/api/quote` | Swap quote for a pair and amount |
| GET | `/api/monitor` | Missed-fill check over the cache store. Answers `503` on a finding |

## Transaction routes

| Method | Path | Description |
|---|---|---|
| POST | `/api/tx/build` | Builds an unsigned transaction for a validated action: create vault, deposit, withdraw, create DCA, create trigger, cancel order or pause. The action schema is checked with Zod |
| POST | `/api/tx/submit` | Submits a signed transaction. Can wrap an allowed single call in a fee bump paid by the testnet sponsor, within fixed per-address and daily limits. Client-supplied fee-bump XDR is rejected |

## Demo and keeper routes

| Method | Path | Access |
|---|---|---|
| GET | `/api/demo-token` | Returns the demo token only to same-origin requests from the dashboard page. Off on public hosts by default |
| POST | `/api/faucet` | Testnet USDC faucet. Needs the `x-demo-tick-token` header that matches `DEMO_TICK_TOKEN`. Off on public hosts by default. Limits: one send per address per 10 minutes and 1,000 testnet USDC total per address |
| POST | `/api/keeper/tick` | Runs one keeper tick. Needs the demo token where demo endpoints are on, or the `x-keeper-tick-token` header that matches `KEEPER_TICK_TOKEN`. Fails closed with `403` when neither token matches |

## Pages

`/` is the landing page, `/app` is the dashboard (`/app?vault=<C...>` works
read-only), and `/keepers` is the public keeper guide and fee dashboard.

## Local run

```bash
git clone https://github.com/waypoint-works/autopilot.git
cd autopilot
npm ci
cp .env.example .env
npm run demo
```

The web app is then at `http://localhost:3000`. `npm run doctor` checks the
local setup. See the README for all environment variables and access rules.
