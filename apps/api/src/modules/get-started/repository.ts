import type { JourneySurface } from '@agentrail/contracts';
import {
  type Database,
  type DatabaseExecutor,
  type ExpressionBuilder,
  sql,
} from '@agentrail/db';

/**
 * The Get started checklist reads each owner's records directly, with both
 * scope predicates: a rule here mirrors its owner's, and its
 * integration test pins it at the database.
 */
export interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * The workspace's onboarding row, whose existence says Setup has started:
 * the checklist begins where Setup ends, so a workspace without one has none.
 * It also holds when the sidebar section was closed.
 */
export function readOnboarding(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('onboarding')
    .select('get_started_closed_at')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .executeTakeFirst();
}

/** Locks the onboarding row, so two closes are counted one at a time. */
export function lockOnboardingRow(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('onboarding')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Closes the sidebar section for the workspace, once: a second close changes
 * nothing, and the returned row says whether this one did.
 */
export function closeGetStarted(
  executor: DatabaseExecutor,
  input: Scope & { readonly now: Date },
) {
  return executor
    .updateTable('onboarding')
    .set({ get_started_closed_at: input.now, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('get_started_closed_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
}

/**
 * The workspace's live journey sources, as the Sources page counts them: a
 * revoked source keeps its row but no longer counts.
 */
export function readLiveSources(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('journey_sources')
    .select([
      'kind',
      'last_seen_at',
      // node-postgres parses the arrays it knows, and an enum's is not one.
      sql<JourneySurface[]>`surfaces::text[]`.as('surfaces'),
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('revoked_at', 'is', null)
    .execute();
}

/**
 * The live GitHub connection's status, as the Integrations page shows it: a
 * disconnected row is history, and a workspace has at most one live row per
 * vendor.
 */
export async function readGithubConnection(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<'connected' | 'paused' | null> {
  const row = await executor
    .selectFrom('integration_connections')
    .select('status')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('provider', '=', 'github')
    .where('status', '<>', 'disconnected')
    .$narrowType<{ status: 'connected' | 'paused' }>()
    .executeTakeFirst();
  return row === undefined ? null : row.status;
}

/**
 * Whether readiness is on, as the readiness schedule reads it (no settings
 * row means on), and whether the workspace has scanned: any scan that ended,
 * deleted ones included, and whether one is under way.
 */
export function readScanEvidence(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectNoFrom((expression) => {
      const scans = () =>
        expression
          .selectFrom('agent_readiness_scans')
          .select('agent_readiness_scans.id')
          .where('agent_readiness_scans.org_id', '=', scope.orgId)
          .where('agent_readiness_scans.workspace_id', '=', scope.workspaceId);
      return [
        expression
          .selectFrom('agent_readiness_settings')
          .select('agent_readiness_settings.enabled')
          .where('agent_readiness_settings.org_id', '=', scope.orgId)
          .where(
            'agent_readiness_settings.workspace_id',
            '=',
            scope.workspaceId,
          )
          .as('enabled'),
        expression
          .exists(scans().where('agent_readiness_scans.state', '=', 'ended'))
          .$castTo<boolean>()
          .as('ended'),
        expression
          .exists(scans().where('agent_readiness_scans.state', '<>', 'ended'))
          .$castTo<boolean>()
          .as('active'),
      ];
    })
    .executeTakeFirstOrThrow();
}

/** A project's reports, deleted ones included: a report counts once received. */
function reportsOf(project: ExpressionBuilder<Database, 'feedback_projects'>) {
  return project
    .selectFrom('feedback_reports')
    .select('feedback_reports.id')
    .whereRef('feedback_reports.org_id', '=', 'feedback_projects.org_id')
    .whereRef(
      'feedback_reports.workspace_id',
      '=',
      'feedback_projects.workspace_id',
    )
    .whereRef('feedback_reports.project_id', '=', 'feedback_projects.id');
}

function livePlacementsOf(
  project: ExpressionBuilder<Database, 'feedback_projects'>,
) {
  return project
    .selectFrom('feedback_placements')
    .select('feedback_placements.id')
    .whereRef('feedback_placements.org_id', '=', 'feedback_projects.org_id')
    .whereRef(
      'feedback_placements.workspace_id',
      '=',
      'feedback_projects.workspace_id',
    )
    .whereRef('feedback_placements.project_id', '=', 'feedback_projects.id')
    .where('feedback_placements.deleted_at', 'is', null);
}

/**
 * Feedback's three answers for the workspace's live projects. `invited`:
 * one project accepting reports and not suspended has a live placement or a
 * real report, checked on that same project, as the feedback page's "Next
 * step" is. `accepting`: such a project exists. `reported`: any live project
 * has received a report, tests included. A deleted report still counts, as
 * it still fixes the project's address.
 */
export function readFeedbackEvidence(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectNoFrom((expression) => {
      const live = () =>
        expression
          .selectFrom('feedback_projects')
          .select('feedback_projects.id')
          .where('feedback_projects.org_id', '=', scope.orgId)
          .where('feedback_projects.workspace_id', '=', scope.workspaceId)
          .where('feedback_projects.deleted_at', 'is', null);
      const accepting = () =>
        live()
          .where('feedback_projects.status', '=', 'accepting')
          .where('feedback_projects.suspended_at', 'is', null);
      return [
        expression
          .exists(
            accepting().where((project) =>
              project.or([
                project.exists(livePlacementsOf(project)),
                project.exists(
                  reportsOf(project).where(
                    'feedback_reports.is_test',
                    '=',
                    false,
                  ),
                ),
              ]),
            ),
          )
          .$castTo<boolean>()
          .as('invited'),
        expression.exists(accepting()).$castTo<boolean>().as('accepting'),
        expression
          .exists(live().where((project) => project.exists(reportsOf(project))))
          .$castTo<boolean>()
          .as('reported'),
      ];
    })
    .executeTakeFirstOrThrow();
}

/**
 * Whether the organization allows agent access, and whether this person has
 * a live connected agent. Agent access and a person's connections belong to
 * the organization, so the read carries `org_id` and the caller's user id,
 * not a workspace.
 */
export function readAgentEvidence(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly userId: string },
) {
  return executor
    .selectFrom('organizations')
    .select((expression) => [
      'organizations.agent_access_enabled',
      expression
        .exists(
          expression
            .selectFrom('connected_app_authorizations')
            .select('connected_app_authorizations.id')
            .where('connected_app_authorizations.org_id', '=', input.orgId)
            .where('connected_app_authorizations.user_id', '=', input.userId)
            .where('connected_app_authorizations.deleted_at', 'is', null),
        )
        .$castTo<boolean>()
        .as('connected'),
    ])
    .where('organizations.id', '=', input.orgId)
    .executeTakeFirstOrThrow();
}
