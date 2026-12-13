import { sql, type Kysely } from 'kysely';

import {
  isPostgresDriverError,
  type Database,
  type DatabaseRuntime,
} from './database.js';
import { createMigrationDatabase } from './migration-runtime.js';

/**
 * SQL policy for the two roles the services connect as, installed as role defaults. Deployed,
 * they are the policy itself: the API connects through RDS Proxy, which
 * rejects a `statement_timeout` startup parameter, so it sends none and the
 * `app` values apply. The `app` statement timeout must equal the API's own
 * budget (`API_STATEMENT_TIMEOUT_MS`), which it still sends where there is no
 * proxy.
 */
export const ROLE_DEFAULTS = {
  app: { statementTimeout: '30s', lockTimeout: '5s' },
  migrator: { statementTimeout: '30min', lockTimeout: '5s' },
} as const;

/** Kysely's migration bookkeeping. The application never touches these. */
const MIGRATION_METADATA_TABLES = [
  'kysely_migration',
  'kysely_migration_lock',
] as const;

/**
 * Core sign-in's secrets: password hashes, one-time token hashes and session
 * token hashes. Hashes still let an offline guess be checked, so the reader,
 * who may read every other table, reads none of these.
 */
export const READER_EXCLUDED_TABLES = [
  'user_credentials',
  'user_sessions',
  'user_session_retired_tokens',
] as const;

const ROLE_NAME = /^[a-z_][a-z0-9_]*$/;
const DEFAULT_PORT = 5432;

interface BootstrapCredential {
  username: string;
  password: string;
}

export interface BootstrapRolesInput {
  host: string;
  port?: number;
  database: string;
  master: BootstrapCredential;
  app: BootstrapCredential;
  migrator: BootstrapCredential;
  /**
   * The role a person connects as to look at data: it may read every table
   * and write none. No service uses it.
   */
  reader: BootstrapCredential;
  /** Names the one role whose password is re-applied from its secret. */
  resetPasswordRole?: string;
  log?: (message: string) => void;
}

interface RoleSettings {
  statementTimeout: string;
  lockTimeout: string;
}

export interface BootstrapRolesReport {
  created: readonly string[];
  passwordsReset: readonly string[];
  settings: Readonly<Record<string, RoleSettings>>;
}

class BootstrapRolesError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BootstrapRolesError';
  }
}

/**
 * Identifiers and literals reach DDL by interpolation because PostgreSQL takes
 * no parameters there. Both are validated or escaped rather than trusted: role
 * names must match `ROLE_NAME`, and a literal doubles its quotes, which is
 * complete while `standard_conforming_strings` is on (the default since 9.1
 * and not settable per-statement by anything here).
 */
function quoteIdentifier(name: string): string {
  if (!ROLE_NAME.test(name)) {
    throw new BootstrapRolesError(`Not a valid role or database name: ${name}`);
  }
  return `"${name}"`;
}

function quoteLiteral(value: string): string {
  if (value.includes('\0')) {
    throw new BootstrapRolesError('A secret value contains a null byte');
  }
  return `'${value.replaceAll("'", "''")}'`;
}

function connectionString(
  input: BootstrapRolesInput,
  credential: BootstrapCredential,
): string {
  const user = encodeURIComponent(credential.username);
  const password = encodeURIComponent(credential.password);
  const port = input.port ?? DEFAULT_PORT;
  return `postgresql://${user}:${password}@${input.host}:${port}/${encodeURIComponent(input.database)}`;
}

function connect(
  input: BootstrapRolesInput,
  credential: BootstrapCredential,
): DatabaseRuntime {
  // The migration runtime's one-connection settings. TLS is not set here: the
  // deployed task sets the standard PGSSLMODE=verify-full, which pg reads, and
  // local and test databases stay plaintext.
  return createMigrationDatabase(
    connectionString(input, credential),
    () => undefined,
  );
}

async function roleExists(
  db: Kysely<Database>,
  username: string,
): Promise<boolean> {
  const result = await sql<{ present: boolean }>`
    select exists (select 1 from pg_roles where rolname = ${username}) as present
  `.execute(db);
  return result.rows[0]?.present === true;
}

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

async function run(db: Kysely<Database>, statement: string): Promise<void> {
  await sql.raw(statement).execute(db);
}

/**
 * Create the three dedicated roles if absent, then re-apply grants, default
 * privileges and role defaults. Re-running is the normal way to change a grant
 * or a default; an existing role keeps its password unless it is named by
 * `resetPasswordRole`, so re-running never invalidates a live task's
 * credential by accident.
 */
export async function bootstrapRoles(
  input: BootstrapRolesInput,
): Promise<BootstrapRolesReport> {
  const log = input.log ?? ((message: string) => console.log(message));
  const roles = {
    app: input.app,
    migrator: input.migrator,
    reader: input.reader,
  };
  for (const credential of Object.values(roles)) {
    quoteIdentifier(credential.username);
    if (!credential.password) {
      throw new BootstrapRolesError(
        `Secret for ${credential.username} has no password`,
      );
    }
  }

  const reset = input.resetPasswordRole;
  if (reset && !Object.values(roles).some((r) => r.username === reset)) {
    throw new BootstrapRolesError(
      `RESET_PASSWORD_ROLE names no configured role: ${reset}`,
    );
  }

  const master = connect(input, input.master);
  const created: string[] = [];
  const passwordsReset: string[] = [];
  try {
    for (const credential of Object.values(roles)) {
      const role = quoteIdentifier(credential.username);
      const password = quoteLiteral(credential.password);
      if (await roleExists(master.db, credential.username)) {
        if (credential.username === reset) {
          await run(master.db, `alter role ${role} with password ${password}`);
          passwordsReset.push(credential.username);
        }
        // Otherwise the existing password stands: rotating it here would
        // break every running task until it restarts.
        await run(master.db, `alter role ${role} with login`);
      } else {
        await run(
          master.db,
          `create role ${role} with login password ${password}`,
        );
        created.push(credential.username);
      }
    }

    const appRole = quoteIdentifier(input.app.username);
    const migratorRole = quoteIdentifier(input.migrator.username);
    const readerRole = quoteIdentifier(input.reader.username);
    const database = quoteIdentifier(input.database);

    await run(
      master.db,
      `grant connect on database ${database} to ${appRole}, ${migratorRole}, ${readerRole}`,
    );
    await run(
      master.db,
      `grant usage on schema public to ${appRole}, ${readerRole}`,
    );
    await run(
      master.db,
      `grant usage, create on schema public to ${migratorRole}`,
    );
    // Neither the application nor a person reading data owns a schema object
    // or creates one.
    await run(
      master.db,
      `revoke create on schema public from ${appRole}, ${readerRole}`,
    );
    // PostgreSQL before 15 let every role create in schema public, and a
    // restored or upgraded database keeps that grant, so take it from everyone.
    await run(master.db, 'revoke create on schema public from public');
    // The Brand Vault migration (202611051530) matches names with pg_trgm.
    // Creating an extension, even a trusted one, needs CREATE on the
    // database, which the migrator does not hold, so the master installs it
    // here and the migration's `create extension if not exists` finds it.
    await run(master.db, 'create extension if not exists pg_trgm');
    // pg_stat_statements records per-statement timing once the server preloads
    // it (the RDS parameter group does). Its view shows other roles' query
    // text only to members of pg_read_all_stats, so the read-only role a
    // person connects as can see every statement, not just its own.
    await run(master.db, 'create extension if not exists pg_stat_statements');
    await run(master.db, `grant pg_read_all_stats to ${readerRole}`);

    const settings: Record<string, RoleSettings> = {};
    for (const key of Object.keys(ROLE_DEFAULTS) as Array<
      keyof typeof ROLE_DEFAULTS
    >) {
      const policy = ROLE_DEFAULTS[key];
      const role = quoteIdentifier(roles[key].username);
      await run(
        master.db,
        `alter role ${role} set statement_timeout = ${quoteLiteral(policy.statementTimeout)}`,
      );
      await run(
        master.db,
        `alter role ${role} set lock_timeout = ${quoteLiteral(policy.lockTimeout)}`,
      );
    }

    // Declared while connected as the migrator, so they apply to what the
    // migrator creates without granting the master a membership it should not
    // hold. This connection also proves the credential authenticates directly
    // as its own role rather than through a SET ROLE.
    const migrator = await openRoleSession(input, input.migrator);
    try {
      await run(
        migrator.db,
        `alter default privileges in schema public grant select, insert, update, delete on tables to ${appRole}`,
      );
      await run(
        migrator.db,
        `alter default privileges in schema public grant usage, select on sequences to ${appRole}`,
      );
      await run(
        migrator.db,
        `alter default privileges in schema public grant select on tables to ${readerRole}`,
      );
      // Existing objects, granted by their owner. PostgreSQL only warns when
      // a `grant ... on all tables` is issued by someone without grant option,
      // so doing this as the master would silently grant nothing once the
      // migrator owns the schema.
      await run(
        migrator.db,
        `grant select, insert, update, delete on all tables in schema public to ${appRole}`,
      );
      await run(
        migrator.db,
        `grant usage, select on all sequences in schema public to ${appRole}`,
      );
      await run(
        migrator.db,
        `grant select on all tables in schema public to ${readerRole}`,
      );
      // The default privileges above cover every table the migrator creates,
      // Kysely's bookkeeping included, so the exclusion is re-applied here and
      // verified below.
      await revokeMigrationMetadata(migrator.db, appRole);
      await revokeReaderSecrets(migrator.db, readerRole);
      settings[input.migrator.username] = await readSettings(migrator.db);
    } finally {
      await migrator.close();
    }

    // A database whose bookkeeping was created by some other role -- a
    // restore, or a first run that predates these roles -- leaves the migrator
    // unable to revoke on it. The master gets the second attempt; if neither
    // can, verification below reports exactly which privilege survived.
    await revokeMigrationMetadata(master.db, appRole);
    await revokeReaderSecrets(master.db, readerRole);

    const app = await openRoleSession(input, input.app);
    try {
      settings[input.app.username] = await readSettings(app.db);
    } finally {
      await app.close();
    }
    // Proves the reader's secret authenticates; it has no settings of its own.
    const reader = await openRoleSession(input, input.reader);
    await reader.close();

    await verify(master.db, input, settings);

    for (const [role, value] of Object.entries(settings)) {
      log(
        `${role}: statement_timeout=${value.statementTimeout} lock_timeout=${value.lockTimeout}`,
      );
    }
    if (created.length > 0) log(`created roles: ${created.join(', ')}`);
    if (passwordsReset.length > 0) {
      log(`password reset from secret: ${passwordsReset.join(', ')}`);
    }

    return { created, passwordsReset, settings };
  } finally {
    await master.close();
  }
}

/**
 * Take the application off Kysely's bookkeeping tables, from whichever session
 * owns them. Only an insufficient-privilege refusal is tolerated, because the
 * verification pass immediately re-checks the outcome; anything else is a real
 * failure and propagates.
 */
async function revokeMigrationMetadata(
  db: Kysely<Database>,
  appRole: string,
): Promise<void> {
  for (const table of MIGRATION_METADATA_TABLES) {
    if (!(await tableExists(db, table))) continue;
    try {
      await run(
        db,
        `revoke all on table ${quoteIdentifier(table)} from ${appRole}`,
      );
    } catch (error) {
      if (!isInsufficientPrivilege(error)) throw error;
    }
  }
}

/**
 * Take the reader off Core sign-in's secrets, which `grant select on all
 * tables` and the default privileges just gave it. As with the bookkeeping,
 * only an insufficient-privilege refusal is tolerated: the master retries,
 * and verification reports any read that survived.
 */
async function revokeReaderSecrets(
  db: Kysely<Database>,
  readerRole: string,
): Promise<void> {
  for (const table of READER_EXCLUDED_TABLES) {
    if (!(await tableExists(db, table))) continue;
    try {
      await run(
        db,
        `revoke all on table ${quoteIdentifier(table)} from ${readerRole}`,
      );
    } catch (error) {
      if (!isInsufficientPrivilege(error)) throw error;
    }
  }
}

function isInsufficientPrivilege(error: unknown): boolean {
  return (
    isPostgresDriverError(error) &&
    (error as { code?: string }).code === '42501'
  );
}

/**
 * Open a session as one of the dedicated roles and prove it authenticated as
 * itself. A secret whose password differs from the live role's is the expected
 * cause of failure here -- an existing role keeps its password -- so it gets a
 * message that says what to do instead of a bare driver error.
 */
async function openRoleSession(
  input: BootstrapRolesInput,
  credential: BootstrapCredential,
): Promise<DatabaseRuntime> {
  const runtime = connect(input, credential);
  try {
    await assertDirectAuthentication(runtime.db, credential.username);
    return runtime;
  } catch (cause) {
    await runtime.close();
    if (cause instanceof BootstrapRolesError) throw cause;
    throw new BootstrapRolesError(
      `${credential.username} could not connect with the password in its secret. An existing role keeps its password unless RESET_PASSWORD_ROLE names it.`,
      { cause },
    );
  }
}

async function assertDirectAuthentication(
  db: Kysely<Database>,
  username: string,
): Promise<void> {
  const result = await sql<{ sessionUser: string; currentUser: string }>`
    select session_user as "sessionUser", current_user as "currentUser"
  `.execute(db);
  const row = result.rows[0];
  if (row?.sessionUser !== username || row.currentUser !== username) {
    throw new BootstrapRolesError(
      `${username} did not authenticate as itself (session_user=${String(row?.sessionUser)}, current_user=${String(row?.currentUser)})`,
    );
  }
}

async function readSettings(db: Kysely<Database>): Promise<RoleSettings> {
  const result = await sql<RoleSettings>`
    select
      current_setting('statement_timeout') as "statementTimeout",
      current_setting('lock_timeout') as "lockTimeout"
  `.execute(db);
  const row = result.rows[0];
  if (!row) {
    throw new BootstrapRolesError('Could not read effective role settings');
  }
  return row;
}

/**
 * Every check the rollout depends on, re-run after the changes are applied. A
 * failure here exits non-zero rather than leaving a half-applied policy that
 * looks successful.
 */
async function verify(
  db: Kysely<Database>,
  input: BootstrapRolesInput,
  settings: Readonly<Record<string, RoleSettings>>,
): Promise<void> {
  const failures = [
    ...settingsFailures(input, settings),
    ...(await privilegeFailures(db, input)),
    ...(await attributeFailures(db, input)),
    ...(await metadataExclusionFailures(db, input)),
    ...(await readerWriteFailures(db, input)),
  ];
  if (failures.length > 0) {
    throw new BootstrapRolesError(
      `Role bootstrap verification failed:\n- ${failures.join('\n- ')}`,
    );
  }
}

function settingsFailures(
  input: BootstrapRolesInput,
  settings: Readonly<Record<string, RoleSettings>>,
): string[] {
  const expected: Array<[string, RoleSettings]> = [
    [input.app.username, ROLE_DEFAULTS.app],
    [input.migrator.username, ROLE_DEFAULTS.migrator],
  ];
  return expected.flatMap(([role, policy]) => {
    const actual = settings[role];
    if (
      actual?.statementTimeout === policy.statementTimeout &&
      actual.lockTimeout === policy.lockTimeout
    ) {
      return [];
    }
    return [
      `${role} effective timeouts are ${String(actual?.statementTimeout)}/${String(actual?.lockTimeout)}, expected ${policy.statementTimeout}/${policy.lockTimeout}`,
    ];
  });
}

async function privilegeFailures(
  db: Kysely<Database>,
  input: BootstrapRolesInput,
): Promise<string[]> {
  const app = input.app.username;
  const migrator = input.migrator.username;
  const reader = input.reader.username;
  const result = await sql<{
    appCanCreate: boolean;
    appCanUseSchema: boolean;
    migratorCanCreate: boolean;
    appCanConnect: boolean;
    migratorCanConnect: boolean;
    readerCanCreate: boolean;
    readerCanUseSchema: boolean;
    readerCanConnect: boolean;
  }>`
    select
      has_schema_privilege(${app}, 'public', 'create') as "appCanCreate",
      has_schema_privilege(${app}, 'public', 'usage') as "appCanUseSchema",
      has_schema_privilege(${migrator}, 'public', 'create') as "migratorCanCreate",
      has_database_privilege(${app}, ${input.database}, 'connect') as "appCanConnect",
      has_database_privilege(${migrator}, ${input.database}, 'connect') as "migratorCanConnect",
      has_schema_privilege(${reader}, 'public', 'create') as "readerCanCreate",
      has_schema_privilege(${reader}, 'public', 'usage') as "readerCanUseSchema",
      has_database_privilege(${reader}, ${input.database}, 'connect') as "readerCanConnect"
  `.execute(db);
  const row = result.rows[0];
  const checks: Array<[boolean, string]> = [
    [row?.appCanCreate === true, `${app} can create in schema public`],
    [row?.appCanUseSchema !== true, `${app} cannot use schema public`],
    [
      row?.migratorCanCreate !== true,
      `${migrator} cannot create in schema public`,
    ],
    [row?.appCanConnect !== true, `${app} cannot connect`],
    [row?.migratorCanConnect !== true, `${migrator} cannot connect`],
    [row?.readerCanCreate === true, `${reader} can create in schema public`],
    [row?.readerCanUseSchema !== true, `${reader} cannot use schema public`],
    [row?.readerCanConnect !== true, `${reader} cannot connect`],
  ];
  return checks.filter(([failed]) => failed).map(([, message]) => message);
}

async function attributeFailures(
  db: Kysely<Database>,
  input: BootstrapRolesInput,
): Promise<string[]> {
  const result = await sql<{
    rolname: string;
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
  }>`
    select rolname, rolsuper, rolcreaterole, rolcreatedb
    from pg_roles where rolname in (${input.app.username}, ${input.migrator.username}, ${input.reader.username})
  `.execute(db);
  return result.rows
    .filter((row) => row.rolsuper || row.rolcreaterole || row.rolcreatedb)
    .map((row) => `${row.rolname} holds an administrative attribute`);
}

async function metadataExclusionFailures(
  db: Kysely<Database>,
  input: BootstrapRolesInput,
): Promise<string[]> {
  const app = input.app.username;
  const failures: string[] = [];
  for (const table of MIGRATION_METADATA_TABLES) {
    if (!(await tableExists(db, table))) continue;
    const held = await sql<{ privilege: string }>`
      select privilege
      from unnest(array['select', 'insert', 'update', 'delete']) as privilege
      where has_table_privilege(${app}, ${`public.${table}`}, privilege)
    `.execute(db);
    failures.push(
      ...held.rows.map(
        ({ privilege }) => `${app} has ${privilege} on ${table}`,
      ),
    );
  }
  return failures;
}

/**
 * The reader reads every table in schema public but Core sign-in's secrets,
 * and may change none: a write right on any table, a table it cannot read,
 * or a secret it can, fails the bootstrap.
 */
async function readerWriteFailures(
  db: Kysely<Database>,
  input: BootstrapRolesInput,
): Promise<string[]> {
  const reader = input.reader.username;
  const result = await sql<{ tablename: string; privilege: string }>`
    select t.tablename, p.privilege
    from pg_catalog.pg_tables t
    cross join unnest(
      array['insert', 'update', 'delete', 'truncate', 'references', 'trigger']
    ) as p(privilege)
    where t.schemaname = 'public'
      and has_table_privilege(${reader}, format('%I.%I', t.schemaname, t.tablename), p.privilege)
    union all
    select t.tablename, 'no select'
    from pg_catalog.pg_tables t
    where t.schemaname = 'public'
      and t.tablename <> all(${[...READER_EXCLUDED_TABLES]}::text[])
      and not has_table_privilege(${reader}, format('%I.%I', t.schemaname, t.tablename), 'select')
    union all
    select t.tablename, 'secret select'
    from pg_catalog.pg_tables t
    where t.schemaname = 'public'
      and t.tablename = any(${[...READER_EXCLUDED_TABLES]}::text[])
      and has_table_privilege(${reader}, format('%I.%I', t.schemaname, t.tablename), 'select')
  `.execute(db);
  return result.rows.map(({ tablename, privilege }) =>
    privilege === 'no select'
      ? `${reader} cannot read ${tablename}`
      : privilege === 'secret select'
        ? `${reader} can read ${tablename}, which holds sign-in secrets`
        : `${reader} has ${privilege} on ${tablename}`,
  );
}

export interface BootstrapEnvironment {
  MASTER_SECRET_JSON?: string | undefined;
  APP_SECRET_JSON?: string | undefined;
  MIGRATOR_SECRET_JSON?: string | undefined;
  READONLY_SECRET_JSON?: string | undefined;
  DATABASE_HOST?: string | undefined;
  DATABASE_PORT?: string | undefined;
  DATABASE_NAME?: string | undefined;
  RESET_PASSWORD_ROLE?: string | undefined;
}

function requireValue(environment: BootstrapEnvironment, key: string): string {
  const value = (environment as Record<string, string | undefined>)[
    key
  ]?.trim();
  if (!value) throw new BootstrapRolesError(`${key} is required`);
  return value;
}

function credentialFrom(
  environment: BootstrapEnvironment,
  key: string,
): BootstrapCredential {
  const raw = requireValue(environment, key);
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch (error) {
    // Deliberately without a cause: a JSON parse error quotes the input, and
    // the input is a secret.
    if (error instanceof SyntaxError) {
      throw new BootstrapRolesError(`${key} is not valid JSON`);
    }
    throw error;
  }
  const value = decoded as { username?: unknown; password?: unknown } | null;
  if (
    typeof value?.username !== 'string' ||
    typeof value.password !== 'string' ||
    !value.username ||
    !value.password
  ) {
    throw new BootstrapRolesError(
      `${key} must be an object with username and password`,
    );
  }
  return { username: value.username, password: value.password };
}

/** Only set, as a run-task override, for one deliberate password reset. */
function resetPasswordRoleFrom(
  environment: BootstrapEnvironment,
): string | undefined {
  return environment.RESET_PASSWORD_ROLE?.trim() || undefined;
}

export function readBootstrapEnvironment(
  environment: BootstrapEnvironment,
): BootstrapRolesInput {
  const port = environment.DATABASE_PORT?.trim();
  if (port !== undefined && port !== '' && !/^\d+$/.test(port)) {
    throw new BootstrapRolesError('DATABASE_PORT must be an integer');
  }
  const reset = resetPasswordRoleFrom(environment);
  return {
    host: requireValue(environment, 'DATABASE_HOST'),
    database: requireValue(environment, 'DATABASE_NAME'),
    master: credentialFrom(environment, 'MASTER_SECRET_JSON'),
    app: credentialFrom(environment, 'APP_SECRET_JSON'),
    migrator: credentialFrom(environment, 'MIGRATOR_SECRET_JSON'),
    reader: credentialFrom(environment, 'READONLY_SECRET_JSON'),
    ...(port ? { port: Number(port) } : {}),
    ...(reset ? { resetPasswordRole: reset } : {}),
  };
}
