import type { DatabaseExecutor } from '@agentrail/db';

/**
 * The baseline tenant's queries: the user, organization
 * and workspace each new agent image's baseline run goes to, nobody signs in
 * to. The organization is found by a fixed external-auth id that no WorkOS
 * organization has, as the journey lab's is: the baseline organization's
 * bounded exception in agentrail/packages/db/AGENTS.md. Every read and write after that
 * takes both predicates from its rows.
 */

export const BASELINE_EXTERNAL_AUTH_ID = 'org_agentrail_baseline';
const BASELINE_USER_EXTERNAL_ID = 'user_agentrail_baseline';
const BASELINE_DOMAIN = 'agentrail.co';

export function findBaselineOrganization(executor: DatabaseExecutor) {
  return executor
    .selectFrom('organizations')
    .select('id')
    .where('external_auth_id', '=', BASELINE_EXTERNAL_AUTH_ID)
    .executeTakeFirst();
}

/** The baseline organization's one workspace. */
export function findBaselineWorkspace(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('workspaces')
    .select('id')
    .where('org_id', '=', orgId)
    .where('deleted_at', 'is', null)
    .orderBy('created_at')
    .executeTakeFirstOrThrow();
}

export function insertBaselineUser(executor: DatabaseExecutor) {
  return executor
    .insertInto('users')
    .values({
      external_auth_id: BASELINE_USER_EXTERNAL_ID,
      email: `baseline@${BASELINE_DOMAIN}`,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

export function insertBaselineOrganization(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .insertInto('organizations')
    .values({
      external_auth_id: BASELINE_EXTERNAL_AUTH_ID,
      name: 'Agentrail baselines',
      status: 'active',
      created_by: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

export function insertBaselineWorkspace(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly userId: string;
    readonly ingestionKey: string;
  },
) {
  return executor
    .insertInto('workspaces')
    .values({
      org_id: input.orgId,
      name: 'Agent image baselines',
      website_url: `https://${BASELINE_DOMAIN}`,
      normalized_domain: BASELINE_DOMAIN,
      ingestion_key: input.ingestionKey,
      created_by: input.userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}
