import { sql } from 'kysely';
import { Pool, type PoolClient } from 'pg';

import { createDatabase, DatabaseUnavailableError } from '../../src/index.js';

const connectionString =
  process.env.AGENTRAIL_CHECKED_OUT_URL ?? process.env.ARGUS_CHECKED_OUT_URL;
if (connectionString === undefined || connectionString.length === 0) {
  throw new Error('AGENTRAIL_CHECKED_OUT_URL is required');
}

const checkedOut: PoolClient[] = [];
// Kept before this file replaces it, so the wrapper still opens a real connection.
// eslint-disable-next-line @typescript-eslint/unbound-method -- the original method is required
const connect: (this: Pool) => Promise<PoolClient> = Pool.prototype.connect;
Pool.prototype.connect = async function connected(this: Pool) {
  const client = await connect.call(this);
  checkedOut.push(client);
  return client;
};

const runtime = createDatabase(
  {
    connectionString,
    maxConnections: 1,
    connectionTimeoutMs: 5_000,
    idleTimeoutMs: 5_000,
  },
  () => undefined,
);

const pending = sql`select pg_sleep(30)`.execute(runtime.db);
const deadline = Date.now() + 5_000;
while (checkedOut.length === 0 && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 20));
}
const client = checkedOut[0];
if (client === undefined) {
  throw new Error('The pool never checked out a client');
}
client.connection.stream.destroy();

try {
  await pending;
  process.stdout.write('query-finished\n');
  process.exitCode = 1;
} catch (error) {
  // The drop, named as the database being unavailable, with pg's own error.
  if (
    !(error instanceof DatabaseUnavailableError) ||
    !(error.cause instanceof Error) ||
    error.cause.message !== 'Connection terminated unexpectedly'
  ) {
    throw error;
  }
  process.stdout.write('query-failed\n');
  process.exitCode = 0;
} finally {
  await runtime.close();
}
