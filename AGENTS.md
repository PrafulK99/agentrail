# Agentrail agent map

This repository is the source of truth for Agentrail Core, the Agent Readiness
engine, the published CLI, and the GitHub Action.

| Path                            | What it is                                                               |
| :------------------------------ | :----------------------------------------------------------------------- |
| `apps/`                         | Core API, Web, and supporting services.                                  |
| `docker/`                       | Bootstrap assets for the self-hosted stack.                              |
| `packages/agent-readiness/`     | The check engine: catalog, checks, scoring, fix-step templates. Pure.    |
| `packages/readiness-probe/`     | Reads a site the way agents do; URL policy and User-Agent policy.        |
| `packages/readiness-contracts/` | The schemas the engine and probe share.                                  |
| `packages/config/`              | TypeScript presets.                                                      |
| `cli/`                          | `agentrail-cli`: `agentrail check` plus the signed-in Cloud commands.    |
| `action/`                       | The composite GitHub Action (`agentrail-co/agentrail/action@v1`).        |
| `scripts/`                      | `verify:notice`, `check:catalog-docs`, `scaffold:check`, packed-CLI E2E. |
| `examples/demo-site/`           | A synthetic site to scan.                                                |

Development and review happen here. To run Core from the repository root, see
[Self-hosting Agentrail](./docs/self-hosting.md) and run `docker compose up -d --wait`.

## Commands

- `pnpm install`, then `pnpm build` (Core and the CLI bundle), `pnpm lint`, `pnpm typecheck`, `pnpm test`.
- One package: `pnpm --filter <name> test` (`agentrail-cli`,
  `@agentrail/agent-readiness`, …); one file: `pnpm --filter agentrail-cli exec vitest run test/check.test.ts`.
- `pnpm verify:notice` and `pnpm check:catalog-docs` (`--write` regenerates
  the README table); `pnpm e2e:packed` packs and installs the CLI and runs it
  against a mock with every network attempt recorded.
- Node 24 for development (`.node-version`); the CLI supports Node 22.12.0 or newer.

## Rules no machine can check

- Understand the existing code before editing; keep a pull request to one
  piece of work. Bring `main` in with `git merge --no-ff`; never rebase a
  shared branch, amend a pushed commit, or force-push.
- Every commit is signed off (`git commit -s`, the DCO).
- A test must earn its place: finish "this test fails if someone …" with a
  realistic change, and watch it fail by making that change.
- Never hide a failure: no swallowed error, no default for a value that must
  exist. Handle only the errors a line can raise, by name.
- `agentrail check` contacts only the site it scans: it never imports the
  CLI's telemetry, update check, session or sign-in code (ESLint, a static
  import test and a recorded-network test hold it to that). Its exit codes
  are 0, 1, 2, 4 and 5 (an unexpected error, never 1), and every output
  states its profile and coverage.
- The engine never touches the network; the probe records and never
  scores. Who the probe says it is comes from its `UserAgentPolicy`, and
  where it may go from its `UrlPolicy`, checked at the socket.
- Test fixtures are minimal and synthetic (example.com): never a captured
  third-party site, a customer's data, or a secret.
- A specification the engine vendors is pinned in
  `packages/agent-readiness/src/specifications/lock.json` and attributed in
  `NOTICE` with its license text in `LICENSES/` (`pnpm verify:notice`).
- New scored checks and scoring changes go through an RFC (`rfcs/`,
  GOVERNANCE.md).
- Releases: release-please (component `cli`) opens the Release PR; never
  publish by hand. Remove `release-as` from `release-please-config.json`
  after the first release from this repository.
