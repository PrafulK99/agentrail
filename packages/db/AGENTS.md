# Agentrail database package

PostgreSQL runtime, migrations, and generated Kysely types.

## Migrations

- Migrations are the schema source of truth. Generated types follow the
  migrated schema and are never hand-edited.
- Files live in `packages/db/migrations/`, named
  `YYYYMMDDHHMM_description.ts`, exporting `up()` and `down()`. Kysely runs
  migrations in name order and refuses one that sorts below a migration the
  database has already run, so a new migration must sort after every one on
  `main`. A branch that falls behind gives its migration a later timestamp
  before merging. Verify the migration order against the latest `main`.
- Never edit, reorder, or delete a migration that has been applied anywhere.
  Add a new one. Urgency and target ownership do not override this.
- Migrations never run at API startup.
  `pnpm --filter @agentrail/db migrate:latest` applies migrations explicitly.
- `migratePending` is the only runner: local `migrate:latest`, the deployed
  migration task, and every fixture go through it. It holds one connection and
  Kysely's migration advisory lock for the whole loop and applies one file per
  `migrateUp()` call, so each file gets its own commit boundary and its own
  transaction mode. `migrateToLatest()` wraps the entire pending batch in one
  transaction, so no production path or fixture uses it; a test may still
  drive Kysely's migrator directly to reach a specific migration boundary.
- A file that must run outside a transaction is named
  `YYYYMMDDHHMM_description.nontransactional.ts`. The runner rejects any other
  name shape before executing anything, so a near-miss suffix cannot decide
  transaction mode by accident.
- Regenerate types after a migration with `pnpm --filter @agentrail/db typegen`.
- Closed value sets are PostgreSQL enum types, not `text` with a CHECK. Only a
  real enum makes kysely-codegen generate a union; a CHECK leaves the column
  as `string` and pushes the narrowing into every call site.
- A new enum value is added in one file and first used in a later one. The
  runner's commit boundary is what makes that safe; PostgreSQL refuses a value
  added by a still-open transaction unless that transaction also created the
  type.
- Generated enum unions are re-exported from `src/index.ts`. This package
  cannot import `@agentrail/contracts`, so parity between the two is proven by
  `apps/api/test/contracts-database-enum-parity.test.ts` under `typecheck`.
- An approved schema change proves three paths on a disposable database: a
  fresh database migrates to latest, the predecessor upgrades with
  representative data, and `up -> down -> up` succeeds.

### ClickHouse

- `packages/db/clickhouse/` holds one idempotent statement per named SQL
  migration. Run these through `migrateRawClickHouse` after PostgreSQL
  migrations. The runner checks applied files by SHA-256 before applying
  new ones. Append a file to change an applied schema.
- The operator archive backfill lists manifest keys across workspaces and
  verifies each day in ClickHouse under the organization and workspace from
  its manifest key. Every inserted row must match both IDs and the UTC day.

## Runtime

- One `pg.Pool` and one Kysely instance per process, created only by
  `createDatabase`. Never per request, never per repository.
- Pool acquisition and idle timeouts are finite, and total, idle, and waiting
  counts stay observable: a connect the pool cannot answer throws
  `DatabaseUnavailableError` carrying them as `pool`, which reaches the log
  as a field of `err` and Sentry as the error's context, never its message.
- Pool size and timeouts come from validated configuration. Never hardcode
  them.
- The API has a server-side statement timeout. Locally and in tests the API
  runtime sends it as a startup parameter. Deployed, the API connects through
  RDS Proxy, which rejects that parameter, so it sends none and the application
  role's default from the bootstrap CLI applies; the two values must stay equal.
  The migration runtime is separate, uses one connection, and sets no
  statement timeout of its own; deployed, the migrator role's defaults apply
  (30min statement, 5s lock wait), except that `migratePending` runs each
  `.nontransactional` file under a 2-minute lock wait (concurrent index builds
  wait for open transactions). Do not merge them, and do not add further
  timeout layers without an approved behavior.

## Queries

- Repositories receive a `DatabaseExecutor` explicitly, never an ambient
  transaction context. They never create pools and never own commit or
  rollback; services own bounded callback transaction scopes.
- Organization-scoped queries filter by `org_id`. Workspace-scoped queries
  filter by both resolved `org_id` and `workspace_id`, even when the workspace
  identifier is globally unique. A missing scope predicate is a data leak.
  The bounded exceptions are identity bootstrap/current-user organization
  discovery, canonical-email pending invitations, local-user membership lookup
  for unscoped switch preparation, unique ingestion-key resolution with
  undeleted-workspace/active-parent predicates, unique journey-source resolution
  by its secret's hash with live-source/undeleted-workspace/active-parent predicates
  (whose row then supplies both predicates), Customer API key resolution by
  `api_keys.key_hash` with live-key (not revoked, not expired)/undeleted-workspace/
  active-parent predicates (whose row then supplies both predicates),
  external-auth reconciliation
  by exact external-auth IDs, and invite codes (`invite_codes`,
  `signup_admissions`, `invite_requests`), which decide who may create an
  organization and so have none: a person's reads and writes are keyed by
  their own local user id or the code they typed, and the admin panel's go
  through the admin stamp. These use their explicit trusted identity/key
  because no tenant selector exists and must not become generic selector-based
  access paths.
- Transactions are short. No external HTTP or long-running computation while
  holding one.
- Repositories expose explicit lifecycle mutations with an expected current
  status or deletion predicate. Services supply complete field sets from the
  shared `buildStatusChange` or `buildSoftDelete` builder and append the audit
  event in the same transaction. Do not add a generic entity/status update,
  trigger-managed lifecycle, or partial status/deletion write.

Jobs, runners, operator commands and the admin panel also read with no tenant
selector, because nothing in their call names a tenant. Each such read takes
rows only by a server-minted id, a fixed key, a secret's hash or a key that is
unique across tenants, or only from undeleted workspaces of active
organizations; every read and write after it takes both predicates from the
row it read or locked, or hands both to a job that carries them; and nothing
it reads is returned to any tenant. Operator reads go through the admin stamp
or the read-only production access, never a customer's token. Platform data
(the simulation catalogue, starters, install probes, the leaderboard, Brand
Vault captures, the journey lab) carries no tenant at all. Document each new
exception here in the same pull request.

## Tests

- Database behavior is proven against a real migrated PostgreSQL through the
  pinned Testcontainers fixture with callback-scoped cleanup — never a shared
  Compose database, a CI `DATABASE_URL`, or rollback-only transaction
  isolation. The isolation unit is a database, not a server: one container per
  Vitest project holds a migrated template, and each callback leases a private
  clone of it. A test mutating cluster-level state passes `isolation: 'cluster'`.
- A test that asserts a synchronous validation throw does not need a
  container. Put it in a `*.test.ts` unit file.

## Before handing back

Run `typecheck` and `lint` for this package, the test files you touched, plus any
integration test covering a boundary you changed. CI runs the affected graph.
