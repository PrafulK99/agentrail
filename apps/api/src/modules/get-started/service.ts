import type {
  BrandSurfaceKind,
  BrandVaultSnapshot,
  GetStartedChecklist,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { InvariantViolationError, recordNotFound } from '../../errors/index.js';
import {
  findCurrentVersionId,
  findNewestRun,
  researchRunStatus,
  type SnapshotReader,
} from '../brand-vaults/index.js';
import {
  closeGetStarted,
  lockOnboardingRow,
  readAgentEvidence,
  readFeedbackEvidence,
  readGithubConnection,
  readLiveSources,
  readOnboarding,
  readScanEvidence,
  type Scope,
} from './repository.js';
import { checklistOf } from './steps.js';

export type GetStartedRead =
  | { readonly kind: 'checklist'; readonly checklist: GetStartedChecklist }
  /** Setup has not started, so there is no checklist yet. */
  | { readonly kind: 'absent' };

export interface GetStartedService {
  /**
   * The workspace's checklist, worked out now from what it holds: nothing
   * is cached or stored.
   */
  read(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<GetStartedRead>;
  /**
   * Closes the sidebar section for everyone in the workspace. Anyone in it
   * may (product doc §8); a second close changes nothing and answers the
   * checklist as it stands.
   */
  close(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<GetStartedRead>;
}

const GET_STARTED_RESOURCE = 'onboarding';
const GET_STARTED_CLOSED = 'get_started.closed';

/** The surface kinds under the company and its products, not competitors. */
function surfaceKindsOf(
  snapshot: BrandVaultSnapshot,
): ReadonlySet<BrandSurfaceKind> {
  return new Set(
    [snapshot.company, ...snapshot.products].flatMap((owner) =>
      owner.surfaces.map((surface) => surface.kind),
    ),
  );
}

export function createGetStartedService(input: {
  database: DatabaseRuntime['db'];
  /** Undefined where readiness is not configured (app.ts). */
  snapshots: SnapshotReader | undefined;
  accessContext?: AccessContextService;
  audits?: AuditWriter;
  now?: () => Date;
}): GetStartedService {
  const {
    database,
    snapshots,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

  const service: GetStartedService = {
    async read(context, workspaceId) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const scope: Scope = {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
      };
      // Every record is read in one read-only transaction, on one
      // connection, so the checklist is read from one moment: a connection
      // per read took thirteen from the pool for each page (ARGUS-K).
      const reads = await database
        .transaction()
        .setIsolationLevel('repeatable read')
        .setAccessMode('read only')
        .execute(async (tx) => {
          const onboarding = await readOnboarding(tx, scope);
          if (onboarding === undefined) return undefined;
          return {
            onboarding,
            versionId: await findCurrentVersionId(tx, scope),
            newestRun: await findNewestRun(tx, scope),
            sources: await readLiveSources(tx, scope),
            github: await readGithubConnection(tx, scope),
            scans: await readScanEvidence(tx, scope),
            feedback: await readFeedbackEvidence(tx, scope),
            agent: await readAgentEvidence(tx, {
              orgId: scope.orgId,
              userId: context.userId,
            }),
          };
        });
      if (reads === undefined) return { kind: 'absent' };
      if (snapshots === undefined)
        throw new InvariantViolationError(
          'The Get started checklist requires the Brand Vault snapshot reader.',
        );
      const { onboarding, newestRun, sources, github, scans, feedback, agent } =
        reads;
      // The snapshot is in storage, read after the transaction ends.
      const snapshot =
        reads.versionId === undefined
          ? undefined
          : await snapshots.readVaultSnapshot(scope, reads.versionId);
      return {
        kind: 'checklist',
        checklist: {
          closed: onboarding.get_started_closed_at !== null,
          ...checklistOf({
            surfaceKinds:
              snapshot === undefined ? undefined : surfaceKindsOf(snapshot),
            research: newestRun ? researchRunStatus(newestRun) : null,
            sources: sources.map((source) => ({
              kind: source.kind,
              lastSeenAt: source.last_seen_at?.toISOString() ?? null,
              surfaces: source.surfaces,
            })),
            github,
            readiness: {
              // No settings row means on, as the readiness schedule reads it.
              enabled: scans.enabled !== false,
              ended: scans.ended,
              active: scans.active,
            },
            feedback,
            agent: {
              accessEnabled: agent.agent_access_enabled,
              connected: agent.connected,
            },
          }),
        },
      };
    },

    async close(context, workspaceId) {
      const closedAt = now();
      const started = await database.transaction().execute(async (tx) => {
        // Re-resolved inside the transaction, as the ready-notice dismissal
        // does: a membership revoked after the route guard ran must not
        // still close it. Any member may, so there is no requireAdmin.
        const member = await accessContext.requireOrganizationForMutation(
          tx,
          context.principal,
          context.orgId,
        );
        const workspace = await accessContext.shareLiveWorkspace(tx, {
          orgId: member.orgId,
          workspaceId,
        });
        if (!workspace) throw recordNotFound('workspace');
        const scope = { orgId: member.orgId, workspaceId: workspace.id };
        const row = await lockOnboardingRow(tx, scope);
        if (row === undefined) return false;
        const closed = await closeGetStarted(tx, { ...scope, now: closedAt });
        // Already closed: nothing changed, so nothing is recorded.
        if (closed !== undefined) {
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: member.attribution,
            action: GET_STARTED_CLOSED,
            resourceType: GET_STARTED_RESOURCE,
            resourceId: closed.id,
            metadata: { workspaceId: scope.workspaceId },
            correlationId: null,
          });
        }
        return true;
      });
      if (!started) return { kind: 'absent' };
      return service.read(context, workspaceId);
    },
  };
  return service;
}
