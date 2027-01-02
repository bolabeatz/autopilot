# Contributing to Autopilot

Thank you for your interest. Autopilot is a testnet-only order desk on Stellar.
All work stays on Stellar testnet with test XLM and test USDC. Do not add
mainnet support, real funds or production keys.

## Rules

- Never commit secrets, `.env` files, private keys or seed phrases. Use
  `.env.example` for names only.
- Do not print secrets, tokens or webhook URLs in logs, tests or issue reports.
- The vault contract enforces every rule on-chain. Do not move a check out of
  the contract or let the keeper hold user funds.
- Keep failure behavior fail closed. Do not add a path that serves or fills
  without the on-chain checks.
- Do not present mock data, local chains or project-run keeper fills as
  independent use.
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

Requirements: Node.js 22.12 or later. Rust is needed for contract tests. Stellar
CLI is optional for the quickstart path.

```bash
git clone https://github.com/waypoint-works/autopilot.git
cd autopilot
npm ci
cp .env.example .env
npm run demo
```

No keys are needed for the demo path. `npm run demo` creates and funds a testnet
keeper key. Use testnet keys only in `.env`. Never commit it.

## Checks

```bash
npm run typecheck     # SDK, keeper and web typecheck
npm test              # contract tests and Vitest unit tests
npm run build         # Next.js production build
npm run verify        # testnet deployment record check
```

Run the checks that cover your change before you open a pull request. The
contract tests need Rust and the `wasm32v1-none` target.

## Pull requests

1. Open an issue first for large changes, so the design can be discussed.
2. Create a branch from `main`.
3. Make a small, focused change with tests.
4. Run the relevant checks.
5. Describe what changed, how you tested it, and what you could not test.
6. Keep the PR free of secrets and unrelated formatting changes.

## Security and conduct

Report security problems privately through the repository's **Security** tab as
described in [SECURITY.md](SECURITY.md). Do not open a public issue for a
vulnerability. For conduct problems, contact the maintainers through GitHub.
