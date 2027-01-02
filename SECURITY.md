# Security Policy

## Scope

Autopilot is **testnet only**: Stellar testnet with test XLM and test USDC. It
holds no real funds. The contracts, keeper, scripts and app have **not been
audited** and are not ready for mainnet.

The audit readiness notes and known limits are in
[`docs/audit-readiness.md`](docs/audit-readiness.md).

## Reporting a vulnerability

Do not open a public issue for a security problem. Report it privately:

1. Open the repository on GitHub.
2. Click the **Security** tab.
3. Click **Report a vulnerability**.

This uses GitHub private vulnerability reporting.

Please include:

- What is affected (vault, factory, oracle, keeper, API route or SDK).
- Steps to reproduce, or a small proof of concept.
- The impact you expect.
- Any limits or assumptions.

Never put real private keys, seed phrases, tokens, webhook URLs or `.env`
contents in a report. If a test key is exposed, say so and do not paste the
value.

## What to expect

This is a small testnet project maintained on a best-effort basis. We will
confirm the report, ask for details if needed, and tell you when a fix is
planned or released. We do not offer a bug bounty or a response-time guarantee.

## Supported versions

Only the current `main` branch receives fixes. Older deployments, vaults and
factories are historical evidence and do not receive updates.
