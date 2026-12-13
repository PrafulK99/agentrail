# Agentrail simulation runner map

One AWS Batch job owns one slot on a Linux host with Docker. It claims work
until the API answers empty or its soft age stops claims. It
runs each run in a single-use container, captures what the container produced,
and reports once. The same claim also hands it preparations: building a
repository's prepared image -- the repository at one commit in `/workspace`,
its setup command already run as the agent -- and pushing it, so every run of
that repository starts from the same code; install probes; and, on a host
deployed with a browser image, connector inspections: a
plugin's MCP server signed in to with a test account and read, in this process.
Started with `AGENTRAIL_WORK_POOL=sdk_setup`, it claims SDK setup attempts and
nothing else, on its own routes and secret: a customer's repository cloned,
an agent run on it behind the proxy's setup mode, and its commits stored for
the API to publish.
This file is the canonical agent contract for this app.

**The one sentence the whole design rests on:** the runner knows nothing about
any agent. It is handed an image, a model string and a map of environment
variables, and it starts a container. There is no `switch (agent)` here and
there cannot be one, because the runner is never told which agent it is
running. The one exception is `run-once`, which stands in for the control
plane and so holds its own agent table (`src/cli/run-once.ts`).

## Rules no machine can check

- The daemon requires `AGENTRAIL_WORKER_MODE`. A service keeps polling and checks
  in with Sentry. A slot claims one attempt at a time, drains at its soft age
  and keeps renewing attempt leases until the attempt finishes. Every child
  container and network must carry its owner and managed scope. Slot containers
  and repository build steps belong under the slot's systemd slice.
- **The runner never interprets.** No score, no label, no product knowledge,
  and no agent-specific parsing. What the container emitted is what is stored.
- **`executeRun` returns an outcome and never throws.** Every internal
  failure — an image that will not pull, a container that will not start, a
  destination that rejects a write — is caught where it happens and becomes an
  ending, or a recording problem reported beside one. A fault in one run
  cannot reach another. This is the documented exception to the root rule
  "let the rest throw": every failure must become a recorded run ending.
- **Whatever actually ended the run is kept in its own words, and customers
  read a sentence.** An ending of the agent's -- its exit, the budget we
  enforced -- is stored as it is, because it is the run's evidence. An ending
  of ours -- `could_not_start`, `interrupted` -- is stored as one of the fixed
  sentences in `run-outcome.ts`, and what really happened (Docker's stderr,
  git's, the image's `never-started`, a path on this host) is a named error in
  `RunResult.failures`, logged at `error` with the run's ids and reported to
  Sentry (except `SavedSignInStaleError`, which is logged as an event on the
  runner and reported to Sentry by the API only when renewal cannot save the
  run). The evidence note works the same way. Never an invented cause.
  Naming what a tool's own documented exit code means is not inventing;
  guessing at what probably happened is.
- **Preparing the starting code is ours, and its failures are never the
  agent's.** A source host that is down, a repository that does not exist, a
  revision that was deleted, a setup command that fails, a push the registry
  refuses: each ends the preparation `failed`, in the failing tool's own
  words, and no run starts from it. A prepared image that will not pull, or
  whose code will not copy into the run's folders, ends the run
  `could_not_start` before the agent starts; the failure reported beside it
  names the image and the reason.
  A run's code is copied out of its prepared image -- the whole `/workspace`
  and the whole `/home/agent`, as the agent's uid -- rather than cloned on the
  host.
- **A fact the runner holds outranks one it infers.** The runner knows whether
  it sent the stop; an exit code cannot tell it. `run-outcome.ts` is structured
  so that fact cannot be out-ranked.
- **Results are kept whole.** No per-event byte cap, no truncation, no
  sampling, no second derived copy of anything already stored. The one
  exception is the network record off the product's hosts, where no reader
  reads a header or a successful body but a browser upload's event ids: what
  it keeps there is the proxy's rule, by host, status and upload, never a
  size. An agent that
  writes a large tool result to disk and leaves a preview in its stream is the
  reason `/output` is collected at all: the stream alone is a stub.
- **The record is honest about itself.** It is complete, or it is incomplete
  and says what is missing, in sentences for the customer; which file, and
  what refused it, is reported. An agent that wrote nothing about its own session
  produced nothing, which is not incompleteness; a container ended before it
  could copy its session out is.
- **No provider key reaches the record.** What a container holds is a run
  token worth nothing outside its own attempt or after its expiry; the provider
  keys are in the credential gateway, off this host. The token itself can: a
  failed Codex call prints its request URL, token included, into its stream,
  stderr and session file, which are stored with the token marked (below). The token is passed in through
  the environment and never through a file or a log line. An agent that
  persists its own credential under its home directory -- Codex writes one
  during login -- keeps it out of `/output/`, and discards it before exiting,
  except after a hard kill: a container SIGKILLed at the end of its stop grace
  never reaches that step. What the run was given that is secret -- the
  run token, a test key the proxy swaps in, a test login's password -- the
  API lists in the assignment's `secretValues`, and every stored file except
  the video and screenshots passes through `markSecrets`, which replaces each
  value with a marker of the same byte length, so a tar's headers and a
  SQLite file stay valid. What the run picked up is masked the same way: each
  credential the proxy saw it send (its seen-secrets file, mounted in the
  proxy alone) and each value in a known secret's shape (`found-secrets.ts`).
  Never by entropy: a guess that takes a commit SHA for a key breaks the diff.
- **An SDK setup's code is a company's private code.** Its clone token never
  enters the agent's container, its folder is deleted however the attempt
  ended, git never runs in the agent's repository on this host (the clone and
  the collection each have a container of their own), and what its containers
  left is read only as regular files, never through a link. Every stored byte
  is masked; the publish refuses the marker. The agent's container keeps
  `no-new-privileges` unless the setup job turns it off.

## Read before touching…

- [The runner README](README.md) covers the run images, local execution,
  configuration, and adding an agent.
- [`src/config.ts`](src/config.ts) defines runner settings.
- [`src/index.ts`](src/index.ts) owns startup and shutdown.
- Runner tests live in [`test/`](test/).

## Before handing back

Run `typecheck` and `lint` for this package, and the test files you touched. Behaviour that only
a container can show is proven by running a real agent and reporting what
happened, not by a test that restates a type.
