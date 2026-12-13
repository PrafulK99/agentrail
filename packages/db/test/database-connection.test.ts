import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';

import { createDatabase } from '../src/index.js';

// A database that cannot be reached is named for that where it is known,
// so the API can tell an outage from a query it got wrong.
describe('a database the pool cannot reach', () => {
  it('fails as DatabaseUnavailableError, keeping the network error', async () => {
    const runtime = createDatabase(
      {
        connectionString: 'postgresql://argus:argus@127.0.0.1:1/argus',
        maxConnections: 1,
        connectionTimeoutMs: 1_000,
        idleTimeoutMs: 1_000,
      },
      () => undefined,
    );
    try {
      await expect(sql`select 1`.execute(runtime.db)).rejects.toMatchObject({
        name: 'DatabaseUnavailableError',
        cause: { code: 'ECONNREFUSED' },
      });
    } finally {
      await runtime.close();
    }
  });
});
