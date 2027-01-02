# Changelog

All notable changes to Autopilot are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses
testnet-only releases. Older transaction-level history is in
[`docs/evidence.md`](docs/evidence.md).

## [Unreleased]

### Added

- `docs/api.md` with the web API endpoint list, access rules and limits.
- `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and
  `.project-prep-review.md`.
- Dependabot configuration for npm, Cargo and GitHub Actions.
- Dependabot alerts and private vulnerability reporting enabled on GitHub.
- CI now runs the full `npm test` command and `npm run build`.

### Changed

- The repository moved to the `waypoint-works` GitHub org. README links now
  point to the new owner.
- `.gitignore` now also ignores `build/` and `*.wasm` output.

### Fixed

- Audited the repo with the `project-prep` tool. The false positives are
  recorded in `.project-prep-review.md`.
