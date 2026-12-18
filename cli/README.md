# agentrail-cli

[![npm version](https://img.shields.io/npm/v/agentrail-cli)](https://www.npmjs.com/package/agentrail-cli)
[![Apache-2.0 License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/agentrail-co/agentrail/blob/main/LICENSE)
[![CI Status](https://github.com/agentrail-co/agentrail/actions/workflows/ci.yml/badge.svg)](https://github.com/agentrail-co/agentrail/actions/workflows/ci.yml)

The command-line interface for **Agentrail**, the open-source (Apache-2.0) **Agent Experience (AX)** platform. Two halves in one package:

- **Signed-in platform commands** — run coding-agent simulations (Claude Code, Codex, Cursor, and more), inspect MCP/WebMCP/API tool analytics, review agent feedback reports, and manage competitors, preference prompts, evaluations, and your Brand Vault from your terminal or coding agent — against your own [self-hosted Agentrail Core](https://github.com/agentrail-co/agentrail/blob/main/docs/self-hosting.md) or [Agentrail Cloud](https://www.agentrail.co).
- **`agentrail check <url>`** — no account, no sign-in, zero telemetry. Runs local agent-readiness checks against your site, docs, API, and MCP server and generates deterministic `--fix-prompt` steps for your coding agent.

## `agentrail check`: no signup

```sh
npx agentrail-cli check http://localhost:3000
```

A run against the repository's synthetic demo site
(`node examples/demo-site/server.mjs`):

```text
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
  Cloud         Full score (rendered pages, registry lookups, site facts): https://www.agentrail.co/agent-readiness
```

The Cloud line is printed text: the run makes no request to that address.

```sh
# Compare with an earlier report: exit 1 on a regression (a lower score,
# or a check that passed now falling short), even without --fail-below.
npx agentrail-cli check https://example.com --format json > baseline.json
npx agentrail-cli check http://localhost:3000 --baseline baseline.json

# Only the fix-steps prompt, for a coding agent or the clipboard.
npx agentrail-cli check http://localhost:3000 --fix-prompt-only | pbcopy
```

`--docs` and `--api` add a site's other surfaces, `--format markdown` writes
a GitHub Job Summary, and `--fail-below <n>` fails CI under a score.
`agentrail check --help` lists every option. In GitHub Actions, use the
[Agentrail Readiness Action](https://github.com/agentrail-co/agentrail/tree/main/action#readme).

## Signed-in commands

### Agentrail Cloud

```sh
agentrail login              # sign in in your browser
```

Signed-in commands use Agentrail Cloud unless you name another server.

### Self-hosted Core

Pass `--server` on each signed-in command, or set `AGENTRAIL_SERVER` once
for the shell. The flag takes precedence, and `status` is an alias for
`whoami`.

```sh
agentrail login --server http://localhost:3000
export AGENTRAIL_SERVER=http://localhost:3000
agentrail tools
agentrail status
agentrail logout
```

Use HTTPS for remote servers. HTTP is supported on `localhost`, `127.0.0.1`,
and `[::1]`. The scheme, hostname and port identify the server. Each server
keeps its own credentials per organization and remembers which one is active.
The [self-hosted Core stack](https://github.com/agentrail-co/agentrail/blob/main/docs/self-hosting.md) serves device sign-in on its web origin.
Automatic npm update checks are skipped when you select an explicit server.

## Use

```sh
npm install -g agentrail-cli@latest
agentrail login              # sign in in your browser
agentrail org use            # act in another of your organizations
agentrail workspace use      # and in one of its workspaces
agentrail tools              # every command your role can use
agentrail competitors list
agentrail agent setup        # Claude Code, Codex and Cursor
agentrail doctor             # what is missing, and how to fix it
```

From a clone of the repository: `pnpm install && pnpm build` at its root,
then `node cli/dist/cli.js check <url>` or `node cli/dist/cli.js login`.

The package installs one command, `agentrail`. Never install a package named
just `agentrail`: it belongs to someone else.

- **Commands come from Agentrail.** `agentrail <area> <action>` runs an
  Agentrail tool, and its inputs are flags (`--limit 5`, `--needs-attention`).
  Lists and objects take JSON (`--tag-ids '["…"]'`), and `--input` or
  `--input-file` passes a whole input. `agentrail tools` lists them all, and a
  tool Agentrail adds works without updating the CLI.
- **Organization.** Commands act in one organization at a time: the one you
  approved at `agentrail login`, until `agentrail org use <id or name>`
  switches to another of yours. Each organization gets a sign-in of its own,
  made from your browser sign-in without a browser; switching back to one
  the CLI keeps asks Agentrail nothing. `agentrail org current` names it, and
  an organization whose Admins turned agent access off cannot be chosen.
- **Workspace.** Commands use `--workspace <id>`, then `AGENTRAIL_WORKSPACE`,
  then the workspace `agentrail link <id>` recorded for the directory, then
  the one `agentrail workspace use` chose for the organization, then your
  default workspace. `agentrail workspace current` shows which, and why.
- **Output.** A table in a terminal; JSON when output is not a terminal, with
  `--json`, or inside a coding agent. Data goes to stdout, messages to stderr.
- **Agents.** Without a terminal, `agentrail login` prints the sign-in URL
  and code as JSON; run it again once the person has confirmed the code.
- **Coding agents.** `agentrail agent setup` installs the Agentrail skill and
  adds the Agentrail MCP server to Claude Code, Codex and Cursor for every
  project of yours (`--project` for this repository only, `--only` to pick
  agents, `--read-only` for the server that only reads). Each agent signs in
  to the server itself. In Claude Code you can also run
  `/plugin marketplace add agentrail-co/agentrail` followed by
  `/plugin install agentrail@agentrail`, and any agent that
  reads Agent Skills can use `npx skills add agentrail-co/agentrail`.
- **Updates.** `agentrail update` shows the newest version and how to install
  it. Commands check npm at most once a day and say so on stderr;
  `--no-update-check` or `AGENTRAIL_NO_UPDATE_CHECK=1` turns that off.
- **Credentials** are kept in the OS keychain. `login --insecure-storage`
  keeps them in a file only you can read instead; where the keychain cannot
  keep a sign-in, the CLI says so and never falls back to a file on its own.
  There is one sign-in for each organization you use. `logout` ends each at
  Agentrail and removes them from both places. A token in
  `AGENTRAIL_TOKEN` is used as given, wins over a stored sign-in, and is
  never stored.
- **What Agentrail is told.** Each request to Agentrail names the command
  that ran (by its words, never its inputs), the run, and the coding agent
  running it, with that agent's session as a one-way hash, so Agentrail can
  join an agent's runs into one journey. It goes only to Agentrail's own
  servers, through [`agentrail-cli-sdk`](https://www.npmjs.com/package/agentrail-cli-sdk).
  `DO_NOT_TRACK=1` turns it off; `AGENTRAIL_CLI_DEBUG=1` prints it to
  stderr.

## Exit codes

`agentrail check` uses 0 (at or above `--fail-below`, with no regression
against `--baseline`), 1 (below it, or regressed against `--baseline`), 2 (a
bad flag, a URL the local URL policy refuses, or a `--baseline` file that is
not a readable JSON report), 4 (the target could not be reached) and 5 (an unexpected error: please report it; `DEBUG=1` prints
the stack); it never signs in, so never 3. The signed-in commands:

| Code | Meaning                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------ |
| 0    | Done                                                                                                         |
| 1    | Agentrail refused: not found, not allowed, or invalid input                                                  |
| 2    | The command line, or a file of yours it reads, is wrong; or this CLI is too old: the message says what to do |
| 3    | Not signed in, or the sign-in expired: run `agentrail login`                                                 |
| 4    | Agentrail, the npm registry or the network could not be reached                                              |
| 5    | The CLI failed in a way it does not know: the message shows the failure in full; please report it            |

## Releasing

Releases are cut by release-please from the repository root
(`release-please-config.json`, component `cli`): running the Release
workflow opens a Release PR that bumps `package.json`,
`.claude-plugin/plugin.json` and the version the GitHub Action pins. Merging
that Release PR tags `cli-v<version>`, publishes to npm with provenance once
the `npm` environment's reviewer approves, and then moves the Action's `v1`
tag. A pre-release goes to `next`, a release to `latest`.

The npm trusted publisher must name GitHub owner `agentrail-co`, repository
`agentrail`, workflow `release.yml`, and environment `npm`; the package's
`repository` (`directory: cli`) must match it for provenance.

## License

Apache-2.0
