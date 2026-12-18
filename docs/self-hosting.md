# Self-Hosting Agentrail Core (Docker Compose)

Self-host **Agentrail Core** — the open-source (Apache-2.0) **Agent Experience (AX)** platform for coding-agent simulations, cross-surface agent journey analytics, MCP/API observability, and agent feedback — on a single Linux host with Docker Compose. No Agentrail Cloud account and no third-party credentials are required: sign-in is local email and password, PostgreSQL, Redis, and self-hosted Inngest run inside the stack, and model provider keys (BYOK) for AI-assisted features and local simulations are optional.

## Requirements

- Docker Engine 28 or later (Docker Desktop 4.39 or later, which ships it) with Docker
  Compose 2.26 or later for named-volume subpath mounts. Docker Desktop works
  for evaluation. Engine 28 is required because earlier releases let other hosts
  on the same local network segment reach a port published on `127.0.0.1`,
  which would expose Mailpit and the simulations profile's credential gateway.
- About 4 GB of free memory and 10 GB of disk for the images and data.
- A checkout of this repository: the stack builds its images from source.

## Quickstart

From the root of the standalone Agentrail checkout:

```sh
cp .env.example .env
docker compose up -d --wait
```

The first start builds the images, which takes several minutes. When the
command returns, open <http://localhost:3000>, choose **Sign up**, and create
the first account. The verification email lands in the bundled Mailpit inbox
at <http://127.0.0.1:8025>; open the link there to verify the address.

`docker compose ps --all` shows every service and its health. `init-secrets` and
`migrate` show `Exited (0)`: they are one-shot jobs that ran successfully.

After verifying your email, run `agentrail login --server http://localhost:3000`
and open the device sign-in link the CLI prints. Sign in with the account you
created and approve the CLI. If you changed `AGENTRAIL_PUBLIC_URL`, use that
origin as the value of `--server`.

For an MCP client, use `<origin>/mcp` for full access or
`<origin>/mcp/readonly` for read-only access. With the default settings these
are `http://localhost:3000/mcp` and `http://localhost:3000/mcp/readonly`.

## What runs

| Service        | Image                     | Role                                                                              |
| :------------- | :------------------------ | :-------------------------------------------------------------------------------- |
| `init-secrets` | `alpine:3.22`             | Generates every secret once, into the `secrets_data` volume, then exits.          |
| `postgres`     | `postgres:18-alpine`      | The `agentrail` database, and the `inngest` database for the job server.          |
| `redis`        | `redis:7-alpine`          | The job server's queue, persisted to disk.                                        |
| `migrate`      | built from `apps/api`     | Applies pending database migrations, then exits. Runs on every start.             |
| `inngest`      | `inngest/inngest:v1.22.0` | The self-hosted Inngest server that runs background jobs.                         |
| `mailpit`      | `axllent/mailpit:v1.29`   | Catches outbound email until you configure a mail relay.                          |
| `api`          | `apps/api/Dockerfile`     | The Agentrail API, with `APP_ENV=self-hosted`. Reachable only inside the stack.   |
| `web`          | `apps/web/Dockerfile`     | The web app on port 3000. It forwards browser API calls and MCP/OAuth to the API. |

Each service starts only once the services it needs are healthy or have
finished: secrets, then the database and cache, then migrations and the job
server, then the API, then the web app. The API and web containers run as an
unprivileged user (uid 1001); PostgreSQL and Redis drop to their own users
after start-up.

The API image is built from Core packages only. It contains no AWS, Vercel,
Sentry, ClickHouse or WorkOS SDK, and its build fails if one appears.

## Configuration

Every setting lives in `.env`, and `.env.example` documents each one. Change a
setting, then apply it with `docker compose up -d`.

- `AGENTRAIL_PUBLIC_URL`: the origin people open, for example
  `https://agentrail.example.com`. Plain `http` is accepted only on
  `localhost`. To serve a real hostname, put a TLS-terminating reverse proxy
  in front of port 3000 and set this to its `https` origin.
- `AGENTRAIL_ALLOW_SIGNUPS` defaults to `true`. After creating the first
  account, set it to `false` to close public signup. Existing accounts can
  still sign in. A teammate with a pending, unexpired invitation can create
  an account with the invited address, verify it and accept the invitation.
  Other signup attempts receive HTTP 403.
- `AGENTRAIL_WEB_BIND` and `AGENTRAIL_WEB_PORT`: the host address and port for
  the web app (`127.0.0.1:3000` by default). Keep it bound to `127.0.0.1` behind
  a TLS-terminating reverse proxy and set `TRUST_PROXY_HEADERS=true` so the
  proxy's `X-Forwarded-For` header is honored for IP rate limits. Without
  `TRUST_PROXY_HEADERS=true`, incoming `X-Forwarded-For` headers are stripped.
- `INNGEST_REALTIME_BASE_URL` (optional): browser-reachable origin for your
  self-hosted Inngest Realtime endpoint if you want live token streaming in Ask
  Agentrail (defaults to `http://localhost:${AGENTRAIL_INNGEST_PORT:-8288}` in
  Compose). If unset outside Compose, self-hosted deployments refuse to mint
  realtime tokens rather than falling back to Inngest Cloud.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `SMTP_SECURE`, `SMTP_USER`,
  `SMTP_PASS`: your mail relay. Until these are set, verification, password
  reset and invitation emails, journey alerts and daily summaries go only
  to Mailpit. It never delivers them to external addresses.
  `SMTP_USER` and `SMTP_PASS` are set together or not at all.

> **Open sign-up warning.** With the default settings, anyone who can
> reach the web origin and verify an email address through your relay can
> create an account and organization and consume any configured `OPENAI_API_KEY`
> or `ANTHROPIC_API_KEY`. Close public signup or restrict network access
> before exposing the stack.

Mailpit is for local evaluation only: anyone who can open its inbox can read
every sign-in link and take over any account. For a deployment reachable from
the internet, set `SMTP_*` to a real relay and stop Mailpit: remove the
`mailpit` service and the `api` service's `depends_on` entry for it in your
copy of `docker-compose.yml`.

Leave an unused setting commented out rather than empty: the API refuses an
empty value.

### HTTPS with Caddy

Point `agentrail.example.com` at the host and allow inbound TCP ports 80 and 443.
With Caddy running on that host, put this in its Caddyfile and reload Caddy.
Replace the example hostname in both files.

```caddyfile
agentrail.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Keep the web port on loopback so only the proxy can supply a client IP.
Caddy sets `X-Forwarded-For` for each request. Set these values in `.env`
and run `docker compose up -d --wait` after creating your first account.

```sh
AGENTRAIL_PUBLIC_URL=https://agentrail.example.com
AGENTRAIL_WEB_BIND=127.0.0.1
TRUST_PROXY_HEADERS=true
AGENTRAIL_ALLOW_SIGNUPS=false
```

Open `https://agentrail.example.com` and sign in. The same proxy serves
`https://agentrail.example.com/mcp` and `https://agentrail.example.com/mcp/readonly`.
**Never expose port 8288 publicly.** It serves the Inngest control plane.
Keep it on loopback even if you configure a separate realtime endpoint.

### Secrets

The default configuration contains no secrets. On its first start,
`init-secrets` writes cryptographically random values for the database and
Redis passwords, the session and integration encryption keys, the Inngest
event and signing keys and the internal service secrets into the
`secrets_data` volume. On every later start it keeps each value that exists
and adds only a key a newer release introduces, so restarts and upgrades never
change a secret. It keeps each value in a root-only `master` directory and
writes, on every start, one env file per service holding only the secrets
that service uses. Each service mounts only its own directory: PostgreSQL
sees only the database password, Redis only its own password, and the web
app only its own session secret.

Losing `secrets_data` makes stored integration tokens unreadable and signs
everyone out, and the database password no longer matches. Back it up with
the database.

### Model provider keys (optional)

Without a provider key, the AI-assisted features say they are unavailable and
everything else works. To enable them, add your own keys to `.env` and run
`docker compose up -d`:

```sh
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
```

Brand Vault research needs `ANTHROPIC_API_KEY`. Without it, including with
only an OpenAI key, setup finishes without drafting a vault or workflows.
After adding the key and recreating the API, start research from Brand Vault.

The API uses these keys for its AI-assisted features. When the simulations
profile is enabled, Compose also passes both keys to the credential gateway,
which sends run requests to the configured providers. Providers bill your
account. The gateway also accepts `GEMINI_API_KEY`, `XAI_API_KEY`,
`DEEPSEEK_API_KEY`, `CURSOR_API_KEY` and `META_API_KEY` for their respective
providers.

## Simulations (optional, `--profile simulations`)

> **Security warning.** The simulation runner mounts the host's Docker socket
> (`/var/run/docker.sock`). Access to that socket is root access to the host:
> anything that controls the runner can start a privileged container and take
> over the machine. Enable this profile only on a host dedicated to Agentrail,
> and never on a shared or multi-tenant machine.

Before the first start:

1. Push the images for the agents you want to run. Save the registry
   digests printed by the build in the repository root. For example, with
   both provider keys configured, replace the registry below with yours.

   ```sh
   apps/simulation-runner/images/build.sh --push --only claude-code,codex registry.example.com/agentrail current > .env.simulation-images
   ```

   Choose agents whose providers you can access. Use `--only codex` for
   OpenAI alone, or `--only claude-code` for Anthropic alone. Include
   `browser` in the list for browser runs. Selecting any agent also builds
   `do-nothing`, the image the runner uses to install a CLI and read its help.
   Keep its line in `.env.simulation-images`. Research skips these probes
   when the image is missing or the runner service is absent.
   Repeat the command after rebuilding
   images and before starting the profile again. Each agent line must contain
   its name, repository and registry digest, separated by spaces.

2. Set these in `.env`. The runner refuses to start without the first two;
   neither has a default:
   - `AGENTRAIL_RUN_BASE_IMAGE`: the run base image, for example
     `registry.example.com/agentrail/run-base:current`.
   - `AGENTRAIL_PREPARED_IMAGE_REPOSITORY`: the repository, without a tag,
     the runner pushes each prepared repository image to, using the registry
     credentials mounted from `AGENTRAIL_DOCKER_CONFIG`
     (`/var/lib/agentrail/docker-config` by default).
   - `AGENTRAIL_BROWSER_IMAGE` (optional): the browser image, for runs that
     use a browser.
   - `AGENTRAIL_DOCKER_SOCKET_GID`: the group that owns the Docker socket,
     from `stat -c %g /var/run/docker.sock`. Unset, it is `0`, which is right
     for Docker Desktop.
   - A key for the model provider you plan to run, such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`.
3. Create the run directory and dedicated least-privileged Docker config directory, owned by the runner's user (uid 1001):

   ```sh
   sudo install -d -o 1001 -g 1001 -m 0700 /var/lib/agentrail/runs /var/lib/agentrail/docker-config
   # Log in with a least-privileged registry token into that dedicated config dir:
   sudo -u '#1001' docker --config /var/lib/agentrail/docker-config login registry.example.com
   ```

   To use other directories, set `AGENTRAIL_SIMULATION_RUN_ROOT` and `AGENTRAIL_DOCKER_CONFIG`.

Then start the profile:

```sh
docker compose --profile simulations up -d --wait
```

Check `docker compose --profile simulations logs simulation-catalogue` for
each registered agent, image digest and model. The profile adds three services:

- `simulation-catalogue` runs after migrations and must finish before the
  runner starts. It registers each agent with the full list in
  `apps/simulation-runner/images/<agent>/models`. Removing a model from that
  list retires it on registration. Each new agent image digest queues one
  baseline run on the first listed model, which may incur provider charges.
  Registering the same digest again queues no additional baseline.

- `credential-gateway`: holds the model provider keys. A run's agent reaches
  a provider only through it, with a token the API minted for that run. It
  listens on `127.0.0.1:3002` on the host.
- `simulation-runner`: claims runs from the API and starts each one in its
  own container on the host's Docker daemon. It runs as uid 1001, the API's
  user, because it writes each run's record into the shared `blobs_data`
  volume, and reaches the socket through the socket's group. The run
  directory is mounted at the same path inside the runner, because the host
  daemon resolves the folders the runner hands to a run's containers.

Run containers reach the gateway at `host.docker.internal:3002`. Docker
Desktop resolves that name to the host, and the gateway's default bind,
`127.0.0.1`, is reachable from them. Docker Engine on Linux does neither: it
does not resolve the name, and a run container cannot reach the host's
`127.0.0.1`. On Linux, set both of these in `.env`, using the Docker bridge
gateway address (usually `172.17.0.1`):

```sh
docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}'
```

- `AGENTRAIL_CREDENTIAL_GATEWAY_BIND=172.17.0.1`: publishes the gateway on
  that address instead of `127.0.0.1`.
- `AGENTRAIL_RUN_EXTRA_HOSTS=host.docker.internal=172.17.0.1`: the runner adds
  this to each run's hosts file, the same as `--add-host
host.docker.internal:host-gateway`. It takes the literal address, not
  `host-gateway`.

The gateway then accepts connections from any container on the host's
bridge, which is one more reason to keep this profile on a dedicated host.

## Backup and restore

Back up the database and the secrets together into a protected directory
outside your git checkout (never inside the repository root); one without the
other cannot be restored.

```sh
# Back up, while the stack runs, into a mode-0700 directory outside the checkout.
BACKUP_DIR="${BACKUP_DIR:-/var/backups/agentrail}"
install -d -m 0700 "$BACKUP_DIR"
(umask 077 && docker compose exec -T postgres pg_dump -U agentrail -Fc agentrail > "$BACKUP_DIR/agentrail.dump")
docker run --rm -v agentrail_secrets_data:/secrets:ro -v "$BACKUP_DIR":/backup alpine:3.22 \
  sh -c 'umask 077 && tar -C /secrets -czf /backup/agentrail-secrets.tar.gz .'
docker run --rm -v agentrail_blobs_data:/blobs:ro -v "$BACKUP_DIR":/backup alpine:3.22 \
  sh -c 'umask 077 && tar -C /blobs -czf /backup/agentrail-blobs.tar.gz .'
```

The volume names carry the Compose project name, `agentrail` by default
(`docker volume ls` lists them).

To restore onto a new host, restore the secrets before the first start, so
`init-secrets` keeps them instead of generating new ones:

```sh
BACKUP_DIR="${BACKUP_DIR:-/var/backups/agentrail}"
docker compose create
docker run --rm -v agentrail_secrets_data:/secrets -v "$BACKUP_DIR":/backup:ro alpine:3.22 \
  tar -C /secrets -xzf /backup/agentrail-secrets.tar.gz
docker run --rm -v agentrail_blobs_data:/blobs -v "$BACKUP_DIR":/backup:ro alpine:3.22 \
  tar -C /blobs -xzf /backup/agentrail-blobs.tar.gz
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U agentrail -d agentrail --clean --if-exists < "$BACKUP_DIR/agentrail.dump"
docker compose up -d --wait
```

## Upgrading

```sh
git pull
docker compose up -d --build --wait
```

`migrate` applies the new release's migrations before the new API starts, and
`init-secrets` adds any secret the release introduces. Back up first: a
migration cannot be undone by starting the older release.

## Stopping and removing

- `docker compose stop` stops the stack and keeps all data.
- `docker compose down` removes the containers and keeps the volumes.
- `docker compose down -v` also deletes the database, the secrets and every
  stored file. It cannot be undone.

## Troubleshooting

- `docker compose ps` names any unhealthy service; `docker compose logs api`
  (or another service) shows why.
- The API names a refused setting on start-up, for example
  `API startup failed: SMTP_HOST is required ...`.
- Signing up returns an error when the mail server cannot be reached: check
  `SMTP_*` and `docker compose logs api`.
