import type { DatabaseExecutor } from '@agentrail/db';

/**
 * Reads for telling our own agents' accounts on Agentrail from a person's.
 * Cross-tenant by nature: an account our agent made is matched by its email
 * and by ids of ours in any tenant.
 */

/** The given ids that are one of our workspaces or simulation executions. */
export async function findOwnIds(
  executor: DatabaseExecutor,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [workspaces, executions] = await Promise.all([
    executor
      .selectFrom('workspaces')
      .select('id')
      .where('id', 'in', ids)
      .execute(),
    executor
      .selectFrom('simulation_executions')
      .select('id')
      .where('id', 'in', ids)
      .execute(),
  ]);
  return new Set([...workspaces, ...executions].map(({ id }) => id));
}

/** The email of the user who created the organization. */
export async function findOrganizationCreatorEmail(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<string | undefined> {
  const row = await executor
    .selectFrom('organizations')
    .innerJoin('users', 'users.id', 'organizations.created_by')
    .select('users.email')
    .where('organizations.id', '=', orgId)
    .executeTakeFirst();
  return row?.email;
}

/** Users whose email is on AgentMail's domain: the candidates to match. */
export function findAgentMailUsers(executor: DatabaseExecutor, domain: string) {
  return executor
    .selectFrom('users')
    .select(['id', 'email', 'status', 'created_at'])
    .where('email', 'like', `%@${domain}`)
    .execute();
}

/** Every organization one of the users created, whatever its status. */
export function findOrganizationsCreatedBy(
  executor: DatabaseExecutor,
  userIds: readonly string[],
) {
  if (userIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('organizations')
    .select(['id', 'created_by', 'created_at', 'status'])
    .where('created_by', 'in', userIds)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}

type StatusChange = {
  readonly status: 'disabled';
  readonly status_changed_at: Date;
  readonly status_changed_by: string | null;
  readonly updated_at: Date;
};

/** Suspends an active organization; undefined when it was not active. */
export function disableActiveOrganization(
  executor: DatabaseExecutor,
  orgId: string,
  lifecycle: StatusChange,
) {
  return executor
    .updateTable('organizations')
    .set(lifecycle)
    .where('id', '=', orgId)
    .where('status', '=', 'active')
    .returning('id')
    .executeTakeFirst();
}

/** Disables an active user; undefined when it was not active. */
export function disableActiveUser(
  executor: DatabaseExecutor,
  userId: string,
  lifecycle: StatusChange,
) {
  return executor
    .updateTable('users')
    .set(lifecycle)
    .where('id', '=', userId)
    .where('status', '=', 'active')
    .returning('id')
    .executeTakeFirst();
}
