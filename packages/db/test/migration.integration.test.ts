import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';

import {
  createMigrator,
  migratePending,
  NONTRANSACTIONAL_SUFFIX,
} from '../src/index.js';
import { withDatabaseTestFixture } from './support/database.js';

const AUTH_TENANCY_TABLES = [
  'audit_events',
  'auth_event_receipts',
  'auth_sync_checkpoints',
  'auth_sync_operations',
  'organization_invitations',
  'organization_memberships',
  'organizations',
  'users',
  'workspaces',
] as const;

// Every migration, in the order Kysely runs them: lexicographic by filename.
// Read from the folder rather than listed by hand, so a new migration needs no
// edit here; the assertions below still prove each one runs, in this order.
const ARGUS_MIGRATIONS: readonly string[] = readdirSync(
  fileURLToPath(new URL('../migrations', import.meta.url)),
)
  .filter((file) => file.endsWith('.ts'))
  .map((file) => file.slice(0, -'.ts'.length))
  .sort();

describe('database migration', () => {
  it('migrates a fresh database to the latest Argus schema', async () => {
    await withDatabaseTestFixture(
      async ({ runtime }) => {
        await expect(migratePending(runtime.db)).resolves.toEqual(
          ARGUS_MIGRATIONS,
        );
      },
      { migrate: false },
    );
  }, 180_000);

  it('preserves predecessor data across upgrade and supports up-down-up', async () => {
    await withDatabaseTestFixture(
      async ({ runtime }) => {
        await sql`
          create table predecessor_probe (
            id integer primary key,
            value text not null
          )
        `.execute(runtime.db);
        await sql`
          insert into predecessor_probe (id, value)
          values (1, 'retained')
        `.execute(runtime.db);

        const migrator = createMigrator(runtime.db);
        // The migrated fixture already ran the deployment migration runner.
        const applied = (await migrator.getMigrations())
          .filter(({ executedAt }) => executedAt !== undefined)
          .map(({ name }) => name);
        expect(applied).toEqual(ARGUS_MIGRATIONS);

        for (const migrationName of applied.toReversed()) {
          const down = await migrator.migrateDown({
            disableTransactions: migrationName.endsWith(
              NONTRANSACTIONAL_SUFFIX,
            ),
          });
          expect(down.error).toBeUndefined();
          expect(down.results).toEqual([
            {
              migrationName,
              direction: 'Down',
              status: 'Success',
            },
          ]);
        }

        // The loop above rolls every migration back, so nothing the schema
        // owns survives. Matched by prefix rather than by a name list, so a
        // V1 object the drop migration forgot would still be caught here.
        const simulationObjectsAfterDown = await sql<{ name: string }>`
          select tablename as name
          from pg_catalog.pg_tables
          where schemaname = 'public' and tablename like 'simulation%'
          union all
          select distinct t.typname
          from pg_type t
          join pg_enum e on e.enumtypid = t.oid
          join pg_namespace n on n.oid = t.typnamespace
          where n.nspname = 'public' and t.typname like 'simulation%'
        `.execute(runtime.db);
        expect(simulationObjectsAfterDown.rows).toEqual([]);

        const retainedAuthTables = await sql<{ tablename: string }>`
          select tablename
          from pg_catalog.pg_tables
          where schemaname = 'public'
            and tablename = any(${sql.val([...AUTH_TENANCY_TABLES])}::text[])
        `.execute(runtime.db);
        expect(retainedAuthTables.rows).toEqual([]);

        await expect(migratePending(runtime.db)).resolves.toEqual(
          ARGUS_MIGRATIONS,
        );

        const retainedAfterSecondUp = await sql<{ value: string }>`
          select value from predecessor_probe where id = 1
        `.execute(runtime.db);
        expect(retainedAfterSecondUp.rows).toEqual([{ value: 'retained' }]);
      },
      { migrate: true },
    );
  }, 180_000);
});
