# CLI help fixtures

What ten real CLIs print for `<cli> --help`, read by `argus-probe`'s
subcommand reader (`images/do-nothing/probe/subcommands.ts`) in
`test/probe-subcommands.test.ts`. This is M2 in the runtime LLD (section 18).
Normal CI installs no CLI.

|           |                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Provider  | none: each CLI's own help, no account, no network call beyond its install                                                    |
| Operation | `<cli> --help </dev/null 2>&1` with `NO_COLOR=1`, as uid 10001 in the do-nothing image (`run-do-nothing`), after its install |
| Captured  | 2026-11-05                                                                                                                   |
| Sanitized | No: nothing secret was printed. `neonctl.txt` names the container's own home, `/home/agent`                                  |

| File              | CLI and version       | Installed with                                                   | Help shape                                         |
| ----------------- | --------------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| `buildrunner.txt` | Buildrunner CLI 0.5.3 | `curl -fsSL https://get.buildrunner.test \| sh`                  | cobra, "Available Commands:"                       |
| `gh.txt`          | GitHub CLI 2.45.0     | Ubuntu 24.04's `gh` package                                      | cobra, custom: capitals, `name:` entries           |
| `netlify.txt`     | netlify-cli 27.16.2   | `npm i -g netlify-cli`                                           | oclif, `$ name` entries                            |
| `mailer.txt`      | mailer-cli 2.27.1     | `npm i -g mailer-cli`                                            | commander, "Commands:"                             |
| `stripe.txt`      | Stripe CLI 1.55.8     | the GitHub release's Linux tarball                               | cobra, several "… commands:" groups, plugins       |
| `vercel.txt`      | Vercel CLI 65.11.0    | `npm i -g vercel`                                                | its own: groups such as "Deploy and Develop:"      |
| `dbcloud.txt`     | Dbcloud CLI 3.0.0     | the GitHub release's Linux tarball (`npm i -g` is not supported) | "SUBCOMMANDS", a long name running into its column |
| `wrangler.txt`    | Wrangler 4.157.0      | `npm i -g wrangler`                                              | yargs, groups such as "ACCOUNT", `wrangler name`   |
| `flyctl.txt`      | flyctl 0.5.4          | `curl -fsSL https://fly.io/install.sh \| sh`                     | cobra, groups such as "Deploying apps & machines"  |
| `neonctl.txt`     | neonctl 8.23.1        | `npm i -g neonctl`                                               | yargs, entries at the margin, `└──>` descriptions  |
