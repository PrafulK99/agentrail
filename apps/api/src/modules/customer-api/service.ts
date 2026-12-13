import { randomUUID } from 'node:crypto';

import type {
  CustomerExecutionDetail,
  CustomerExecutionLaunchRequest,
  CustomerExecutionLaunchResponse,
  CustomerExecutionListQuery,
  CustomerExecutionListResponse,
  CustomerExecutionLogsQuery,
  CustomerExecutionLogsResponse,
  CustomerExecutionResult,
  CustomerExecutionResultQuery,
  CustomerHarness,
  CustomerModelsListResponse,
  CustomerScenario,
  CustomerScenarioArchiveRequest,
  CustomerScenarioArchiveResponse,
  CustomerScenarioBulkCreateRequest,
  CustomerScenarioBulkCreateResponse,
  CustomerScenarioCreateRequest,
  CustomerScenarioDeleteResponse,
  CustomerScenarioListQuery,
  CustomerScenarioListResponse,
  CustomerScenarioStarter,
  CustomerScenarioUpdateRequest,
  CustomerStarterRepositoryListResponse,
  CustomerTopic,
  CustomerTopicCreateRequest,
  CustomerWorkflowCreateRequest,
  CustomerWorkflowCreateResponse,
  CustomerWorkflowDetail,
  CustomerWorkflowListQuery,
  CustomerWorkflowListResponse,
  CustomerWorkspaceResponse,
  SimulationBulkRunResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type { ApiKeyAccessContext } from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { InvariantViolationError, recordNotFound } from '../../errors/index.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { listStartersPage } from '../repositories/starter-repository.js';
import { managedAgentModels } from '../scenarios/management-repository.js';
import type { ScenarioManagementService } from '../scenarios/management-service.js';
import { listSelectableAgentModels } from '../simulations/catalogue-repository.js';
import type { ExecutionQuotaPort } from '../../ports/execution-quota.js';
import { DEFAULT_AGENT_MODELS } from '../simulations/prompt-run-defaults.js';
import type {
  RunScope,
  SimulationRunReadService,
} from '../simulations/run-read-service.js';
import type {
  BulkRunOutcome,
  RunNowRefusal,
  SimulationRunNowService,
} from '../simulations/run-now-service.js';
import { runStatusColumns, runStatusOf } from '../simulations/run-status.js';
import { selectedKinds } from '../simulations/session-rendering.js';
import {
  modelUsageByExecution,
  usageByExecution,
  usageOf,
} from '../simulations/usage-reading.js';
import {
  listUsageByModelForExecutions,
  sumUsageByExecution,
} from '../simulations/usage-repository.js';
import type { TopicService } from '../topics/service.js';
import {
  jobSurfaces,
  type WorkflowManagementService,
} from '../workflows/management-service.js';
import {
  customerExecutionDetail,
  customerExecutionResult,
  customerExecutionSummary,
  customerLogRow,
  customerScenario,
  customerTopic,
  customerWorkflowDetail,
  customerWorkflowSummary,
} from './mappers.js';
import {
  findVisibleRun,
  findWorkspace,
  listVisibleRuns,
  scenarioIdsOfRuns,
  visibleScenarioCounts,
  visibleScenarioIds,
  type CustomerRunFilters,
} from './repository.js';

const CURSOR_KIND = 'customer_executions';
/** Topics are read in pages of this many for the workspace summary. */
const TOPIC_PAGE = 100;

const NONE_RUNNABLE =
  'None of the named scenarios can run now. Check that each has an agent model and that its workflow is ready.';

/**
 * Keys the Customer API keeps with the web app's bulk-run keys, apart from
 * them and from every other API key's.
 */
function launchKeyOf(
  context: ApiKeyAccessContext,
  idempotencyKey: string | undefined,
): string | undefined {
  return idempotencyKey === undefined
    ? undefined
    : `customer:v1:${context.principal.caller.ref}:${idempotencyKey}`;
}

export type CustomerLaunchOutcome =
  | {
      readonly kind: 'launched';
      readonly value: CustomerExecutionLaunchResponse;
    }
  | RunNowRefusal
  | { readonly kind: 'none_runnable'; readonly message: string };

export type CustomerReadOutcome<T> =
  { readonly kind: 'read'; readonly value: T } | { readonly kind: 'not_found' };

export interface CustomerApiService {
  workspace(context: ApiKeyAccessContext): Promise<CustomerWorkspaceResponse>;
  listModels(context: ApiKeyAccessContext): Promise<CustomerModelsListResponse>;
  listStarterRepositories(
    context: ApiKeyAccessContext,
  ): Promise<CustomerStarterRepositoryListResponse>;
  createTopic(
    context: ApiKeyAccessContext,
    request: CustomerTopicCreateRequest,
  ): Promise<CustomerTopic>;
  listWorkflows(
    context: ApiKeyAccessContext,
    query: CustomerWorkflowListQuery,
  ): Promise<CustomerWorkflowListResponse>;
  createWorkflow(
    context: ApiKeyAccessContext,
    request: CustomerWorkflowCreateRequest,
  ): Promise<CustomerWorkflowCreateResponse>;
  getWorkflow(
    context: ApiKeyAccessContext,
    workflowId: string,
  ): Promise<CustomerWorkflowDetail>;
  listScenarios(
    context: ApiKeyAccessContext,
    query: CustomerScenarioListQuery,
  ): Promise<CustomerScenarioListResponse>;
  createScenario(
    context: ApiKeyAccessContext,
    request: CustomerScenarioCreateRequest,
  ): Promise<CustomerScenario>;
  bulkCreateScenarios(
    context: ApiKeyAccessContext,
    request: CustomerScenarioBulkCreateRequest,
  ): Promise<CustomerScenarioBulkCreateResponse>;
  updateScenario(
    context: ApiKeyAccessContext,
    scenarioId: string,
    request: CustomerScenarioUpdateRequest,
  ): Promise<CustomerReadOutcome<CustomerScenario>>;
  deleteScenario(
    context: ApiKeyAccessContext,
    scenarioId: string,
  ): Promise<CustomerReadOutcome<CustomerScenarioDeleteResponse>>;
  archiveScenarios(
    context: ApiKeyAccessContext,
    request: CustomerScenarioArchiveRequest,
  ): Promise<CustomerScenarioArchiveResponse>;
  getScenario(
    context: ApiKeyAccessContext,
    scenarioId: string,
  ): Promise<CustomerReadOutcome<CustomerScenario>>;
  launch(
    context: ApiKeyAccessContext,
    request: CustomerExecutionLaunchRequest,
    idempotencyKey: string | undefined,
  ): Promise<CustomerLaunchOutcome>;
  listExecutions(
    context: ApiKeyAccessContext,
    query: CustomerExecutionListQuery,
  ): Promise<CustomerExecutionListResponse>;
  getExecution(
    context: ApiKeyAccessContext,
    executionId: string,
  ): Promise<CustomerReadOutcome<CustomerExecutionDetail>>;
  getExecutionResult(
    context: ApiKeyAccessContext,
    executionId: string,
    query: CustomerExecutionResultQuery,
  ): Promise<CustomerReadOutcome<CustomerExecutionResult>>;
  getExecutionLogs(
    context: ApiKeyAccessContext,
    executionId: string,
    query: CustomerExecutionLogsQuery,
  ): Promise<CustomerReadOutcome<CustomerExecutionLogsResponse>>;
}

function starterInputOf(starter: CustomerScenarioStarter | undefined): {
  readonly starterMode?: 'auto' | 'empty' | 'selected';
  readonly starterRepositoryId?: string | null;
} {
  if (starter === undefined) return {};
  if (starter === 'auto' || starter === 'empty') {
    return { starterMode: starter, starterRepositoryId: null };
  }
  return { starterMode: 'selected', starterRepositoryId: starter };
}

/**
 * The Customer API over the web app's own services, so it obeys
 * exactly the rules the web app obeys. Every call is scoped by the key's own
 * `(orgId, workspaceId)`; no request names a workspace.
 */
export function createCustomerApiService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Absent where the API runs without the Brand Vault snapshot reader. */
  readonly snapshots: SnapshotReader | undefined;
  readonly workflows: WorkflowManagementService;
  readonly scenarios: ScenarioManagementService;
  readonly topics: TopicService;
  readonly runNow: SimulationRunNowService;
  readonly runs: SimulationRunReadService;
  /** How many runs the organization may still start (`ExecutionQuotaPort`). */
  readonly quota: ExecutionQuotaPort;
  readonly now?: () => Date;
}): CustomerApiService {
  const { database } = deps;
  const now = deps.now ?? (() => new Date());

  /** The vault's products and competitors; none before research publishes one. */
  async function vaultSummary(context: ApiKeyAccessContext) {
    const versionId = await deps.snapshots?.currentVersionId(context);
    if (deps.snapshots === undefined || versionId === undefined)
      return { products: [], competitors: [] };
    const snapshot = await deps.snapshots.readVaultSnapshot(context, versionId);
    const companyNames = new Set(
      (snapshot.company.facts.name ?? []).map((fact) =>
        fact.value.text.trim().toLowerCase(),
      ),
    );
    const namedProducts = snapshot.products.flatMap((product) => {
      const [name] = product.facts.name ?? [];
      return name === undefined
        ? []
        : [
            {
              key: product.key,
              name: name.value.text,
              surfaces: jobSurfaces(snapshot, product).map(({ kind }) => kind),
            },
          ];
    });
    const defaultKey =
      namedProducts.find((product) =>
        companyNames.has(product.name.trim().toLowerCase()),
      )?.key ?? namedProducts[0]?.key;
    return {
      products: namedProducts.map((product) => ({
        ...product,
        isDefault: product.key === defaultKey,
      })),
      competitors: snapshot.competitors.flatMap((competitor) => {
        const [name] = competitor.facts.name ?? [];
        return name === undefined
          ? []
          : [{ key: competitor.key, name: name.value.text }];
      }),
    };
  }

  async function allTopics(context: ApiKeyAccessContext) {
    const topics: CustomerTopic[] = [];
    let cursor: string | undefined;
    do {
      // eslint-disable-next-line no-await-in-loop -- each page names the next
      const page = await deps.topics.list(context, context.workspaceId, {
        limit: TOPIC_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      });
      topics.push(...page.items.map(customerTopic));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return topics;
  }

  /** The runs a launch answered, each with the scenario it runs. */
  async function launched(
    context: ApiKeyAccessContext,
    value: SimulationBulkRunResponse,
  ): Promise<CustomerExecutionLaunchResponse> {
    const scenarioOf = await scenarioIdsOfRuns(
      database,
      context,
      value.runs.map(({ id }) => id),
    );
    // A held-out scenario a workflow holds is skipped, and never named.
    const visible = await visibleScenarioIds(
      database,
      context,
      value.skipped.map(({ scenarioId }) => scenarioId),
    );
    return {
      batchId: value.batchId ?? null,
      executions: value.runs.map((run) => {
        const scenarioId = scenarioOf.get(run.id);
        if (scenarioId === undefined)
          throw new InvariantViolationError(
            'A launched scenario run has no scenario version',
          );
        return {
          id: run.id,
          scenarioId,
          agentModelId: run.agentModelId,
          agent: run.agent,
          model: run.model,
          status: 'waiting',
        };
      }),
      skipped: value.skipped
        .filter(({ scenarioId }) => visible.has(scenarioId))
        .map(({ scenarioId, reason }) => ({ scenarioId, reason })),
    };
  }

  async function bulkLaunched(
    context: ApiKeyAccessContext,
    outcome: BulkRunOutcome,
  ): Promise<CustomerLaunchOutcome> {
    switch (outcome.kind) {
      case 'launched':
        return {
          kind: 'launched',
          value: await launched(context, outcome.value),
        };
      case 'quota_exceeded':
        return outcome;
      case 'none_runnable': {
        const visible = await visibleScenarioIds(
          database,
          context,
          outcome.skipped.map(({ scenarioId }) => scenarioId),
        );
        const reasons = [
          ...new Set(
            outcome.skipped
              .filter(({ scenarioId }) => visible.has(scenarioId))
              .map(({ reason }) => reason),
          ),
        ];
        return {
          kind: 'none_runnable',
          message: reasons.length > 0 ? reasons.join(' ') : NONE_RUNNABLE,
        };
      }
    }
  }

  /** A run the Customer API shows, with the run-read scope that reads it. */
  async function visibleRun(
    context: ApiKeyAccessContext,
    executionId: string,
    attempt?: number,
  ) {
    const row = await findVisibleRun(database, context, executionId);
    if (row === undefined) return undefined;
    const scope: RunScope = {
      ...context,
      runId: row.id,
      ...(attempt === undefined ? {} : { attempt }),
    };
    return { row, scope };
  }

  return {
    async workspace(context) {
      const workspace = await findWorkspace(database, context);
      if (workspace === undefined) throw recordNotFound('workspace');
      const [vault, topics, agentModels, quota] = await Promise.all([
        vaultSummary(context),
        allTopics(context),
        managedAgentModels(database),
        deps.quota.read(database, context.orgId, now()),
      ]);
      return {
        workspace: {
          id: workspace.id,
          name: workspace.name,
          websiteUrl: workspace.website_url,
        },
        products: vault.products,
        competitors: vault.competitors,
        topics,
        agentModels: agentModels.map((model) => ({
          id: model.id,
          agent: model.agent,
          model: model.model,
        })),
        quota: {
          used: quota.used,
          limit: quota.limit,
          resetsAt: quota.resetsAt,
        },
      };
    },

    async listModels() {
      const rows = await listSelectableAgentModels(database);
      const models = rows.map((row) => ({
        id: row.id,
        agent: row.agent,
        agentDisplayName: row.agent_display_name,
        provider: row.provider,
        model: row.model,
        modelDisplayName: row.model_display_name,
        isDefault: DEFAULT_AGENT_MODELS.some(
          (pair) => pair.agent === row.agent && pair.model === row.model,
        ),
      }));
      const byHarness = new Map<string, CustomerHarness>();
      for (const item of models) {
        let harness = byHarness.get(item.agent);
        if (harness === undefined) {
          harness = {
            name: item.agent,
            displayName: item.agentDisplayName,
            models: [],
          };
          byHarness.set(item.agent, harness);
        }
        harness.models.push({
          id: item.id,
          provider: item.provider,
          model: item.model,
          displayName: item.modelDisplayName,
          isDefault: item.isDefault,
        });
      }
      return {
        harnesses: [...byHarness.values()],
      };
    },

    async listStarterRepositories() {
      const rows = await listStartersPage(database, { limit: 100 });
      return {
        items: rows.map((row) => ({
          id: row.id,
          displayName: row.display_name,
          url: row.url,
          ref: row.ref,
          frameworks: row.frameworks,
          tags: row.tags,
          isDefault: row.is_default,
          state:
            row.prepared_image_digest !== null
              ? ('ready' as const)
              : row.preparation_state === null &&
                  row.preparation_failed_at !== null
                ? ('failed' as const)
                : ('preparing' as const),
        })),
      };
    },

    async createTopic(context, request) {
      const topic = await deps.topics.create(context, context.workspaceId, {
        name: request.name,
        ...(request.description == null
          ? {}
          : { description: request.description }),
      });
      return customerTopic(topic);
    },

    async listWorkflows(context, query) {
      const page = await deps.workflows.list(context, context.workspaceId, {
        limit: query.limit,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.q === undefined ? {} : { q: query.q }),
      });
      const counts = await visibleScenarioCounts(
        database,
        context,
        page.items.map(({ id }) => id),
      );
      return {
        items: page.items.map((workflow) =>
          customerWorkflowSummary(workflow, counts.get(workflow.id) ?? 0),
        ),
        nextCursor: page.nextCursor,
      };
    },

    async createWorkflow(context, request) {
      const added = await deps.workflows.addJob(context, context.workspaceId, {
        job: request.job,
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(request.outcome === undefined ? {} : { outcome: request.outcome }),
        ...(request.productKey === undefined
          ? {}
          : { productKey: request.productKey }),
        ...(request.starterRepositoryId === undefined
          ? {}
          : { starterRepositoryId: request.starterRepositoryId }),
        ...(request.surfaces === undefined
          ? {}
          : { surfaces: request.surfaces }),
      });
      return {
        items: added.items.map(({ workflow, added: created }) => ({
          workflow: customerWorkflowDetail(workflow),
          created,
        })),
      };
    },

    async getWorkflow(context, workflowId) {
      return customerWorkflowDetail(
        await deps.workflows.get(context, {
          workspaceId: context.workspaceId,
          workflowId,
        }),
      );
    },

    async listScenarios(context, query) {
      const page = await deps.scenarios.list(
        context,
        context.workspaceId,
        {
          limit: query.limit,
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
          ...(query.q === undefined ? {} : { q: query.q }),
          ...(query.surface === undefined ? {} : { surface: query.surface }),
        },
        {
          heldOut: false,
          ...(query.workflowId === undefined
            ? {}
            : { workflowId: query.workflowId }),
        },
      );
      return {
        items: page.items.map(customerScenario),
        nextCursor: page.nextCursor,
      };
    },

    async createScenario(context, request) {
      const scenario = await deps.scenarios.createFlexible(
        context,
        context.workspaceId,
        {
          ...(request.productKey === undefined
            ? {}
            : { productKey: request.productKey }),
          ...(request.topicId === undefined
            ? {}
            : { topicId: request.topicId }),
          workflowId: request.workflowId ?? null,
          ...(request.kind === undefined ? {} : { kind: request.kind }),
          competitorKey: request.competitorKey ?? null,
          ask: request.ask,
          persona: request.persona ?? null,
          judgeInstructions: request.judgeInstructions ?? null,
          ...(request.surface === undefined
            ? {}
            : { surface: request.surface }),
          ...starterInputOf(request.starterRepository),
          // The Customer API never holds a scenario out and has
          // no tags (product doc §7).
          heldOut: false,
          browser: request.browser,
          tagIds: [],
          agentModelIds: request.agentModelIds,
        },
      );
      return customerScenario(scenario);
    },

    async bulkCreateScenarios(context, request) {
      const created = await deps.scenarios.createBulk(
        context,
        context.workspaceId,
        request.scenarios.map((item) => ({
          ...(item.productKey === undefined
            ? {}
            : { productKey: item.productKey }),
          ...(item.topicId === undefined ? {} : { topicId: item.topicId }),
          workflowId: item.workflowId ?? null,
          ...(item.kind === undefined ? {} : { kind: item.kind }),
          competitorKey: item.competitorKey ?? null,
          ask: item.ask,
          persona: item.persona ?? null,
          judgeInstructions: item.judgeInstructions ?? null,
          ...(item.surface === undefined ? {} : { surface: item.surface }),
          ...starterInputOf(item.starterRepository),
          heldOut: false,
          browser: item.browser,
          tagIds: [],
          agentModelIds: item.agentModelIds,
        })),
      );
      return { items: created.map(customerScenario) };
    },

    async updateScenario(context, scenarioId, request) {
      const visible = await visibleScenarioIds(database, context, [scenarioId]);
      if (!visible.has(scenarioId)) return { kind: 'not_found' };
      const updated = await deps.scenarios.updateSimple(
        context,
        context.workspaceId,
        scenarioId,
        request,
      );
      return { kind: 'read', value: customerScenario(updated) };
    },

    async deleteScenario(context, scenarioId) {
      const visible = await visibleScenarioIds(database, context, [scenarioId]);
      if (!visible.has(scenarioId)) return { kind: 'not_found' };
      const result = await deps.scenarios.deleteForWriter(
        context,
        context.workspaceId,
        scenarioId,
      );
      return { kind: 'read', value: result };
    },

    async archiveScenarios(context, request) {
      const visible = await visibleScenarioIds(
        database,
        context,
        request.scenarioIds,
      );
      if (request.scenarioIds.some((id) => !visible.has(id)))
        throw recordNotFound('scenario');
      return deps.scenarios.archiveBulkForWriter(
        context,
        context.workspaceId,
        request.scenarioIds,
      );
    },

    async getScenario(context, scenarioId) {
      const visible = await visibleScenarioIds(database, context, [scenarioId]);
      if (!visible.has(scenarioId)) return { kind: 'not_found' };
      const scenario = await deps.scenarios.get(
        context,
        context.workspaceId,
        scenarioId,
      );
      return { kind: 'read', value: customerScenario(scenario) };
    },

    async launch(context, request, idempotencyKey) {
      const key = launchKeyOf(context, idempotencyKey);
      if ('scenarioId' in request) {
        const outcome = await deps.runNow.launch(
          context,
          context.workspaceId,
          {
            scenarioId: request.scenarioId,
            agentModelId: request.agentModelId,
            mcpSetting: request.mcpSetting,
          },
          key === undefined ? undefined : { key },
        );
        if (outcome.kind !== 'launched') return outcome;
        return {
          kind: 'launched',
          value: await launched(context, { ...outcome.value, skipped: [] }),
        };
      }
      if ('scenarioIds' in request) {
        // A held-out scenario cannot be named in a batch.
        const visible = await visibleScenarioIds(
          database,
          context,
          request.scenarioIds,
        );
        if (request.scenarioIds.some((id) => !visible.has(id)))
          return { kind: 'not_found' };
      }
      // A bulk run always keeps its key; one the client did not send is
      // never sent again.
      const bulkKey =
        key ?? `customer:v1:${context.principal.caller.ref}:${randomUUID()}`;
      return bulkLaunched(
        context,
        await deps.runNow.launchBulk(context, context.workspaceId, bulkKey, {
          mcpSetting: request.mcpSetting,
          ...(request.agentModelIds === undefined
            ? {}
            : { agentModelIds: request.agentModelIds }),
          ...('scenarioIds' in request
            ? { scenarioIds: request.scenarioIds }
            : { workflowIds: request.workflowIds }),
        }),
      );
    },

    async listExecutions(context, query) {
      const cursor = decodeTimestampIdCursor(CURSOR_KIND, query.cursor);
      const filters: CustomerRunFilters = {
        ...(query.batchId === undefined ? {} : { batchId: query.batchId }),
        ...(query.scenarioId === undefined
          ? {}
          : { scenarioId: query.scenarioId }),
        ...(query.workflowId === undefined
          ? {}
          : { workflowId: query.workflowId }),
        ...(query.surface === undefined ? {} : { surface: query.surface }),
        ...(query.agentModelId === undefined
          ? {}
          : { agentModelId: query.agentModelId }),
        ...(query.status === undefined
          ? {}
          : { status: runStatusColumns(query.status) }),
        ...(query.judgingStatus === undefined
          ? {}
          : { judgingStatus: query.judgingStatus }),
        ...(query.from === undefined ? {} : { from: new Date(query.from) }),
        ...(query.to === undefined ? {} : { to: new Date(query.to) }),
      };
      const rows = await listVisibleRuns(database, context, {
        filters,
        ...(cursor === undefined ? {} : { cursor }),
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const executionIds = page.flatMap((row) =>
        row.current_execution_id === null ? [] : [row.current_execution_id],
      );
      const [sumRows, modelRows] = await Promise.all([
        sumUsageByExecution(database, {
          orgId: context.orgId,
          workspaceId: context.workspaceId,
          executionIds,
        }),
        listUsageByModelForExecutions(database, {
          orgId: context.orgId,
          workspaceId: context.workspaceId,
          executionIds,
        }),
      ]);
      const usage = usageByExecution(sumRows);
      const byModel = modelUsageByExecution(modelRows);
      const last = page.at(-1);
      return {
        items: page.map((row) =>
          customerExecutionSummary(
            row,
            usageOf(
              row.current_execution_id === null
                ? undefined
                : usage.get(row.current_execution_id),
              row.current_execution_id === null
                ? undefined
                : byModel.get(row.current_execution_id),
            ),
          ),
        ),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor(CURSOR_KIND, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async getExecution(context, executionId) {
      const found = await visibleRun(context, executionId);
      if (found === undefined) return { kind: 'not_found' };
      const [header, attempts] = await Promise.all([
        deps.runs.header(found.scope),
        deps.runs.attempts(found.scope),
      ]);
      if (header.kind !== 'read' || attempts.kind !== 'read')
        return { kind: 'not_found' };
      return {
        kind: 'read',
        value: customerExecutionDetail(found.row, header.value, attempts.value),
      };
    },

    async getExecutionResult(context, executionId, query) {
      const found = await visibleRun(context, executionId, query.attempt);
      if (found === undefined) return { kind: 'not_found' };
      const results = await deps.runs.results(found.scope);
      if (results.kind !== 'read') return { kind: 'not_found' };
      return { kind: 'read', value: customerExecutionResult(results.value) };
    },

    async getExecutionLogs(context, executionId, query) {
      const found = await visibleRun(context, executionId, query.attempt);
      if (found === undefined) return { kind: 'not_found' };
      const page = {
        ...(query.fromSeq === undefined ? {} : { fromSeq: query.fromSeq }),
        limit: query.limit,
        kinds: selectedKinds(query.kinds),
      };
      // While it runs, the current attempt's log so far; once an attempt has
      // ended, its stored record.
      if (found.row.state === 'running' && query.attempt === undefined) {
        const live = await deps.runs.liveLog(found.scope, page);
        if (live.kind === 'not_found') return { kind: 'not_found' };
        if (live.kind === 'no_record')
          return {
            kind: 'read',
            value: {
              status: 'running',
              attempt: found.row.attempt,
              rows: [],
              nextSeq: null,
              unavailable: live.reason,
            },
          };
        return {
          kind: 'read',
          value: {
            status: live.value.status,
            attempt: live.value.attempt,
            rows: live.value.rows.map(customerLogRow),
            nextSeq: live.value.nextSeq,
          },
        };
      }
      const status = runStatusOf(found.row);
      const logs = await deps.runs.logs(found.scope, page);
      const attempt = query.attempt ?? found.row.attempt;
      switch (logs.kind) {
        case 'not_found':
          return { kind: 'not_found' };
        case 'no_record':
          return {
            kind: 'read',
            value: {
              status,
              attempt,
              rows: [],
              nextSeq: null,
              unavailable: logs.reason,
            },
          };
        case 'read':
          return {
            kind: 'read',
            value: {
              status,
              attempt,
              rows: logs.value.rows.map(customerLogRow),
              nextSeq: logs.value.nextSeq,
            },
          };
      }
    },
  };
}
