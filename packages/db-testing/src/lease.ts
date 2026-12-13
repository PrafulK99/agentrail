import pg from 'pg';

import { TEMPLATE_DATABASE, databaseUrl, terminateBackends } from './host.js';

export interface LeaseOptions {
  /**
   * `true` (default) clones the migrated template. `false` leases an empty
   * database instead, for tests that drive migrations themselves and need to
   * observe a schema being built from nothing.
   */
  migrated?: boolean;
}

let leases = 0;

/** A test on a leased database changed state the whole server shares. */
export class LeaseClusterStateError extends Error {
  override readonly name = 'LeaseClusterStateError';
}

/**
 * Fingerprints the state a leased database cannot own: the server's roles and
 * their server-wide settings. `alter role ... set` and `create role` outlive
 * any database, so a test doing either would silently retune every later
 * connection on a shared server.
 */
async function clusterFingerprint(admin: pg.Client) {
  const { rows } = await admin.query<{ fingerprint: string }>(
    `select md5(coalesce(string_agg(entry, '|' order by entry), '')) as fingerprint
       from (
         select r.rolname || ':' || coalesce(array_to_string(s.setconfig, ','), '') as entry
           from pg_roles r
           left join pg_db_role_setting s on s.setrole = r.oid and s.setdatabase = 0
       ) roles`,
  );
  return rows[0]?.fingerprint ?? '';
}

/**
 * Leases one private database for the duration of `callback`, then drops it.
 *
 * The isolation unit is a database, not a server: every callback still gets a
 * schema nothing else can observe, and `migratePending`'s advisory lock is
 * scoped per database, so migration tests can hold it concurrently without
 * serialising against each other.
 */
export async function withLeasedDatabase<T>(
  adminConnectionString: string,
  callback: (connectionString: string) => Promise<T> | T,
  options: LeaseOptions = {},
): Promise<T> {
  // Unique per process and per call, so parallel workers cannot collide.
  const database = `argus_lease_${process.pid}_${++leases}`;
  const admin = new pg.Client({ connectionString: adminConnectionString });
  await admin.connect();
  try {
    await admin.query(
      options.migrated === false
        ? `create database "${database}"`
        : `create database "${database}" template "${TEMPLATE_DATABASE}"`,
    );
  } catch (error) {
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: closing the admin client after create database failed; that error is rethrown below and must not be replaced
    await admin.end().catch(() => undefined);
    throw error;
  }
  let result: T;
  let leaked = false;
  try {
    // Inside the block that drops the database: the lease already exists by
    // now, so a failure here must still clean up.
    const before = await clusterFingerprint(admin);
    result = await callback(databaseUrl(adminConnectionString, database));
    // Only reached when the callback succeeded, so the check below can never
    // hide the more interesting error from one that failed.
    leaked = (await clusterFingerprint(admin)) !== before;
  } finally {
    try {
      // A test that leaks a pool would otherwise block the drop.
      await terminateBackends(admin, database);
      await admin.query(`drop database if exists "${database}"`);
    } finally {
      // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: closing the admin client after the lease; a close error must not replace the test's or the drop's own error
      await admin.end().catch(() => undefined);
    }
  }
  if (leaked) {
    throw new LeaseClusterStateError(
      'Releasing a leased database failed: the test mutated cluster-level state (roles or their ' +
        'server-wide settings). Roles outlive the lease and are shared by ' +
        'every other test on this server, so this fixture needs its own ' +
        "cluster -- pass isolation: 'cluster'.",
    );
  }
  return result;
}
