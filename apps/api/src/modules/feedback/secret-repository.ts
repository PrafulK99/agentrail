import type { DatabaseExecutor } from '@agentrail/db';

/** A project, with both scope predicates taken from the project row. */
interface ProjectScope {
  orgId: string;
  workspaceId: string;
  projectId: string;
}

/** The project's signing secrets that are not revoked, oldest first. */
export function listLiveSigningSecrets(
  executor: DatabaseExecutor,
  scope: ProjectScope,
) {
  return executor
    .selectFrom('feedback_signing_secrets')
    .select(['id', 'secret', 'created_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('project_id', '=', scope.projectId)
    .where('revoked_at', 'is', null)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .execute();
}

/** Whether a project's secret is still live, read under the project's lock. */
export async function isSigningSecretLive(
  executor: DatabaseExecutor,
  input: ProjectScope & { secretId: string },
): Promise<boolean> {
  const row = await executor
    .selectFrom('feedback_signing_secrets')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('project_id', '=', input.projectId)
    .where('id', '=', input.secretId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  return row !== undefined;
}

export function insertSigningSecret(
  executor: DatabaseExecutor,
  input: ProjectScope & { secret: string; createdBy: string; now: Date },
) {
  return executor
    .insertInto('feedback_signing_secrets')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      secret: input.secret,
      created_by: input.createdBy,
      created_at: input.now,
      revoked_at: null,
      revoked_by: null,
    })
    .returning(['id', 'secret', 'created_at'])
    .executeTakeFirstOrThrow();
}

/** Revokes a live secret; a revoked one is kept, marked revoked. */
export function revokeSigningSecret(
  executor: DatabaseExecutor,
  input: ProjectScope & { secretId: string; revokedBy: string; now: Date },
) {
  return executor
    .updateTable('feedback_signing_secrets')
    .set({ revoked_at: input.now, revoked_by: input.revokedBy })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('project_id', '=', input.projectId)
    .where('id', '=', input.secretId)
    .where('revoked_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
}
