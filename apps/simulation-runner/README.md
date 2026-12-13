# Simulation runner

Runs one coding agent against one prompt in a single-use container and keeps
what it produced. See [AGENTS.md](AGENTS.md) for the runner’s contracts and
[Self-hosting Agentrail](../../docs/self-hosting.md) for running it in Compose.

## What exists today

The long-lived process (`src/index.ts`) asks the API for work, runs each run
in a single-use container, stores its record in blob storage and reports how
it ended; `run-once` runs one by hand, without the API. A record that is short
says so and names what is missing — the distinction that matters is between
partial and falsely complete.

## Running one

Build the run images first: `images/build.sh` builds the shared base
(`images/base/`, Ubuntu 24.04 with an ordinary developer machine's languages
and tools, and passwordless `sudo` for the agent, which is not root) and then
every agent's image on it. They are rebuilt when an agent should be picked up
at a newer version; the agent's version is not pinned. A run launched through
the API records the image digest it started from; `run-once` starts the
`:local` tag and records none.

```sh
pnpm --filter @agentrail/simulation-runner images:build
```

Then start the credential gateway, because the container is handed a run
token instead of a provider key, and the gateway holds the keys. It has no
default for `AGENTRAIL_RUN_TOKEN_SECRET` and will not start without it; the runner
and the API default to the value below. That value is published in this
repository, so the gateway accepts it only when `AGENTRAIL_ENVIRONMENT` is set to
`local` or `test`, and says so on stderr at every start. It also needs
`AGENTRAIL_CONTROL_URL`, the API's address, where it sends what each call spent;
`.env.example` sets the local one. With those set, nothing else needs
configuring beyond the keys themselves. A `run-once` attempt exists nowhere
but on this machine, so the API answers its usage reports that there is no
such attempt, and the gateway logs that; with no API running, the gateway
keeps sending them until it stops.

The keys go in the gateway's own env file, not the API's: copy
`apps/credential-gateway/.env.example` to `apps/credential-gateway/.env` once
and set the keys for the providers you will run: `ANTHROPIC_API_KEY`;
`OPENAI_API_KEY` for OpenAI or `AZURE_OPENAI_BASE_URL` and
`AZURE_OPENAI_API_KEY` for Azure OpenAI; `CURSOR_API_KEY`; `GEMINI_API_KEY`, `XAI_API_KEY`, `META_API_KEY` and
`DEEPSEEK_API_KEY`. Use keys made for
simulations when starting the gateway separately from the API. The gateway
checks each request against the provider and paths allowed for the run. A key exported in
your shell wins over the file.

```sh
cd apps/credential-gateway && \
  AGENTRAIL_ENVIRONMENT=local \
  AGENTRAIL_RUN_TOKEN_SECRET=argus-local-development-run-token-secret \
  node --env-file=.env --import tsx/esm src/index.ts
```

Then run one. `run-once` mints a run token exactly as the control plane does
and points the container at the gateway. Before starting the agent, the image
asks the gateway about this run: a `GET` of the run's own base URL, which the
gateway answers itself without calling a provider. Anything but a 200 means
the agent is never started: the image writes `/output/never-started` and the
run ends `could_not_start`. The stored cause is the fixed sentence a customer
reads; `run-once` prints what actually happened on its `failure` line:
"launching the agent failed: the credential gateway did not answer, so the
agent was never started", or "…the credential gateway answered 401: …" (the
token was refused) or "…answered 502: …" (no endpoint or key for that
provider), followed by the gateway's own words. The daemon logs the same line
at `error` and reports it to Sentry.

```sh
pnpm --filter @agentrail/simulation-runner run-once \
  --agent claude-code --model claude-opus-5-5 \
  --prompt "Write a function that reverses a string, and a test for it."
```

OpenCode, Grok Build, Pi and OpenClaw serve more than one provider, so they
are also told which one:

```sh
pnpm --filter @agentrail/simulation-runner run-once \
  --agent opencode --provider openai --model gpt-6.1-sol \
  --prompt "Write a function that reverses a string, and a test for it."
```

Add `--repository <url>@<branch|tag|commit>` to start from real code (without
`@…`, the default branch), and `--setup <command>` to run a command in it
first, as the agent, the way a repository's setup command runs. The repository
is prepared exactly as a runner prepares one: the ref is resolved to a commit,
cloned in full, and built into a prepared image using the local run base.
The prepared image stays on this machine, and the run starts from a copy of
its code and home directory. That commit
is what the run records: two runs that both said `main` are otherwise not
comparable. The clone is full, because an agent that cannot run `git log` is
working in an environment no customer has. Public repositories only; a setup
command that fails ends `run-once` with its own output, before any run.

```sh
pnpm --filter @agentrail/simulation-runner run-once \
  --agent claude-code --model claude-opus-5-5 \
  --repository https://github.com/expressjs/cors@master --setup "npm install" \
  --prompt "Add a test that proves the default configuration reflects any origin."
```

It leaves the container's working directories under `AGENTRAIL_RUN_ROOT`, and stores the record under `records/<run>/<execution>/` in the
configured blob storage; while the agent works, its log so far is written
under `live/<run>/<execution>/`. `run-once` does not delete the run directory: keeping
it is what makes a run reproducible by hand.

`workspace.tar` excludes `node_modules` and nothing else. On a measured run
that is 8.0 MB of working directory against a 54 KB archive, because what the
agent wrote is the evidence and what a package manager fetched is not.

| Variable                                 | Does                                           |
| ---------------------------------------- | ---------------------------------------------- |
| `AGENTRAIL_RUN_ROOT`                     | Where run directories go                       |
| `AGENTRAIL_RUN_TIME_BUDGET_SECONDS`      | Shorten the budget to exercise the stop path   |
| `AGENTRAIL_CONTAINER_STOP_GRACE_SECONDS` | SIGTERM to SIGKILL                             |
| `AGENTRAIL_DOCKER_BINARY`                | Point at a different `docker`                  |
| `AGENTRAIL_GIT_BINARY`                   | Point at a different `git`                     |
| `AGENTRAIL_RUN_BASE_IMAGE`               | Daemon, required: what builds start `FROM`     |
| `AGENTRAIL_PREPARED_IMAGE_REPOSITORY`    | Daemon, required: where builds are pushed      |
| `AGENTRAIL_RUN_TRACE`                    | Print every Docker command as it is issued     |
| `AGENTRAIL_RECORD_ROOT`                  | Where the record is stored                     |
| `AGENTRAIL_RECORD_STORAGE_PROFILE`       | The storage profile the record is stored under |
| `AGENTRAIL_RECORD_BUCKET`                | Deployed: the S3 bucket the record goes to     |
| `AGENTRAIL_RECORD_REGION`                | That bucket's region, required with it         |
| `AGENTRAIL_CONTROL_URL`                  | Where the control plane is                     |
| `AGENTRAIL_GATEWAY_URL`                  | Where the container reaches the gateway        |
| `AGENTRAIL_RUN_TOKEN_SECRET`             | Shared with the gateway, which verifies it     |
| `AGENTRAIL_RUN_EXTRA_HOSTS`              | `name=address,…` every run resolves, for a lab |
| `AGENTRAIL_RUNNER_SECRET`                | Shared with the control plane, which does      |
| `AGENTRAIL_RUNNER_ID`                    | Which host this is, recorded on every attempt  |
| `AGENTRAIL_RUN_CONCURRENCY`              | How many containers at once                    |
| `AGENTRAIL_HEARTBEAT_SECONDS`            | Time between heartbeats                        |
| `AGENTRAIL_LIVE_LOG_SECONDS`             | Time between writes of a running agent's log   |
| `AGENTRAIL_IDLE_POLL_SECONDS`            | Wait after being told there is nothing to do   |
| `AGENTRAIL_CONTROL_TIMEOUT_MS`           | Bound on every call to the control plane       |
| `AGENTRAIL_REPORT_BACKOFF_MS`            | Wait between tries to report, times the try    |
| `AGENTRAIL_SHUTDOWN_SECONDS`             | The shutdown budget                            |
| `AGENTRAIL_SENTRY_DSN`                   | Deployed, required: where failures are sent    |
| `GIT_COMMIT_SHA`                         | Deployed, required: the release reports name   |
| `AGENTRAIL_ENVIRONMENT`                  | The environment name those reports carry       |
| `AGENTRAIL_LOG_LEVEL`                    | How much the log says                          |

With a bucket, the record goes there instead of under `AGENTRAIL_RECORD_ROOT`,
using the host's own AWS role, and the runner reads the bucket once before it
takes any work. A bucket without its region, or one this host cannot read,
stops startup and names the two settings: a run whose record cannot be stored
is an agent run for nothing.

`AGENTRAIL_SENTRY_DSN` and `GIT_COMMIT_SHA` are required unless
`AGENTRAIL_ENVIRONMENT` is `local` or `test`: a deployed runner refuses to start
without them and names the missing key on stderr, because a host that cannot
report can stop working with nothing saying so. Locally neither is needed and
nothing is reported. The image sets `GIT_COMMIT_SHA` from its build argument;
the machine reads the DSN from the `SENTRY_DSN` key of its own secret.

The daemon requires `AGENTRAIL_WORKER_MODE`, supplied as `service` by `pnpm start`
and the systemd unit. An `exit-when-empty` job takes a host slot, claims one
attempt at a time and drains at `AGENTRAIL_SLOT_MAX_AGE_SECONDS`.

The other tunables have defaults, and a value the runner cannot use falls
back to it rather than stopping startup. The long-lived process names each
setting that did on stderr as it starts — `runner configuration warning:
AGENTRAIL_RUNNER_SECRET fell back to its default` — because a secret one
character short otherwise quietly becomes the published one, and every call
to the control plane is refused with nothing saying why.

An ending is sent until the control plane takes it or refuses it — a 4xx, or
an answer that the run belongs to another attempt. No connection, no answer in
time and a 5xx are all tried again, `AGENTRAIL_REPORT_BACKOFF_MS` times the try
apart and never more than three times that, with the heartbeat still beating.
Only the attempt being abandoned ends that sooner.

At startup the runner removes the run containers and networks a killed
predecessor left using its Docker ownership label. The service uses its
`AGENTRAIL_RUNNER_ID` and `AGENTRAIL_CONTROL_URL`. A Batch job uses
`AWS_BATCH_JOB_ID` and its host slot. The host reaper also removes abandoned
workspaces after taking the lock held by the owning worker.

Stopping the runner — SIGTERM or SIGINT — stops it asking for work and gives
the runs in flight `AGENTRAIL_SHUTDOWN_SECONDS` to finish. A run still going after
that is stopped with `AGENTRAIL_CONTAINER_STOP_GRACE_SECONDS` of grace, so its
entrypoint copies the session out; what it recorded is stored, and the run is
reported `interrupted`, "This attempt was stopped because its runner was
shutting down.", so that it is tried again.
That report is tried once, and the run directory goes only once it is
accepted. A stop can therefore take the budget, plus the grace period, plus
the time it takes to store and report what was recorded.

## Adding an agent

A directory under `images/` with a `Dockerfile` built `FROM ${BASE_IMAGE}`
and an `entrypoint.sh` that satisfies the contract in [AGENTS.md](AGENTS.md).
The launch steps every agent shares -- including writing
`/output/session-collected` once the session is copied out, which is how the
runner tells a complete record from one whose container was ended first --
are the base's `entrypoint-lib.sh`, which the script sources; it adds its
agent's login step, launch command and session paths. `images/build.sh`
builds any directory it finds. No change to this application's source outside
`run-once`, its schema or its contracts: a claimed run never tells the runner
which agent it is. `run-once` holds its own agent table (`AGENTS` in
`src/cli/run-once.ts`), which needs a row for the agent to be run by hand.
