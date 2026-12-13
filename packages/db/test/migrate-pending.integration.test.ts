import { sql, type Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';

import {
  createDatabase,
  createMigrator,
  migratePending,
  type Database,
  type DatabaseRuntime,
} from '../src/index.js';
import { MIGRATION_ADVISORY_LOCK_ID } from '../src/migrate-pending.js';
import { withDatabaseTestFixture } from './support/database.js';
import {
  withTemporaryMigrations,
  type TemporaryMigration,
} from './support/migrations.js';

const FIRST_ARGUS_MIGRATION = '000000000001_core_baseline';

/**
 * Two files that only work when a commit separates them: PostgreSQL refuses to
 * use an enum value added by a still-open transaction, unless that same
 * transaction also created the type. The type below is therefore committed
 * before either file runs, matching the shape the Argus schema already has.
 * This is the case `migrateToLatest()` cannot express, because it wraps the
 * whole pending batch in one transaction.
 */
const ENUM_COMMIT_BOUNDARY: readonly TemporaryMigration[] = [
  {
    name: '202609100001_probe_enum_value',
    up: [`alter type probe_color add value 'blue'`],
  },
  {
    name: '202609100002_probe_enum_use',
    up: [`insert into probe_swatch (color) values ('blue')`],
  },
];

async function tableExists(
  db: Kysely<Database>,
  name: string,
): Promise<boolean> {
  const result = await sql<{ present: boolean }>`
    select exists (
      select 1 from pg_catalog.pg_tables
      where schemaname = 'public' and tablename = ${name}
    ) as present
  `.execute(db);
  return result.rows[0]?.present === true;
}

async function heldAdvisoryLocks(db: Kysely<Database>): Promise<number> {
  // pg_locks spans the whole server and fixtures share one, so this counts
  // only the locks held in this test's own database. Advisory locks are scoped
  // per database, so that is also the honest reading of "held".
  const result = await sql<{ count: string }>`
    select count(*) as count from pg_locks
     where locktype = 'advisory'
       and database = (select oid from pg_database where datname = current_database())
  `.execute(db);
  return Number(result.rows[0]?.count ?? '0');
}

function connect(connectionString: string): DatabaseRuntime {
  return createDatabase(
    {
      connectionString,
      maxConnections: 1,
      connectionTimeoutMs: 5_000,
      idleTimeoutMs: 5_000,
    },
    () => undefined,
  );
}

describe('sequential migration runner', () => {
  // Fails if someone drops the longer lock wait for `.nontransactional`
  // files: a concurrent index build under live traffic then fails at the
  // role's five-second default, as 202611231570 did in prod.
  it('runs a nontransactional file under the longer lock wait and resets it after', async () => {
    await withTemporaryMigrations(
      [
        {
          name: '202609100003_probe_lock_wait.nontransactional',
          up: [
            `insert into probe_lock_wait (value) select current_setting('lock_timeout')`,
          ],
        },
      ],
      async (migrationFolder) => {
        await withDatabaseTestFixture(
          async ({ runtime }) => {
            await sql`create table probe_lock_wait (value text not null)`.execute(
              runtime.db,
            );
            await sql`set lock_timeout = '5s'`.execute(runtime.db);
            await migratePending(runtime.db, { migrationFolder });
            const recorded = await sql<{ value: string }>`
              select value from probe_lock_wait
            `.execute(runtime.db);
            expect(recorded.rows).toEqual([{ value: '2min' }]);
          },
          { migrate: false },
        );
      },
    );
  }, 60_000);

  it('applies every pending migration once and reports a current database as no work', async () => {
    await withDatabaseTestFixture(
      async ({ runtime }) => {
        const applied = await migratePending(runtime.db);

        expect(applied[0]).toBe(FIRST_ARGUS_MIGRATION);
        expect(applied).toHaveLength(new Set(applied).size);
        expect([...applied]).toEqual([...applied].sort());
        await expect(tableExists(runtime.db, 'organizations')).resolves.toBe(
          true,
        );

        await expect(migratePending(runtime.db)).resolves.toEqual([]);
        await expect(heldAdvisoryLocks(runtime.db)).resolves.toBe(0);
      },
      { migrate: false },
    );
  }, 180_000);

  it('commits between files so a later migration can use a new enum value', async () => {
    await withTemporaryMigrations(
      ENUM_COMMIT_BOUNDARY,
      async (migrationFolder) => {
        await withDatabaseTestFixture(
          async ({ runtime }) => {
            await sql`create type probe_color as enum ('red')`.execute(
              runtime.db,
            );
            await sql`
            create table probe_swatch (color probe_color not null)
          `.execute(runtime.db);

            // The batch form is the behavior this runner exists to replace.
            const batch = await createMigrator(
              runtime.db,
              migrationFolder,
            ).migrateToLatest();
            expect(batch.error).toBeDefined();
            const beforeRunner = await sql<{ count: string }>`
            select count(*) as count from probe_swatch
          `.execute(runtime.db);
            expect(beforeRunner.rows).toEqual([{ count: '0' }]);

            await expect(
              migratePending(runtime.db, { migrationFolder }),
            ).resolves.toEqual(ENUM_COMMIT_BOUNDARY.map(({ name }) => name));
            const swatches = await sql<{ color: string }>`
            select color::text as color from probe_swatch
          `.execute(runtime.db);
            expect(swatches.rows).toEqual([{ color: 'blue' }]);
          },
          { migrate: false },
        );
      },
    );
  }, 180_000);

  it('runs a .nontransactional file outside a transaction', async () => {
    await withTemporaryMigrations(
      [
        {
          name: '202609100001_probe_table',
          up: [`create table probe_rows (id integer primary key)`],
        },
        {
          name: '202609100002_probe_index.nontransactional',
          up: [
            `create index concurrently probe_rows_id_idx on probe_rows (id)`,
          ],
        },
        {
          name: '202609100003_probe_after',
          up: [`create table probe_after (id integer primary key)`],
        },
      ],
      async (migrationFolder) => {
        await withDatabaseTestFixture(
          async ({ runtime }) => {
            await expect(
              migratePending(runtime.db, { migrationFolder }),
            ).resolves.toHaveLength(3);

            const indexes = await sql<{ indexname: string }>`
              select indexname from pg_indexes
              where schemaname = 'public' and indexname = 'probe_rows_id_idx'
            `.execute(runtime.db);
            expect(indexes.rows).toEqual([{ indexname: 'probe_rows_id_idx' }]);
            await expect(tableExists(runtime.db, 'probe_after')).resolves.toBe(
              true,
            );
          },
          { migrate: false },
        );
      },
    );
  }, 180_000);

  // A near-miss suffix must never decide transaction mode. A name the runner
  // does not accept is refused before anything runs; a valid name one typo
  // away from the suffix runs inside a transaction, where CONCURRENTLY fails
  // loudly instead of silently running outside one.
  it.each([
    {
      name: '202609100002_probe_index.nonTransactional',
      error: '202609100002_probe_index.nonTransactional',
      earlierFileApplied: false,
    },
    {
      name: '202609100002_probe_index_nontransactional',
      error: /CONCURRENTLY cannot run inside a transaction/i,
      earlierFileApplied: true,
    },
  ])(
    'does not let the near-miss $name choose its transaction mode',
    async ({ name, error, earlierFileApplied }) => {
      await withTemporaryMigrations(
        [
          {
            name: '202609100001_probe_table',
            up: [`create table probe_rows (id integer primary key)`],
          },
          {
            name,
            up: [
              `create index concurrently probe_rows_id_idx on probe_rows (id)`,
            ],
          },
        ],
        async (migrationFolder) => {
          await withDatabaseTestFixture(
            async ({ runtime }) => {
              await expect(
                migratePending(runtime.db, { migrationFolder }),
              ).rejects.toThrow(error);
              await expect(tableExists(runtime.db, 'probe_rows')).resolves.toBe(
                earlierFileApplied,
              );
              await expect(heldAdvisoryLocks(runtime.db)).resolves.toBe(0);
            },
            { migrate: false },
          );
        },
      );
    },
    180_000,
  );

  it('stops at the first failure, keeps earlier work, and releases the lock', async () => {
    await withTemporaryMigrations(
      [
        {
          name: '202609100001_probe_first',
          up: [`create table probe_first (id integer primary key)`],
        },
        {
          name: '202609100002_probe_broken',
          up: [
            `create table probe_broken (id integer references nowhere (id))`,
          ],
        },
        {
          name: '202609100003_probe_last',
          up: [`create table probe_last (id integer primary key)`],
        },
      ],
      async (migrationFolder) => {
        await withDatabaseTestFixture(
          async ({ runtime }) => {
            await expect(
              migratePending(runtime.db, { migrationFolder }),
            ).rejects.toThrow();

            await expect(tableExists(runtime.db, 'probe_first')).resolves.toBe(
              true,
            );
            await expect(tableExists(runtime.db, 'probe_broken')).resolves.toBe(
              false,
            );
            await expect(tableExists(runtime.db, 'probe_last')).resolves.toBe(
              false,
            );
            await expect(heldAdvisoryLocks(runtime.db)).resolves.toBe(0);

            const executed = await sql<{ name: string }>`
              select name from kysely_migration order by name
            `.execute(runtime.db);
            expect(executed.rows).toEqual([
              { name: '202609100001_probe_first' },
            ]);
          },
          { migrate: false },
        );
      },
    );
  }, 180_000);

  it('fails fast under the role lock timeout while another runner holds the lock', async () => {
    await withDatabaseTestFixture(
      async ({ connectionString, runtime }) => {
        const username = new URL(connectionString).username;
        await sql
          .raw(`alter role ${username} set lock_timeout = '1s'`)
          .execute(runtime.db);

        // Stands in for a concurrent runner's outer lock, on its own session.
        const holder = connect(connectionString);
        const contender = connect(connectionString);
        try {
          await sql`select pg_advisory_lock(${sql.lit(
            MIGRATION_ADVISORY_LOCK_ID.toString(),
          )}::bigint)`.execute(holder.db);

          await expect(migratePending(contender.db)).rejects.toMatchObject({
            code: '55P03',
          });

          await sql`select pg_advisory_unlock_all()`.execute(holder.db);
          await expect(migratePending(contender.db)).resolves.not.toHaveLength(
            0,
          );
        } finally {
          await contender.close();
          await holder.close();
        }
      },
      // `alter role` is cluster-level and this retunes the container's default
      // user, so a shared server would hand this lock_timeout to every later
      // connection on it.
      { migrate: false, isolation: 'cluster' },
    );
  }, 180_000);
});
