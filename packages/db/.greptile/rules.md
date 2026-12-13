# packages/db review rules

Authority: [the database agent map](../AGENTS.md).

## Migrations

- Any edit, rename, reorder, or deletion of a migration that may have been
  applied anywhere is P0. Add a new file instead.
- New migrations live in `migrations/`, are named
  `YYYYMMDDHHMM_description.ts` (or `.nontransactional.ts` when they must run
  outside a transaction), and export both `up()` and `down()`. A file whose
  name shape the runner would reject, or a missing `down()`, is P1.
- Closed value sets are PostgreSQL enum types. `text` plus a CHECK constraint
  is P1 because it leaves the generated column as `string`.
- A new enum value is added in one migration and first used in a later one.
  Adding and using a value in the same file is P1.
- A schema change without regenerated types (`pnpm --filter @agentrail/db
typegen`) is P1; a hand edit under `src/generated/` is P1. Enum unions are
  re-exported from `src/index.ts`, and contracts parity is proven by
  `apps/api/test/contracts-database-enum-parity.test.ts`.
- `migratePending` is the only runner. A production path or fixture calling
  `migrateToLatest()` is P1.
- A migration that introduces a filter or join column considers its index in
  the same file.
- Destructive or backfilling migrations state their classification and
  recovery limits in the PR; a PR that proves fewer than the three disposable
  paths (fresh to latest, predecessor upgrade with data, up -> down -> up) is a
  question.

## Runtime

- One `pg.Pool` and one Kysely instance per process, created only by
  `createDatabase`. Pool creation anywhere else is P1.
- Pool size and timeouts come from validated configuration; a hardcoded value
  is P1. Acquisition and idle timeouts stay finite; total, idle, and waiting
  counts stay observable.
- The API statement timeout is sent as a startup parameter locally and in
  tests only; deployed, the application role's default from the bootstrap CLI
  applies. The two values must stay equal, and no further timeout layer is
  added without an approved behavior. The migration runtime keeps its own
  single connection and sets no statement timeout of its own.

## Queries

- Repositories receive a `DatabaseExecutor` explicitly and never own commit or
  rollback. Transactions are short and contain no network work.
- Tenancy predicates and the bounded exceptions follow `packages/db/AGENTS.md`
  exactly; do not accept a new unscoped path.

## Tests

- Database behavior is proven against a real migrated PostgreSQL through the
  pinned Testcontainers fixture with callback-scoped cleanup. A shared Compose
  database, CI `DATABASE_URL`, or rollback-only isolation is P1.
- A synchronous validation throw belongs in a `*.test.ts` unit file, not a
  container test.
