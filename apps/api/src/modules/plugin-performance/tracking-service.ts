import {
  readWorkflowContent,
  MAX_ATTEMPT_PRODUCERS,
  workflowTrackingRulesSchema,
  type AttemptNamespace,
  type AttemptNamespaceCreate,
  type AttemptNamespaceProducers,
  type AttemptProducerRole,
  type PaginationQuery,
  type WorkflowTracking,
  type WorkflowTrackingVersion,
  type WorkflowTrackingWrite,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import {
  ConflictError,
  recordNotFound,
  ValidationError,
} from '../../errors/index.js';
import * as repository from './tracking-repository.js';

const NAMESPACE_CREATED = 'attempt_namespace.created';
const PRODUCERS_AUTHORIZED = 'attempt_namespace.producers_authorized';
const TRACKING_CONFIGURED = 'workflow_tracking.configured';
const NAMESPACE_RESOURCE = 'attempt_namespace';
const TRACKING_RESOURCE = 'workflow_tracking';
type WorkflowParams = { workspaceId: string; workflowId: string };
type VersionRow = Awaited<ReturnType<typeof repository.versions>>[number];
function view(row: VersionRow): WorkflowTrackingVersion {
  return {
    id: row.id,
    version: row.version,
    workflowVersionId: row.workflow_version_id,
    namespaceId: row.namespace_id,
    observationSeconds: row.observation_seconds,
    correctionSeconds: row.correction_seconds,
    rules: workflowTrackingRulesSchema.parse(row.rules),
    effectiveAt: row.effective_at.toISOString(),
  };
}
function tracking(rows: VersionRow[]): WorkflowTracking {
  const versions = rows.map(view);
  return { current: versions[0] ?? null, versions };
}

export function createTrackingService({
  database,
  now = () => new Date(),
}: {
  database: DatabaseRuntime['db'];
  now?: () => Date;
}) {
  async function mutationScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    const organization =
      await accessContextService.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      );
    const admin = accessContextService.requireAdmin(organization);
    const workspace = await accessContextService.shareLiveWorkspace(tx, {
      orgId: admin.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return { orgId: admin.orgId, workspaceId: workspace.id, admin };
  }
  return {
    async getTracking(
      context: OrganizationAccessContext,
      params: WorkflowParams,
    ): Promise<WorkflowTracking> {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      if (!(await repository.workflow(database, scope, params.workflowId)))
        throw recordNotFound('workflow');
      return tracking(
        await repository.versions(database, scope, params.workflowId),
      );
    },
    async saveTracking(
      context: OrganizationAdminContext,
      params: WorkflowParams,
      request: WorkflowTrackingWrite,
    ): Promise<WorkflowTracking> {
      return database.transaction().execute(async (tx) => {
        const scope = await mutationScope(tx, context, params.workspaceId);
        if (!(await repository.workflow(tx, scope, params.workflowId)))
          throw recordNotFound('workflow');
        const version = await repository.workflowVersion(
          tx,
          scope,
          params.workflowId,
          request.workflowVersionId,
        );
        if (!version) throw recordNotFound('workflow version');
        if (!(await repository.namespace(tx, scope, request.namespaceId)))
          throw recordNotFound('operation namespace');
        const previous = await repository.versions(
          tx,
          scope,
          params.workflowId,
        );
        const latest = previous[0];
        if ((latest?.id ?? null) !== request.baseVersionId)
          throw new ConflictError(
            'Tracking has changed. Read the latest configuration before saving again.',
          );
        // Moving an existing workflow to another namespace would split an in-flight operation.
        if (latest && latest.namespace_id !== request.namespaceId)
          throw new ValidationError(
            'Keep the operation namespace when editing tracking for this workflow.',
          );
        const grants = await repository.grants(tx, scope, [
          request.namespaceId,
        ]);
        const roles = new Set(grants.map((g) => g.role));
        if (
          !roles.has('start') ||
          !roles.has('terminal') ||
          (request.rules.progress.length > 0 && !roles.has('progress'))
        )
          throw new ValidationError(
            'Authorize an active server source for each configured milestone permission.',
          );
        if (request.rules.progress.length > 0) {
          const steps = new Set(
            readWorkflowContent(version.content).steps.map((s) => s.key),
          );
          if (request.rules.progress.some((rule) => !steps.has(rule.stepKey)))
            throw new ValidationError(
              'Choose progress steps from the selected workflow definition.',
            );
        }
        const effectiveAt = now();
        if (latest && effectiveAt <= latest.effective_at)
          throw new ConflictError(
            'Tracking was just changed. Retry after reading its latest configuration.',
          );
        const row = await repository.insertVersion(tx, {
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          workflow_id: params.workflowId,
          workflow_version_id: version.id,
          namespace_id: request.namespaceId,
          version: (latest?.version ?? 0) + 1,
          effective_at: effectiveAt,
          observation_seconds: request.observationSeconds,
          correction_seconds: request.correctionSeconds,
          rules: request.rules,
        });
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: TRACKING_CONFIGURED,
          resourceType: TRACKING_RESOURCE,
          resourceId: row.id,
          metadata: {
            workspaceId: scope.workspaceId,
            workflowId: params.workflowId,
          },
          correlationId: null,
        });
        return tracking([row, ...previous].slice(0, 20));
      });
    },
    async createAttemptNamespace(
      context: OrganizationAdminContext,
      workspaceId: string,
      request: AttemptNamespaceCreate,
    ): Promise<AttemptNamespace> {
      return database.transaction().execute(async (tx) => {
        const scope = await mutationScope(tx, context, workspaceId);
        const sources = await repository.sources(
          tx,
          scope,
          request.producers.map((p) => p.sourceId),
        );
        if (sources.length !== request.producers.length)
          throw recordNotFound('journey source');
        if (sources.some((source) => source.kind === 'browser'))
          throw new ValidationError(
            'Use a server source for verified workflow milestones.',
          );
        const row = await repository.insertNamespace(tx, scope, request.name);
        await repository.insertGrants(
          tx,
          request.producers.flatMap((p) =>
            p.roles.map((role) => ({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              namespace_id: row.id,
              source_id: p.sourceId,
              role,
            })),
          ),
        );
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: NAMESPACE_CREATED,
          resourceType: NAMESPACE_RESOURCE,
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return { ...row, producers: request.producers };
      });
    },
    async authorizeAttemptProducers(
      context: OrganizationAdminContext,
      params: { workspaceId: string; namespaceId: string },
      request: AttemptNamespaceProducers,
    ): Promise<AttemptNamespace> {
      return database.transaction().execute(async (tx) => {
        const scope = await mutationScope(tx, context, params.workspaceId);
        const namespace = await repository.namespace(
          tx,
          scope,
          params.namespaceId,
        );
        if (!namespace) throw recordNotFound('operation namespace');
        const sources = await repository.sources(
          tx,
          scope,
          request.producers.map((p) => p.sourceId),
        );
        if (sources.length !== request.producers.length)
          throw recordNotFound('journey source');
        if (sources.some((source) => source.kind === 'browser'))
          throw new ValidationError(
            'Use a server source for verified workflow milestones.',
          );
        const existing = await repository.grants(tx, scope, [namespace.id]);
        const sourceIds = new Set([
          ...existing.map((grant) => grant.source_id),
          ...request.producers.map((producer) => producer.sourceId),
        ]);
        if (sourceIds.size > MAX_ATTEMPT_PRODUCERS)
          throw new ValidationError(
            `Use at most ${String(MAX_ATTEMPT_PRODUCERS)} active producers in an operation namespace. Revoke unused sources before adding replacements.`,
          );
        await repository.insertGrants(
          tx,
          request.producers.flatMap((p) =>
            p.roles.map((role) => ({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              namespace_id: namespace.id,
              source_id: p.sourceId,
              role,
            })),
          ),
        );
        const grants = await repository.grants(tx, scope, [namespace.id]);
        const producers = new Map<string, AttemptProducerRole[]>();
        for (const grant of grants) {
          const roles = producers.get(grant.source_id) ?? [];
          roles.push(grant.role);
          producers.set(grant.source_id, roles);
        }
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PRODUCERS_AUTHORIZED,
          resourceType: NAMESPACE_RESOURCE,
          resourceId: namespace.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return {
          id: namespace.id,
          name: namespace.name,
          producers: [...producers].map(([sourceId, roles]) => ({
            sourceId,
            roles,
          })),
        };
      });
    },
    async listAttemptNamespaces(
      context: OrganizationAccessContext,
      workspaceId: string,
      paging: PaginationQuery,
    ) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const rows = await repository.namespaces(
        database,
        scope,
        decodeTimestampIdCursor('attempt_namespaces', paging.cursor),
        paging.limit + 1,
      );
      const page = rows.slice(0, paging.limit);
      const grants = await repository.grants(
        database,
        scope,
        page.map((n) => n.id),
      );
      const items: AttemptNamespace[] = page.map((row) => {
        const producers = new Map<string, AttemptProducerRole[]>();
        for (const grant of grants.filter((g) => g.namespace_id === row.id)) {
          const roles = producers.get(grant.source_id) ?? [];
          roles.push(grant.role);
          producers.set(grant.source_id, roles);
        }
        return {
          id: row.id,
          name: row.name,
          producers: [...producers].map(([sourceId, roles]) => ({
            sourceId,
            roles,
          })),
        };
      });
      const last = page.at(-1);
      return {
        items,
        nextCursor:
          rows.length > paging.limit && last
            ? encodeTimestampIdCursor('attempt_namespaces', {
                id: last.id,
                createdAt: last.created_at,
              })
            : null,
      };
    },
  };
}
export type TrackingService = ReturnType<typeof createTrackingService>;
