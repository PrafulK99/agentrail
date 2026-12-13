import {
  Kysely,
  PostgresDialect,
  type PostgresCursor,
  type PostgresPoolClient,
  type PostgresQueryResult,
  type Transaction,
} from 'kysely';
import {
  Client,
  DatabaseError as PostgresDriverError,
  Pool,
  type PoolClient,
  type Submittable,
} from 'pg';

export type { DB as Database } from './generated/database.js';

// Local alias so this module's own signatures do not depend on the re-export.
type Database = import('./generated/database.js').DB;

export type DatabaseExecutor = Kysely<Database> | Transaction<Database>;

export interface DatabaseConfig {
  connectionString: string;
  maxConnections: number;
  connectionTimeoutMs: number;
  idleTimeoutMs: number;
  statementTimeoutMs?: number;
}

export interface PoolStats {
  total: number;
  idle: number;
  waiting: number;
}

export interface DatabaseRuntime {
  readonly db: Kysely<Database>;
  poolStats(): PoolStats;
  close(): Promise<void>;
}

/**
 * Narrow database-error translation to errors emitted by the `pg` driver used
 * by this package. System and provider errors may also expose a `code` field,
 * so SQLSTATE-shaped property checks are not a safe ownership boundary.
 */
export function isPostgresDriverError(
  error: unknown,
): error is PostgresDriverError {
  return error instanceof PostgresDriverError;
}

/**
 * The database could not be used at all: the pool could not open a
 * connection (refused, unreachable, a failed TLS handshake, a timeout), a
 * query's connection was lost under it (closed by the server or a proxy,
 * reset, or timed out), or PostgreSQL itself said it is shutting down or out
 * of resources. Unlike a query the database rejected, this is not the code's
 * mistake.
 */
export class DatabaseUnavailableError extends Error {
  override readonly name = 'DatabaseUnavailableError';
  /**
   * The pool's counts when it could not hand out a connection, set only by
   * the pool's own failure: whether every connection was in use and how many
   * callers were still queued behind this one, which a timeout's message
   * cannot say. A field, not part of the message, so Sentry keeps one issue:
   * the extra error data integration sends it as this error's context, and
   * the log's error serializer records it as a field of `err`.
   */
  readonly pool: PoolStats | undefined;

  constructor(message: string, options?: ErrorOptions & { pool?: PoolStats }) {
    super(message, options);
    this.pool = options?.pool;
  }
}

const runtimeOwnedTimeoutParameters = [
  'statement_timeout',
  'lock_timeout',
  'idle_in_transaction_session_timeout',
  'query_timeout',
] as const;

// Timeout policy belongs to the runtime, not to the connection string. These
// are tunables, so an attempt to set one is stripped rather than treated as a
// startup failure: the runtime applies its own value afterwards either way.
// Matches `-c name=value`, `-cname=value`, and `--name=value`.
const startupTimeoutOption = new RegExp(
  String.raw`(?:^|\s)(?:-c\s*|--)(?:${runtimeOwnedTimeoutParameters
    .map((parameter) => parameter.replaceAll('_', '[-_]'))
    .join('|')})\s*\\?=\s*\S*`,
  'gi',
);

export function withoutRuntimeOwnedTimeoutParameters(
  connectionString: string,
): string {
  const url = new URL(connectionString);
  for (const parameter of runtimeOwnedTimeoutParameters) {
    url.searchParams.delete(parameter);
  }

  const options = url.searchParams.get('options');
  if (options !== null) {
    const remaining = options.replace(startupTimeoutOption, '').trim();
    if (remaining) {
      url.searchParams.set('options', remaining);
    } else {
      url.searchParams.delete('options');
    }
  }
  return url.toString();
}

/**
 * pg names a lost connection on its client, never on the queries it fails:
 * the client emits `error` (a reset or timeout, or the server or a proxy
 * closing the socket) or `end`, and only after that hands each query on it
 * an error of pg's own, not PostgreSQL's. These are the clients whose
 * connection is gone.
 */
type LostConnections = WeakSet<PoolClient>;

function watchConnection(client: PoolClient, lost: LostConnections): void {
  const gone = () => {
    lost.add(client);
  };
  // A checked-out client emits the same socket drop. The pool only listens
  // while the client is idle, so without a listener of our own Node raises
  // it as an uncaught exception and the process exits. The query still
  // receives the error, named by `statementsOf`.
  client.on('error', gone);
  client.on('end', gone);
}

/**
 * A pooled client as Kysely runs every statement on it. A statement that
 * failed because its connection was lost (pg's "Connection terminated
 * unexpectedly", a socket reset, or "not queryable" for the rollback that
 * follows) is the database being unavailable, named here, where the client
 * is known; PostgreSQL's own errors pass as they are.
 */
function statementsOf(
  client: PoolClient,
  lost: LostConnections,
): PostgresPoolClient {
  function query<R>(
    sql: string,
    parameters: readonly unknown[],
  ): Promise<PostgresQueryResult<R>>;
  function query<R>(cursor: PostgresCursor<R>): PostgresCursor<R>;
  function query(input: unknown, parameters?: unknown): unknown {
    // Kysely streams through a cursor only when its dialect names one, and
    // this one names none; pg would run one as it is.
    if (typeof input !== 'string') return client.query(input as Submittable);
    return client
      .query(input, parameters as unknown[])
      .catch((error: unknown) => {
        if (lost.has(client) && !isPostgresDriverError(error))
          throw new DatabaseUnavailableError(
            'The database connection was lost during a query',
            { cause: error },
          );
        throw error;
      });
  }
  // Kysely reads pg's undocumented `processID` to cancel a query; a client
  // has it once it is connected, as every pooled one is.
  const processID: unknown = Reflect.get(client, 'processID');
  return {
    query,
    release: () => {
      client.release();
    },
    ...(typeof processID === 'number' ? { processID } : {}),
  };
}

export function createDatabase(
  config: DatabaseConfig,
  onIdleClientError: (error: Error) => void,
): DatabaseRuntime {
  const pool = new Pool({
    connectionString: withoutRuntimeOwnedTimeoutParameters(
      config.connectionString,
    ),
    max: config.maxConnections,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    statement_timeout: config.statementTimeoutMs,
  });
  pool.on('error', onIdleClientError);
  const lost: LostConnections = new WeakSet();
  pool.on('connect', (client) => {
    watchConnection(client, lost);
  });
  // One per pooled client, so Kysely keeps one connection object for each.
  const clients = new WeakMap<PoolClient, PostgresPoolClient>();
  const poolStats = (): PoolStats => ({
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
  });

  const db = new Kysely<Database>({
    dialect: new PostgresDialect({
      // Kysely cancels a query from a separate client built from the pool's
      // options; it is the same client class the pool itself uses.
      controlClient: Client,
      // Opening a connection fails only when the database cannot be reached
      // or will not take one, and a statement fails for want of one only
      // when its client lost it, so each such failure is named for that
      // here, where it is known, rather than guessed later from a network
      // error's code that a provider call could carry too.
      pool: {
        options: pool.options,
        connect: async () => {
          let client: PoolClient;
          try {
            client = await pool.connect();
          } catch (error) {
            // Read at the failure: a timed-out caller has already left the
            // queue, so `waiting` counts only those still behind it.
            throw new DatabaseUnavailableError(
              'Could not open a database connection',
              { cause: error, pool: poolStats() },
            );
          }
          let statements = clients.get(client);
          if (statements === undefined) {
            statements = statementsOf(client, lost);
            clients.set(client, statements);
          }
          return statements;
        },
        end: () => pool.end(),
      },
    }),
  });
  let closePromise: Promise<void> | undefined;

  return {
    db,
    poolStats,
    close: () => {
      // Kysely builds its driver on the first query, and `destroy()` only tears
      // down a driver that exists. A runtime closed before it ever queried
      // therefore kept its pool open: the connections were never released and
      // the runtime stayed usable, which is the opposite of what close() means.
      // Ending the pool directly covers that case; `ending` is set by
      // `destroy()` on the path where the driver did exist, so this does not
      // end the same pool twice.
      closePromise ??= db.destroy().then(async () => {
        if (!pool.ending && !pool.ended) await pool.end();
      });
      return closePromise;
    },
  };
}
