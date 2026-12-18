# Contributing to Agentrail

Thanks for your interest in contributing to **Agentrail**, the open-source (Apache-2.0) **Agent Experience (AX)** platform! We welcome bug reports, Core API/web/simulation runner/journey linker improvements, CLI and GitHub Action enhancements, check accuracy fixes, new protocol checks, self-hosting improvements, and documentation updates.

Questions or ideas? Join the [Agentrail Discord community](https://discord.gg/662VDDmDc) or browse [`good first issue`](https://github.com/agentrail-co/agentrail/issues?q=is%3Aopen+label%3A%22good+first+issue%22) on GitHub.

## Local setup

```bash
pnpm install          # Node 24 (.node-version) and pnpm 11
pnpm build            # builds Core and bundles the CLI
pnpm test             # Core unit tests, the CLI, and repository scripts
node examples/demo-site/server.mjs &
node cli/dist/cli.js check http://127.0.0.1:4321
```

The readiness and CLI checks use synthetic fixtures. `pnpm lint`, `pnpm typecheck`, `pnpm verify:notice`, and `pnpm check:catalog-docs` are the rest of CI; `pnpm e2e:packed` packs the CLI, installs it in an empty directory, and runs it against a mock with every network attempt recorded.

## Ways to contribute

- **Dispute or improve a readiness check:** If a check misread a valid OpenAPI, GraphQL, MCP, `llms.txt`, or Markdown setup, open a **Check Dispute** issue or submit a pull request with a minimal synthetic fixture.
- **Add a new check or protocol spec:** `pnpm scaffold:check <family> <check-id>` stubs the check and its five synthetic cases (valid, invalid, missing, blocked, unsupported). New checks start as emerging; changes that affect scoring weights or the scored catalog start with a short proposal in [`rfcs/`](./rfcs/) (see [GOVERNANCE.md](./GOVERNANCE.md)).
- **Improve the CLI, the Action, remediation prompts, or CI reporters:** add outputters (SARIF, JUnit, GitLab Code Quality, etc.) or recipes.

## Repository ownership

Core, readiness engine, CLI, and Action changes are developed and reviewed here.

For the full Core stack, follow [Self-hosting Agentrail](./docs/self-hosting.md)
and run `docker compose up -d --wait` from the repository root.

## Pull request rules

1. **Developer Certificate of Origin (DCO):** Every commit must include a `Signed-off-by` line certifying that you have the right to submit the contribution under the applicable terms. Core contributions use [Apache-2.0](./LICENSE). Preserve upstream terms and attribution for third-party material. Git adds the sign-off with:
   ```bash
   git commit -s -m "fix(readiness): handle RFC 9727 link-set media type"
   ```
2. **Synthetic fixtures only:** Never commit raw scraped pages from third-party commercial sites, production logs, customer names, or credentials. Keep test fixtures minimal and synthetic (using `example.com`).
3. **Keep PRs focused:** One logical fix or feature per pull request, with unit tests that fail without your change.
4. **Format and check locally:** Before opening a PR, run `pnpm lint`, `pnpm typecheck`, and `pnpm test`.

## Review process

- Maintainers review community pull requests and respond on a best-effort basis.
- First-time contributor workflows require maintainer approval before GitHub Actions CI runs.

## Code of Conduct

All contributors and maintainers agree to follow the [Code of Conduct](./CODE_OF_CONDUCT.md).
