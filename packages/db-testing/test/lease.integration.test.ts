import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  startFixtureHost,
  withLeasedDatabase,
  type FixtureHost,
} from '../src/index.js';

const IMAGE = 'postgres:18-alpine';

// The host requires a migration step; these tests only need a template to
// clone, not the schema in it.
const migrate = () => Promise.resolve();

async function query<T extends pg.QueryResultRow>(
  connectionString: string,
  sql: string,
) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await client.query<T>(sql);
  } finally {
    await client.end();
  }
}

let host: FixtureHost;

beforeAll(async () => {
  host = await startFixtureHost({ image: IMAGE, migrate });
}, 180_000);

afterAll(async () => {
  await host.stop();
}, 60_000);

describe('withLeasedDatabase', () => {
  it('drops the leased database once the callback returns', async () => {
    let leased = '';
    await withLeasedDatabase(host.adminConnectionString, (url) => {
      leased = new URL(url).pathname.slice(1);
    });
    const { rows } = await query<{ count: string }>(
      host.adminConnectionString,
      `select count(*)::text as count from pg_database where datname = '${leased}'`,
    );
    expect(rows[0]?.count).toBe('0');
  }, 60_000);

  // Roles are not owned by a database, so this is the one kind of state a
  // lease cannot contain. Catching it here names the offending test instead of
  // leaving it to surface as an unrelated failure in a later file.
  it('rejects a lease that mutates cluster-level state', async () => {
    await expect(
      withLeasedDatabase(host.adminConnectionString, async (url) => {
        // No LOGIN and no password: the guard watches for the role existing,
        // and a committed credential literal is exactly what it must not need.
        await query(url, 'create role leaky_probe');
      }),
    ).rejects.toThrow(/isolation: 'cluster'/);
    // The offending role still exists; the guard reports, it does not repair.
    await query(host.adminConnectionString, 'drop role leaky_probe');
  }, 60_000);
});
