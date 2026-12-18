<p align="center">
  <a href="https://www.agentrail.co">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="./.github/assets/logo-light.svg" />
      <img alt="Agentrail — Open-Source Agent Experience (AX) Platform" src="./.github/assets/logo-light.svg" width="280" />
    </picture>
  </a>
</p>

<h1 align="center">The Open-Source Agent Experience (AX) Platform</h1>

<p align="center">
  <strong>See how AI agents discover, choose, and use your product — then fix where they get stuck.</strong>
</p>

<p align="center">
  Agentrail is the open-source (Apache-2.0) Agent Experience platform for product and engineering teams building for AI agents. Run sandboxed coding-agent simulations across Claude Code, Codex, Cursor, and more; trace cross-surface agent journeys across your docs, MCP server, CLI, and API; capture agent feedback; and ship with built-in CI checks.
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 License" /></a>
  <a href="https://www.npmjs.com/package/agentrail-cli"><img src="https://img.shields.io/npm/v/agentrail-cli" alt="npm version" /></a>
  <a href="https://github.com/agentrail-co/agentrail/actions/workflows/ci.yml"><img src="https://github.com/agentrail-co/agentrail/actions/workflows/ci.yml/badge.svg" alt="CI Status" /></a>
  <a href="https://github.com/agentrail-co/agentrail/stargazers"><img src="https://img.shields.io/github/stars/agentrail-co/agentrail?style=flat" alt="GitHub Stars" /></a>
  <a href="https://discord.gg/662VDDmDc"><img src="https://img.shields.io/badge/Discord-Join%20community-5865F2?logo=discord&logoColor=white" alt="Join Agentrail Discord" /></a>
</p>

<p align="center">
  <a href="#what-agentrail-does">Platform</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#open-source-vs-agentrail-cloud">Open Source vs. Cloud</a> ·
  <a href="#self-host-agentrail-core">Self-Hosting</a> ·
  <a href="#add-it-to-every-pull-request">GitHub Action</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="https://www.agentrail.co/docs">Docs</a> ·
  <a href="https://discord.gg/662VDDmDc">Discord</a>
</p>

---

## What Agentrail does

- **Agent Simulations & Evaluations** — Run real coding agents (Claude Code, Codex, Cursor, OpenCode, Grok Build, Pi, OpenClaw) in isolated containers against real prompts and repositories. Replay sessions, benchmark against competitors, and measure whether agents choose your product and succeed.
- **Agent Journey Analytics & Observability** — Follow an AI agent across your website, docs, MCP server, WebMCP tools, CLI, and API as one linked journey (`packages/journey-linker/` + `packages/agent-identity/`). Track tool calls, error rates, latency, and verified agent identities.
- **Agent Feedback & Brand Vault** — Give AI agents a structured feedback endpoint to report where they got stuck, and maintain a Brand Vault with competitive intelligence, preference prompts, and actionable recommendations.
- **CLI & CI Checks** — Run `agentrail` from your terminal, coding agent, or GitHub Actions workflow against your self-hosted Core stack, Agentrail Cloud, or locally (`agentrail check`) to catch regressions before they ship.

---

## Quickstart

### 1. Self-host Agentrail Core (Docker Compose)

Run the full Agent Experience platform — web dashboard, API, journey linker, readiness scans, and optional local coding-agent simulations — on your own machine or server under Apache-2.0.

Requires Docker Engine 28+ (or Docker Desktop 4.39+) with Docker Compose 2.26+.

```bash
git clone https://github.com/agentrail-co/agentrail.git && cd agentrail
cp .env.example .env
docker compose up -d --wait
```

Open `http://localhost:3000`, create your first account, and verify it in the bundled Mailpit inbox at `http://127.0.0.1:8025`. Connect the CLI to your local stack with `agentrail login --server http://localhost:3000`. See the [self-hosting guide](./docs/self-hosting.md) for production setup, SMTP, BYOK keys, and local simulations (`--profile simulations`).

### 2. Try the Agent Readiness CLI right away (no signup, no Docker)

Requires Node.js 22.12.0 or newer.

```bash
npx agentrail-cli check https://example.com
```

Works on production, a PR preview, or your local dev server (`npx agentrail-cli check http://localhost:3000`). Prefer a global install? Run `npm i -g agentrail-cli`, then `agentrail check <url>`.

Prints an overall score, the top fixes ranked by score gain, and a ready-to-paste prompt for your coding agent (`--fix-prompt`). Want to test it right away? Start the bundled synthetic site in [`examples/demo-site`](./examples/demo-site/server.mjs) (`node examples/demo-site/server.mjs`) and run `npx agentrail-cli check http://127.0.0.1:4321`.

Prefer running from a coding agent? There are two sets of skills:

- **Self-hosted Core, local `agentrail check`, and Cloud tools:** `agentrail agent setup` (add `--server <url>` for your own Core) installs the `agentrail` skill bundled with the CLI (from this repository) and the Agentrail MCP server into Claude Code, Codex, and Cursor. In Claude Code you can also run `/plugin marketplace add agentrail-co/agentrail`, then `/plugin install agentrail@agentrail`.
- **Public readiness checks and guided Cloud setup:** `npx agentrail-skills@latest` installs [Agentrail's Agent Skills](https://github.com/agentrail-co/agentrail-skills) (`agentrail-check-readiness` checks a public site through Agentrail Cloud, `agentrail-getting-started` walks through setup).

### 3. Gate every pull request in CI

Add [`agentrail-co/agentrail/action@v1`](#add-it-to-every-pull-request) to any GitHub Actions workflow to catch agent-readiness regressions on preview builds before they ship.

---

## Open Source vs. Agentrail Cloud

Agentrail's own code in this repository is licensed under [Apache-2.0](./LICENSE) and runs without an Agentrail Cloud account. Third-party software, fonts, artwork, and vendored specifications keep their own terms: see [NOTICE](./NOTICE), [LICENSES/](./LICENSES/), and the [distribution notes](./docs/third-party-notices.md). [Agentrail Cloud](https://www.agentrail.co) builds on the same open-source engine and Core platform to add hosted infrastructure, model-assisted analysis, external lookups, and enterprise controls.

| Capability                       | Open Source (this repo, Apache-2.0)                                                                                                                                                                                        | Requires Agentrail Cloud                                                                                                                                                                                                                                                                 |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent Readiness CLI & engine** | All 139 checks (93 scored, 46 emerging) over HTTP and MCP via `agentrail check`, ranked fixes, `--fix-prompt` templates, JSON/Markdown/table output, `--fail-below`, `--emulate-agents`, and the GitHub Action (`action/`) | Model-decided site facts, external registry/search lookups (MCP registries, Wikipedia/Wikidata, etc.), rendered-page checks in headless Chrome (local `--browser` planned), scheduled scans, and comparable scores on the [public leaderboard](https://www.agentrail.co/agent-readiness) |
| **Self-hosted Core platform**    | Full Docker Compose stack (`api`, `web`, PostgreSQL, Redis, Inngest, Mailpit) with local email/password sign-in, web dashboard, readiness scans, recommendations, and no monthly caps                                      | Managed multi-tenant hosting, WorkOS SSO, SOC 2, BYOC / private VPC deployments, custom SLAs, and dedicated onboarding                                                                                                                                                                   |
| **Agent journey linking**        | Deterministic proof-based journey linker (`packages/journey-linker/`) joining steps via shared credentials, traces, markers, OAuth/CLI sessions, and verified agent identities (`packages/agent-identity/`)                | Probabilistic behavioral cross-surface linking for unauthenticated traffic (when agents do not share explicit credentials or tokens; see the [research paper](https://www.agentrail.co/research/following-the-agent)) and ClickHouse analytics storage                                   |
| **Agent simulations**            | Optional local simulation runner (`--profile simulations`) and credential gateway on your own Docker host with your own provider keys (BYOK)                                                                               | Managed cloud sandboxes across agent harnesses and model families with browser session replays — no local Docker socket or image builds to maintain                                                                                                                                      |
| **Runtime governance & trust**   | Core capture, identity verification, and self-hosted API/MCP endpoints                                                                                                                                                     | Hosted Actor Trust, managed Rust Agent Gateway, ES256 runtime policy enforcement, and dynamic scoped access                                                                                                                                                                              |
| **CLI signed-in commands**       | `agentrail login --server <url>` connects the CLI and coding agents to your self-hosted Core server                                                                                                                        | `agentrail login` (without `--server`) connects to Agentrail Cloud (`app.agentrail.co` / `mcp.agentrail.co`) for hosted workspaces and Cloud tools                                                                                                                                       |

> **Local vs. Cloud readiness scores.** Every `agentrail check` output explicitly states its profile (`local · HTTP only`) and which checks were counted vs. omitted. Checks that require Cloud site facts, external lookups, or a rendered browser are left out of the denominator rather than penalized, and a local score is never presented as comparable with [Cloud leaderboard](https://www.agentrail.co/agent-readiness) scores.

### Why Agentrail

- **End-to-end Agent Experience (AX) platform.** Combine real coding-agent simulations, cross-surface journey analytics, MCP/WebMCP/API tool observability, agent feedback, and CI checks in one open-source stack.
- **Test real AI coding agents on real repos.** Run Claude Code, Codex, Cursor, and other harnesses in isolated Docker sandboxes to see whether agents choose your product and finish the task — not just whether your docs parse.
- **Follow agents across every surface.** Link visits across your website, docs, MCP server, CLI, and API into one journey with verified agent identities.
- **Catch regressions before they ship.** Run `agentrail check` against `localhost` or PR preview builds with `--fail-below`, `--baseline`, and `--fix-prompt` to generate deterministic fix steps for your coding agent.
- **100% self-hostable Core under Apache-2.0.** The API, web dashboard, journey linker, simulation runner, and readiness engine run on your own Docker host with no Agentrail Cloud account.

---

## Check your site in detail

Real output of `agentrail check` 0.3.0 against the synthetic demo site in [`examples/demo-site`](./examples/demo-site/server.mjs) (`node examples/demo-site/server.mjs` to try it yourself). "35 of 93 counted" is expected: a local HTTP scan leaves out site facts Agentrail Cloud decides with a model, external registry lookups, and rendered-page checks, and never penalizes you for them.

```text
$ agentrail check http://127.0.0.1:4321

  Agentrail Readiness 0.3.0   http://127.0.0.1:4321/
  Profile   local · HTTP only · User-Agent Agentrail-Readiness/0.3.0 (+https://www.agentrail.co/docs/guides/agent-readiness)
  Catalog   139 checks: 93 scored · 46 emerging (run and shown, never scored)
  Counted   35 of 93 scored checks; the rest are listed below and left out of the score

  Score 69/100 (C)   local profile; not comparable with Cloud leaderboard scores

  Layer      Weight  Score  Passed  Not counted
  discovery     20     67     2/3  2 not applicable · 2 need Cloud site facts · 3 Cloud-only lookups
  access        30     79   11/18  2 need Cloud site facts · 2 need --emulate-agents
  usability     40     63    8/14  22 not applicable · 6 need Cloud site facts · 1 Cloud-only lookup · 11 need a rendered page (Cloud; --browser planned) · 1 not observed · 1 not judged
  payments      10      —     0/0  5 not applicable

  Falling short (14; top 5 by score gain)
  ✗ ard-catalog             +8  No /.well-known/ard.json, no same-site rel="ard" link, and no legacy /.well-known/ai-catalog.json.
  ✗ oauth-support           +5  No OAuth or OpenID Connect server metadata found.
  ! content-no-js           +4  1 of 3 other pages read have almost no text without JavaScript, such as http://127.0.0.1:4321/pricing.
  ✗ api-error-model         +3  No error schema and no typed error responses in the API description.
  ✗ api-versioning-policy   +3  No versioning in the URL or headers and no deprecation markers.

  Not counted   29 not applicable · 10 need site facts Agentrail Cloud decides with a model · 4 Cloud-only lookups · 11 need a rendered page (Cloud; --browser planned) · 2 need --emulate-agents · 1 not observed by this run · 1 not judged by the scoring method
  Emerging      7 of 46 passed (not scored)
  More          --format markdown for the full list · --format json for CI · --fix-prompt for a coding agent
```

- **Contacts only the site you scan.** `agentrail check` makes no request to Agentrail, needs no account, runs no update check, and loads none of the CLI's telemetry. Its traffic goes to the URLs you give it (and hosts that site publishes for agents, such as its API or MCP server) and to your own DNS resolver for those names. CI runs the packed CLI with every DNS lookup and connection recorded to prove it.
- **Honest by default.** Requests identify as `Agentrail-Readiness/<version>`, which tests the standards and agent surfaces your site publishes. To test how your `robots.txt` rules or WAF treat specific agents, opt in with `--emulate-agents`.
- **Explicit profile and coverage.** Every output — table, JSON, and Markdown — says what ran, what was counted, and why the rest was not: site facts Agentrail Cloud decides with a model, registry and search lookups that run only in Cloud, rendered-page checks, and checks that judge named agents. A local score is never presented as comparable with Cloud leaderboard scores.
- **A prompt your coding agent can act on.** `--fix-prompt` adds fix steps for every check that fell short, rendered from the engine's maintained templates (no model involved), with the captured evidence quoted as data.

<details>
<summary>JSON output and exit codes</summary>

An abridged excerpt of the full `--format json` report from the same run: some top-level fields (`tool`, `targets`, `unscored`, `collection`, `failBelow`) and some per-check fields are left out, and `layers` and `checks` are cut to one entry each.

```json
{
  "url": "http://127.0.0.1:4321/",
  "score": 69,
  "grade": "C",
  "comparable": false,
  "profile": {
    "kind": "local",
    "browser": false,
    "userAgent": "Agentrail-Readiness/0.3.0 (+https://www.agentrail.co/docs/guides/agent-readiness)",
    "emulateAgents": false,
    "siteFacts": "decided by code; model facts undecided",
    "lookups": "not asked (Agentrail Cloud only)",
    "method": 3
  },
  "coverage": {
    "catalog": 139,
    "scored": 93,
    "emerging": 46,
    "counted": 35,
    "notCounted": {
      "notApplicable": 29,
      "needsSiteFacts": 10,
      "cloudOnlyLookup": 4,
      "needsBrowser": 11,
      "needsEmulateAgents": 2,
      "notObserved": 1,
      "notJudged": 1
    },
    "emergingPassed": 7
  },
  "layers": [
    {
      "id": "discovery",
      "weight": 20,
      "score": 67,
      "passed": 2,
      "counted": 3,
      "notCounted": {
        "notApplicable": 2,
        "needsSiteFacts": 2,
        "cloudOnlyLookup": 3
      }
    }
  ],
  "checks": [
    {
      "id": "ard-catalog",
      "layer": "discovery",
      "status": "failed",
      "counted": true,
      "fixGain": 8,
      "detail": "No /.well-known/ard.json, no same-site rel=\"ard\" link, and no legacy /.well-known/ai-catalog.json."
    }
  ],
  "exitCode": 0
}
```

| Exit code | Meaning                                                                                         |
| :-------: | :---------------------------------------------------------------------------------------------- |
|    `0`    | Scan finished at or above `--fail-below` (default `0`), with no regression against `--baseline` |
|    `1`    | Scan finished below `--fail-below`, or regressed against `--baseline`                           |
|    `2`    | Usage error: bad flag, a URL the local URL policy refuses, or an unreadable `--baseline` file   |
|    `4`    | The target could not be reached (DNS, connection, or timeout)                                   |
|    `5`    | Unexpected error: a bug to report (`DEBUG=1` prints the stack)                                  |

`check` never signs in, so it never returns `3` (the CLI's "not signed in" code).

</details>

<details>
<summary>All <code>check</code> options</summary>

```text
--docs <url>          Also read your docs site (a second surface).
--api <url>           Also read your app or API origin (the "app" surface).
--emulate-agents      Ask as named AI agents (ChatGPT-User and others) too.
--format <format>     table (default), json, or markdown.
--fail-below <n>      Exit 1 when the score is below n (0-100). Default 0.
--baseline <path>     Compare with an earlier --format json report and exit 1
                      on any regression (lower score or newly failing check).
--fix-prompt          Add a template-rendered fix-steps prompt for a coding agent.
--fix-prompt-only     Print only that prompt (ideal for piping to pbcopy or an agent).
--json-file <path>    Also write the JSON report to this file (for CI
                      artifacts), whatever --format prints.
--timeout <seconds>   Stop reading after this long. Default 120.
--no-color            No ANSI colors (also NO_COLOR=1, or when not a terminal).
--browser             Not available yet: rendering pages in a local Chrome waits
                      until Chrome's connections pass the same address check as
                      every HTTP read (the probe refuses an unguarded browser).
```

**Ports.** A local or private target (`http://localhost:3000`, `http://127.0.0.1:4321`, a private address) may be read on any explicit port. A public target is read only on the standard ports, `80` for HTTP and `443` for HTTPS; a public URL that names any other port (`https://example.com:8443`) is refused with exit code `2`. For a public target, every URL the scan discovers — links, redirects, OpenAPI `servers`, MCP endpoints — is also held to public addresses only, so a site can never steer the scan into your network. Cloud metadata and link-local addresses are always refused.

</details>

## Add it to every pull request

Runs against a preview server in the same job, so it tests the PR's changes. Safe on fork PRs: with the default read-only token the result is the exit code, the Job Summary (site text is escaped before it is written there), and a JSON artifact.

```yaml
name: Agent readiness
on: pull_request
permissions:
  contents: read
jobs:
  readiness:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - run: npm ci && npm run build
      - run: npm run preview -- --port 4321 &
      - run: curl --retry 30 --retry-connrefused --retry-delay 1 -sf http://127.0.0.1:4321 > /dev/null
      - uses: agentrail-co/agentrail/action@v1
        # Supply-chain strict? Pin the commit instead:
        # uses: agentrail-co/agentrail/action@<40-character-commit-sha> # cli-v0.3.0
        with:
          url: http://127.0.0.1:4321
          fail-below: 70
```

Want a PR comment too? Grant `pull-requests: write` and set `comment: true`: the Action keeps one comment per pull request and edits it in place on every push. Without that permission (as on fork PRs) it skips the comment and still reports through the Job Summary. Running it more than once in a workflow (a matrix, several sites)? Give each run its own `artifact-name` (default `agentrail-readiness-report`) so the uploaded reports and comments do not collide.

## What it checks

<!-- prettier-ignore-start -->
<!-- readiness-counts:start -->

**139 checks · 4 layers · 93 scored, 46 emerging** (emerging checks run and are shown, never scored).

| Layer (scored + emerging) | Weight | Examples | Code |
| :-- | --: | :-- | :-- |
| **Discovery (10 + 5)** | 20 | ARD discovery (`ard-catalog`), robots.txt AI crawler policy (`robots-ai-policy-quality`), Homepage not hidden from search (`noindex-directives`), Listed in MCP registries (`mcp-registry-listed`), Wikipedia / Wikidata entity presence (`wikipedia-presence`) | [`agent-interfaces/`](./packages/agent-readiness/src/checks/agent-interfaces/), [`foundations/`](./packages/agent-readiness/src/checks/foundations/), [`lookups/`](./packages/agent-readiness/src/checks/lookups/) |
| **Access (22 + 18)** | 30 | Sitemap exists (`sitemap`), llms.txt exists (`llms-txt-exists`), Content without JavaScript (`content-no-js`), Not blocked by bot detection (`bot-detection`), JSON-LD structured data (`json-ld`), OpenAPI spec published (`openapi-spec`), Markdown agent docs (`markdown-negotiation`) | [`foundations/`](./packages/agent-readiness/src/checks/foundations/), [`pages/`](./packages/agent-readiness/src/checks/pages/), [`api-auth/`](./packages/agent-readiness/src/checks/api-auth/) |
| **Usability (56 + 23)** | 40 | MCP server / manifest (`mcp-server`), MCP tool descriptions (`mcp-tool-descriptions`), MCP OAuth metadata (`mcp-oauth-metadata`), OAuth 2.0 support (`oauth-support`), JSON error responses (`json-error-responses`), REST pagination pattern (`pagination-shape`), WebMCP support (`webmcp`) | [`agent-interfaces/`](./packages/agent-readiness/src/checks/agent-interfaces/), [`api-auth/`](./packages/agent-readiness/src/checks/api-auth/), [`pages/`](./packages/agent-readiness/src/checks/pages/) |
| **Payments (5 + 0)** | 10 | x402 payment protocol (`x402-support`), UCP - Universal Commerce Protocol (`ucp-support`), ACP - Agentic Commerce Protocol (`acp-support`) | [`discovery-commerce/`](./packages/agent-readiness/src/checks/discovery-commerce/) |

<!-- readiness-counts:end -->
<!-- prettier-ignore-end -->

Every check is a pure TypeScript function over recorded observations, with synthetic fixtures. Scoring weights, layers, and the score cap are documented in [`packages/agent-readiness/src/domain/score.ts`](./packages/agent-readiness/src/domain/score.ts); changes to them go through a public [RFC](./rfcs/).

## Self-host Agentrail Core

Start the full self-hosted Core stack from the repository root:

```sh
cp .env.example .env
docker compose up -d --wait
```

The default stack runs the Core API (`APP_ENV=self-hosted`), web app (`http://localhost:3000`), PostgreSQL, Redis, self-hosted Inngest, and Mailpit (`http://127.0.0.1:8025`) with automatically generated secrets stored in a named volume. No Cloud account or external credentials are required; model provider keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) and the local simulation runner (`--profile simulations`) are optional.

See the [self-hosting guide](./docs/self-hosting.md) for requirements, first sign-in, TLS reverse-proxy setup, SMTP, simulations, backup/restore, and upgrades.

### Connecting the CLI to self-hosted Core vs. Agentrail Cloud

- **Self-hosted Core:** `agentrail login --server http://localhost:3000` (or export `AGENTRAIL_SERVER=<origin>`). Automatic npm update checks are skipped when an explicit server is selected.
- **Agentrail Cloud (optional):** `agentrail login` without `--server` signs in to Agentrail Cloud (`app.agentrail.co` / `mcp.agentrail.co`), then unlocks Cloud commands (`agentrail tools`). Signed-in Cloud commands send an `x-agentrail-cli` header naming the command and run (`DO_NOT_TRACK=1` removes it), and check npm for a newer version once a day (`AGENTRAIL_NO_UPDATE_CHECK=1` or `--no-update-check` turns that off). `agentrail check` never signs in or contacts Agentrail.

See [`cli/README.md`](./cli/README.md) for all CLI commands, coding-agent setup (`agentrail agent setup`), and credential storage details.

## Research

- [**Following the Agent: Journey Linkage and Behavioral Identification of AI Harnesses and Models**](https://www.agentrail.co/research/following-the-agent) — How a product can rebuild an AI agent's visit across docs, MCP, API, and sign-in as one journey, and identify its harness and model from how its calls were made.

## Contribute

Think a check misread your OpenAPI, MCP server, or docs? Every check is a pure function with synthetic fixtures — no Docker, database, or API keys, and a fast local loop. You need Node 24 (`.node-version`) and pnpm 11 (`corepack enable` sets up the pinned pnpm).

```bash
git clone https://github.com/agentrail-co/agentrail.git && cd agentrail
corepack enable && pnpm install && pnpm test
node examples/demo-site/server.mjs &                   # a synthetic site to scan
node cli/dist/cli.js check http://127.0.0.1:4321       # your local build
pnpm scaffold:check <family> <check-id>                # stub a check and its 5 synthetic cases
```

Core, engine, CLI, Action, and documentation changes are reviewed and merged here. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the DCO sign-off and local checks, or join the [Agentrail Discord community](https://discord.gg/662VDDmDc) to ask questions and discuss checks or RFCs.

### First issues to pick up

- [`--format junit`](https://github.com/agentrail-co/agentrail/issues/8) for GitLab, Jenkins, and Buildkite
- [GitLab CI and CircleCI recipes](https://github.com/agentrail-co/agentrail/issues/9)
- [Docusaurus, Mintlify, Nextra, and Starlight recipes](https://github.com/agentrail-co/agentrail/issues/11)
- [`agentrail explain <check-id>`](https://github.com/agentrail-co/agentrail/issues/12)
- [`NO_COLOR` in every command, and `--quiet`](https://github.com/agentrail-co/agentrail/issues/13)
- [Windows CI for the packed CLI end-to-end test](https://github.com/agentrail-co/agentrail/issues/14)
- [A spec-version page generated from `specifications/lock.json`](https://github.com/agentrail-co/agentrail/issues/15)

Browse them under [`good first issue`](https://github.com/agentrail-co/agentrail/issues?q=is%3Aopen+label%3A%22good+first+issue%22).

## FAQ

**What is Agent Experience (AX)?**
Agent Experience (AX) is how reliably AI agents — coding agents like Claude Code, Codex, and Cursor, as well as web and MCP agents — discover your product, choose it over alternatives, navigate your docs/API/MCP server, and complete real tasks without getting stuck.

**What is included in open-source Agentrail Core?**
Everything in this repository is licensed under Apache-2.0 with no seat or monthly caps: the full self-hosted web dashboard and API, local coding-agent simulation runner (`--profile simulations`), deterministic journey linker and agent identity verification, agent feedback collection, Brand Vault, and the CLI and GitHub Action. [Agentrail Cloud](https://www.agentrail.co) is optional and adds managed hosting, probabilistic cross-surface journey linking, cloud simulation sandboxes, Actor Trust, and enterprise controls.

**Does `agentrail check` send data to Agentrail?**
No. `agentrail check` runs entirely on your machine or CI runner, requires no signup, loads no telemetry or update checks, and contacts only the target URLs you scan (plus hosts those sites publish for agents, such as their API or MCP server).

**Can I run coding-agent simulations locally?**
Yes. Enable `--profile simulations` in Docker Compose with your own model provider keys (BYOK — Anthropic, OpenAI, Gemini, xAI, DeepSeek, Cursor, Meta) to run agents in isolated containers on your own host. See the [self-hosting guide](./docs/self-hosting.md#simulations-optional---profile-simulations).

## Repository layout

```text
apps/                         Core API, web app, simulation runner, credential gateway
docker/                       self-hosted bootstrap and migration scripts
docs/                         self-hosting guide and third-party distribution notes
cli/                          agentrail-cli (npm): local check plus signed-in commands
action/                       GitHub Action (agentrail-co/agentrail/action@v1)
packages/agent-readiness/     check engine, catalog, scoring, fix-step templates
packages/readiness-probe/     HTTP and MCP collection, local URL policy, honest User-Agent
packages/readiness-contracts/ shared readiness schemas
packages/journey-linker/      deterministic proof-based journey linker
packages/agent-identity/      agent identification and crawler classification
packages/                     shared Core packages (db, contracts, ui, web-auth, blob-storage, ...)
examples/demo-site/           synthetic site to try the CLI on
scripts/                      verify:notice, check:catalog-docs, scaffold:check, packed-CLI E2E
rfcs/                         check and scoring method proposals
LICENSES/                     license texts of third-party and vendored specifications
```

## Security and license

Report vulnerabilities privately via [SECURITY.md](./SECURITY.md). Agentrail Core is licensed under [Apache-2.0](./LICENSE). Third-party software, fonts, and artwork retain their own terms — see the [distribution notes](./docs/third-party-notices.md), [LICENSE](./LICENSE), and [NOTICE](./NOTICE) with [LICENSES/](./LICENSES/) for vendored specifications and attributions. "Agentrail" and the Agentrail logo are trademarks of AETERNUS INC; see [TRADEMARKS.md](./TRADEMARKS.md).
