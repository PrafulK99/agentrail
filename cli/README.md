# agentrail-cli

The Agentrail command line.

- **`agentrail check <url>`** tests whether AI agents can discover, read, and
  use a site, its docs, API and MCP server. It runs on your machine, needs no
  account, and contacts only the site you scan: no request to Agentrail, no
  telemetry, no update check. See the
  [repository README](https://github.com/agentrail-co/agentrail#readme).
- **Signed-in commands.** Sign in once, then use every Agentrail Cloud tool —
  competitors, prompts, evaluations, simulation runs, the brand knowledge
  base — from a terminal or from an AI coding agent.

```sh
npx agentrail-cli check http://localhost:3000
```

Signed-in commands use Agentrail Cloud by default.

For a self-hosted server, pass `--server` on each signed-in command or set
`AGENTRAIL_SERVER` once for the shell. The flag takes precedence, and
`status` is an alias for `whoami`.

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

`agentrail check` uses 0 (at or above `--fail-below`), 1 (below it), 2 (a
bad flag, or a URL the local URL policy refuses), 4 (the target could not
be reached) and 5 (an unexpected error: please report it; `DEBUG=1` prints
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
(`release-please-config.json`, component `cli`): triggering the Release
workflow opens a Release PR that bumps `package.json`,
`.claude-plugin/plugin.json` and the version the GitHub Action pins. Merging
that Release PR (and dispatching the Release workflow while `release.yml` is
in initial manual-dispatch mode) tags `cli-v<version>`, publishes to npm
with provenance once the `npm` environment's reviewer approves, and then
moves the Action's `v1` tag. After the initial `0.3.0` release, remove
`release-as` from `release-please-config.json` and restore `push: main` in
`.github/workflows/release.yml` for automatic releases. A pre-release goes
to `next`, a release to `latest`.

The npm trusted publisher must name GitHub owner `agentrail-co`, repository
`agentrail`, workflow `release.yml`, and environment `npm`; the package's
`repository` (`directory: cli`) must match it for provenance.

## License

Apache-2.0
