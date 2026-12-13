import {
  packageRemediation,
  renderRemediation,
} from '@agentrail/agent-readiness';
import { BlobNotFoundError, type BlobStore } from '@agentrail/blob-storage';
import type {
  AgentReadinessScanView,
  AgentReadinessComparison,
  AgentReadinessResourceMap,
  AgentReadinessResourceMapQuery,
  AgentReadinessScanDetail,
  AgentReadinessScanList,
  AgentReadinessScanPage,
  Observation,
  PageNumberQuery,
  PaginationQuery,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { readNumberedPage } from '../../domain/page-number.js';
import { InvariantViolationError } from '../../errors/index.js';
import { compareScans } from './comparison-policy.js';
import {
  readObservations,
  readResult,
  type ScanResult,
} from './evidence-store.js';
import {
  evidenceToRead,
  remediationInput,
  type SelectedFinding,
} from './fix-prompt.js';
import { mapPosition, resourceMapPage } from './resource-map-policy.js';
import {
  checkNames,
  familyIds,
  resourceUrls,
  scanDetailResult,
} from './scan-detail-policy.js';
import { evidencePrefix } from './scan-policy.js';
import {
  countScans,
  findScan,
  listScansByPage,
  listScansPage,
} from './scan-repository.js';
import { scanViewOf, scanViews } from './scan-view.js';

const CURSOR_KIND = 'agent_readiness_scans';

interface ScanParams {
  readonly workspaceId: string;
  readonly scanId: string;
}

export type ReadOutcome<T> =
  | { readonly kind: 'read'; readonly value: T }
  /** No undeleted scan, evidence or finding by that id in this workspace. */
  | { readonly kind: 'not_found' }
  /** The scan has no result: only a finished scan is scored. */
  | { readonly kind: 'not_scored' };

export interface ReadinessReadService {
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<AgentReadinessScanList>;
  /** One numbered page of the scan history and the workspace's scan count. */
  page(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: PageNumberQuery,
  ): Promise<AgentReadinessScanPage>;
  detail(
    context: OrganizationAccessContext,
    params: ScanParams,
  ): Promise<ReadOutcome<AgentReadinessScanDetail>>;
  resourceMap(
    context: OrganizationAccessContext,
    params: ScanParams,
    query: AgentReadinessResourceMapQuery,
  ): Promise<ReadOutcome<AgentReadinessResourceMap>>;
  evidence(
    context: OrganizationAccessContext,
    params: ScanParams & { readonly evidenceId: string },
  ): Promise<ReadOutcome<Observation>>;
  comparison(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: { readonly from: string; readonly to: string },
  ): Promise<ReadOutcome<AgentReadinessComparison>>;
  fixPrompt(
    context: OrganizationAccessContext,
    params: ScanParams,
    findingIds: readonly string[],
  ): Promise<ReadOutcome<string>>;
  skill(
    context: OrganizationAccessContext,
    params: ScanParams,
    findingIds: readonly string[],
  ): Promise<ReadOutcome<Uint8Array>>;
}

export function createReadinessReadService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly store: BlobStore;
  readonly accessContext?: AccessContextService;
}): ReadinessReadService {
  const access = deps.accessContext ?? accessContextService;

  /**
   * An undeleted scan of the caller's workspace, its summary, and where its
   * files are.
   */
  async function load(context: OrganizationAccessContext, params: ScanParams) {
    const scope = await access.requireWorkspace(
      deps.database,
      context,
      params.workspaceId,
    );
    const row = await findScan(deps.database, {
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
      scanId: params.scanId,
    });
    if (!row) return undefined;
    return {
      scan: await scanViewOf(deps.database, scope, row),
      summary: row.summary,
      prefix: evidencePrefix({
        owner: 'workspace',
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        scanId: row.id,
      }),
    };
  }

  /** The scan and its result, when it finished and was scored. */
  async function scored(
    context: OrganizationAccessContext,
    params: ScanParams,
  ): Promise<
    ReadOutcome<{
      scan: AgentReadinessScanView;
      prefix: string;
      result: ScanResult;
    }>
  > {
    const loaded = await load(context, params);
    if (!loaded) return { kind: 'not_found' };
    if (loaded.scan.score === null) return { kind: 'not_scored' };
    return {
      kind: 'read',
      value: {
        ...loaded,
        result: await readResult(deps.store, loaded.prefix),
      },
    };
  }

  /** The findings a member selected, by `<scanId>:<index>`; all must exist. */
  function selected(
    scanId: string,
    result: ScanResult,
    findingIds: readonly string[],
  ): SelectedFinding[] | undefined {
    const urls = resourceUrls(result);
    const chosen: SelectedFinding[] = [];
    for (const findingId of new Set(findingIds)) {
      const [owner, index] = findingId.split(':');
      const finding =
        owner === scanId ? result.findings[Number(index)] : undefined;
      if (!finding) return undefined;
      chosen.push({
        findingId,
        finding,
        resourceUrl: urls.get(finding.resourceId) ?? null,
      });
    }
    return chosen;
  }

  async function remediation(
    context: OrganizationAccessContext,
    params: ScanParams,
    findingIds: readonly string[],
  ) {
    const loaded = await scored(context, params);
    if (loaded.kind !== 'read') return loaded;
    const { scan, prefix, result } = loaded.value;
    const findings = selected(scan.id, result, findingIds);
    if (!findings) return { kind: 'not_found' as const };
    const observations = await readObservations(
      deps.store,
      prefix,
      evidenceToRead(findings),
    );
    return {
      kind: 'read' as const,
      value: remediationInput({
        scanId: scan.id,
        targets: scan.surfaces,
        findings,
        observations,
      }),
    };
  }

  return {
    async list(context, workspaceId, query) {
      const scope = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor(CURSOR_KIND, query.cursor);
      const rows = await listScansPage(deps.database, {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: await scanViews(deps.database, scope, page),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor(CURSOR_KIND, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async page(context, workspaceId, query) {
      const scope = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const page = await readNumberedPage(deps.database, query, {
        rows: (executor, window) =>
          listScansByPage(executor, {
            orgId: scope.orgId,
            workspaceId: scope.workspaceId,
            ...window,
          }),
        total: (executor) => countScans(executor, scope),
      });
      return {
        items: await scanViews(deps.database, scope, page.rows),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
      };
    },

    async detail(context, params) {
      const loaded = await load(context, params);
      if (!loaded) return { kind: 'not_found' };
      if (loaded.scan.score === null)
        return { kind: 'read', value: { scan: loaded.scan, result: null } };
      const result = await readResult(deps.store, loaded.prefix);
      if (result.score === null)
        throw new InvariantViolationError(
          `scan ${loaded.scan.id} has a score but its result has none`,
        );
      return {
        kind: 'read',
        value: {
          scan: loaded.scan,
          result: scanDetailResult(
            loaded.scan.id,
            { ...result, score: result.score },
            loaded.summary,
            resourceUrls(result),
          ),
        },
      };
    },

    async resourceMap(context, params, query) {
      const from = mapPosition(query.cursor);
      const loaded = await scored(context, params);
      if (loaded.kind !== 'read') return loaded;
      const { result } = loaded.value;
      return {
        kind: 'read',
        value: resourceMapPage(
          {
            resources: result.resources.resources,
            observations: result.resources.observations,
            relationships: result.resources.relationships,
            graphComplete: result.resources.graphComplete,
            resourceUrls: resourceUrls(result),
          },
          { ...query, from },
        ),
      };
    },

    async evidence(context, params) {
      const loaded = await load(context, params);
      if (!loaded) return { kind: 'not_found' };
      let found: Map<string, Observation>;
      try {
        found = await readObservations(
          deps.store,
          loaded.prefix,
          new Set([params.evidenceId]),
        );
      } catch (error: unknown) {
        // A scan that stored no observations has no evidence to show.
        if (error instanceof BlobNotFoundError) return { kind: 'not_found' };
        throw error;
      }
      const observation = found.get(params.evidenceId);
      return observation
        ? { kind: 'read', value: observation }
        : { kind: 'not_found' };
    },

    async comparison(context, workspaceId, query) {
      const [from, to] = await Promise.all([
        scored(context, { workspaceId, scanId: query.from }),
        scored(context, { workspaceId, scanId: query.to }),
      ]);
      if (from.kind !== 'read') return from;
      if (to.kind !== 'read') return to;
      const side = (loaded: typeof from.value) => {
        // Every claimed scan is given its website first.
        const website = loaded.scan.surfaces.find(
          (surface) => surface.kind === 'website',
        );
        if (!website)
          throw new InvariantViolationError(
            `scan ${loaded.scan.id} has no website`,
          );
        if (loaded.result.score === null)
          throw new InvariantViolationError(
            `scan ${loaded.scan.id} has a score but its result has none`,
          );
        return {
          websiteUrl: website.url,
          method: loaded.result.method,
          score: loaded.result.score,
          checks: loaded.result.checks,
          findings: loaded.result.findings,
          resourceUrls: resourceUrls(loaded.result),
        };
      };
      return {
        kind: 'read',
        value: {
          from: from.value.scan.id,
          to: to.value.scan.id,
          ...compareScans(
            side(from.value),
            side(to.value),
            checkNames,
            familyIds,
          ),
        },
      };
    },

    async fixPrompt(context, params, findingIds) {
      const input = await remediation(context, params, findingIds);
      if (input.kind !== 'read') return input;
      return { kind: 'read', value: renderRemediation(input.value).prompt };
    },

    async skill(context, params, findingIds) {
      const input = await remediation(context, params, findingIds);
      if (input.kind !== 'read') return input;
      return { kind: 'read', value: packageRemediation(input.value) };
    },
  };
}
