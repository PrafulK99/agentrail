import {
  executionComparisonQuerySchema,
  workflowPerformanceQuerySchema,
  performanceWindowQuerySchema,
  simulationRunSummaryQuerySchema,
  simulationAnalyticsReportQuerySchema,
  simulationCompetitorComparisonQuerySchema,
  simulationAnalyticsRunsQuerySchema,
  simulationAnalyticsReasonsQuerySchema,
  prCheckListQuerySchema,
  recommendationListQuerySchema,
  workflowListQuerySchema,
} from '@agentrail/contracts';
import { createScenarioToolHandlers } from './scenario-handlers.js';
import { createSdkToolHandlers } from './sdk-handlers.js';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import { NotFoundError } from '../../errors/index.js';
import type { RenderedKind } from '../simulations/session-rendering.js';
import { FOCUS_KINDS } from '../simulations/session-rendering.js';
import { createAgentToolAnalyticsToolHandlers } from './agent-tools-handlers.js';
import { createFeedbackToolHandlers } from './feedback-handlers.js';
import { createJourneysAlertsToolHandlers } from './journeys-alerts-handlers.js';
import { createReadinessToolHandlers } from './readiness-handlers.js';
import {
  countOf,
  error,
  field,
  nextPage,
  offsetOf,
  required,
  result,
  UNTRUSTED_NOTICE,
  workspaceResolver,
  type AgentToolServices,
  type ToolHandler,
} from './tool-kit.js';
import { createWriteToolHandlers } from './write-handlers.js';

export type {
  AgentToolServices,
  ToolHandler,
  ToolOutcome,
} from './tool-kit.js';

const DEFAULT_LIMIT = 50;
const DEFAULT_LOG_LIMIT = 100;
// Agent-produced content is returned in bounded pages: one file's
// diff, and the file list of a run's repository. `cursor` continues a page.
const DIFF_EXCERPT_CHARACTERS = 20_000;
const LISTED_FILES = 200;

function paging(input: Record<string, unknown>) {
  const cursor = field<string>(input, 'cursor');
  return {
    limit: field<number>(input, 'limit') ?? DEFAULT_LIMIT,
    ...(cursor === undefined ? {} : { cursor }),
  };
}

/** Copies the optional filters a caller set, leaving the rest absent. */
function present(
  input: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    keys.flatMap((key) =>
      input[key] === undefined ? [] : [[key, input[key]] as const],
    ),
  );
}

export function createToolHandlers(
  services: AgentToolServices,
): Readonly<Record<string, ToolHandler>> {
  const workspaceOf = workspaceResolver(services.context);

  const definitions: Record<string, ToolHandler> = {
    async evaluations_list_plugins(context, input) {
      const page = await services.plugins.list(
        context,
        await workspaceOf(context, input),
        paging(input),
      );
      return result(
        `${countOf(page.items, 'plugin')}.${nextPage(page)}`,
        page,
        true,
      );
    },
    async evaluations_list_journey_attempts(context, input) {
      const view = await services.performance.journey(
        context,
        {
          workspaceId: await workspaceOf(context, input),
          journeyId: required(input, 'journeyId'),
        },
        paging(input),
      );
      return result(
        `Observed attempts in this journey.${nextPage(view)}`,
        view,
        true,
      );
    },
    async evaluations_get_workflow_performance(context, input) {
      const view = await services.performance.workflow(
        context,
        {
          workspaceId: await workspaceOf(context, input),
          workflowId: required(input, 'workflowId'),
        },
        workflowPerformanceQuerySchema.parse({
          ...paging(input),
          environment: field(input, 'environment'),
          from: field(input, 'from'),
          to: field(input, 'to'),
          trackingVersionId: field(input, 'trackingVersionId'),
        }),
      );
      return result(
        `Observed workflow performance.${nextPage(view.attempts)}`,
        view,
        true,
      );
    },
    async evaluations_get_plugin_performance(context, input) {
      const view = await services.performance.plugin(
        context,
        {
          workspaceId: await workspaceOf(context, input),
          pluginId: required(input, 'pluginId'),
        },
        performanceWindowQuerySchema.parse({
          ...paging(input),
          environment: field(input, 'environment'),
          from: field(input, 'from'),
          to: field(input, 'to'),
        }),
      );
      return result(
        `Plugin participation across observed attempts.${nextPage(view.attempts)}`,
        view,
        true,
      );
    },
    async evaluations_get_workflow_attempt(context, input) {
      const view = await services.performance.attempt(
        context,
        {
          workspaceId: await workspaceOf(context, input),
          attemptId: required(input, 'attemptId'),
        },
        paging(input),
      );
      return result(
        `Attempt evidence and current journey membership.${nextPage(view.evidence)}`,
        view,
        true,
      );
    },
    async evaluations_get_plugin(context, input) {
      const plugin = await services.plugins.get(context, {
        workspaceId: await workspaceOf(context, input),
        pluginId: required(input, 'pluginId'),
      });
      return result(
        'Plugin identity and configured deployments.',
        plugin,
        true,
      );
    },
    async evaluations_get_plugin_usage(context, input) {
      const usage = await services.connectorUsage.read(context, {
        workspaceId: await workspaceOf(context, input),
        pluginId: required(input, 'pluginId'),
      });
      return result(
        'MCP calls and signed-in accounts per client over the last 30 UTC days; not an install count.',
        usage,
      );
    },
    async evaluations_get_submission_check(context, input) {
      const params = {
        workspaceId: await workspaceOf(context, input),
        pluginId: required(input, 'pluginId'),
      };
      const inspectionId = field<string>(input, 'inspectionId');
      if (inspectionId !== undefined)
        return result(
          'One submission check. ' + UNTRUSTED_NOTICE,
          await services.inspections.get(context, { ...params, inspectionId }),
          true,
        );
      const page = await services.inspections.list(
        context,
        params,
        paging(input),
      );
      return result(
        `${countOf(page.items, 'submission check')}, newest first.${nextPage(page)} ${UNTRUSTED_NOTICE}`,
        page,
        true,
      );
    },
    async evaluations_get_workflow_tracking(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const [tracking, namespaces] = await Promise.all([
        services.workflows.tracking.getTracking(context, {
          workspaceId,
          workflowId: required(input, 'workflowId'),
        }),
        services.workflows.tracking.listAttemptNamespaces(
          context,
          workspaceId,
          paging(input),
        ),
      ]);
      return result(
        `Production tracking configuration.${nextPage(namespaces)}`,
        { tracking, namespaces },
        true,
      );
    },
    async simulations_compare_executions(context, input) {
      const comparison = await services.simulations.analytics.comparison(
        context,
        await workspaceOf(context, input),
        executionComparisonQuerySchema.parse(
          present(input, Object.keys(executionComparisonQuerySchema.shape)),
        ),
      );
      return result(
        'Run-ending comparisons with shared scenario coverage. Finished does not mean task success. ' +
          UNTRUSTED_NOTICE,
        comparison,
        true,
      );
    },
    async simulations_get_competitor_comparison(context, input) {
      const report = await services.simulations.analytics.competitorComparison(
        context,
        await workspaceOf(context, input),
        simulationCompetitorComparisonQuerySchema.parse(
          present(
            input,
            Object.keys(simulationCompetitorComparisonQuerySchema.shape),
          ),
        ),
      );
      return result(
        'Simulation competitor comparison. ' + UNTRUSTED_NOTICE,
        report,
        true,
      );
    },
    async simulations_get_analytics(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const query = simulationAnalyticsReportQuerySchema.parse(
        present(input, Object.keys(simulationAnalyticsReportQuerySchema.shape)),
      );
      const { interval, scenarioId } = query;
      const window = { from: query.from, to: query.to };
      const [contextData, report, efficiency, places] = await Promise.all([
        services.simulations.analytics.context(context, workspaceId, query),
        services.simulations.analytics.report(context, workspaceId, query),
        interval === undefined
          ? null
          : services.simulations.analytics.efficiency(context, workspaceId, {
              ...window,
              interval,
              agentModelId: query.agentModelId,
              workflowId: query.workflowId,
              scenarioId,
            }),
        scenarioId === undefined
          ? null
          : services.simulations.analytics.places(context, workspaceId, {
              ...window,
              scenarioId,
            }),
      ]);
      return result(
        'Simulation analytics with scenario weighting, pooled counts and eligibility. ' +
          UNTRUSTED_NOTICE,
        { context: contextData, report, efficiency, places },
        true,
      );
    },
    async simulations_list_analytics_runs(context, input) {
      const page = await services.simulations.analytics.runs(
        context,
        await workspaceOf(context, input),
        simulationAnalyticsRunsQuerySchema.parse(
          present(input, Object.keys(simulationAnalyticsRunsQuerySchema.shape)),
        ),
      );
      return result(
        `${countOf(page.items, 'contributing run')}.${nextPage(page)}`,
        page,
      );
    },
    async simulations_list_analytics_reasons(context, input) {
      const page = await services.simulations.analytics.reasons(
        context,
        await workspaceOf(context, input),
        simulationAnalyticsReasonsQuerySchema.parse(
          present(
            input,
            Object.keys(simulationAnalyticsReasonsQuerySchema.shape),
          ),
        ),
      );
      return result(
        `${countOf(page.items, 'reason quote')}.${nextPage(page)} ${UNTRUSTED_NOTICE}`,
        page,
        true,
      );
    },
    async organizations_list(context, input) {
      const page = await services.organizations.listCurrentUserOrganizations(
        context,
        paging(input),
      );
      const current = page.items.find(
        (organization) => organization.id === context.orgId,
      );
      return result(
        `${countOf(page.items, 'organization')}.${current ? ` This connection acts in ${current.name}.` : ''}${nextPage(page)}`,
        {
          organizations: page.items.map((organization) => ({
            id: organization.id,
            name: organization.name,
            current: organization.id === context.orgId,
            agentAccess: organization.agentAccess,
          })),
          nextCursor: page.nextCursor,
        },
      );
    },
    async workspaces_list(context, input) {
      const [page, current] = await Promise.all([
        services.workspaces.list(context, context.orgId, paging(input)),
        services.context.validate(context, { targetOrgId: context.orgId }),
      ]);
      return result(
        `${countOf(page.items, 'workspace')} in ${current.organization.name}. Tools use "${current.workspace.name}" (${current.workspace.id}) when workspaceId is omitted.${nextPage(page)}`,
        { ...page, defaultWorkspaceId: current.workspace.id },
      );
    },
    async workspaces_get_checklist(context, input) {
      const read = await services.getStarted.read(
        context,
        await workspaceOf(context, input),
      );
      if (read.kind === 'absent')
        return error('Setup has not been started for this workspace.');
      const applying = read.checklist.steps.filter(
        (step) => step.applies === 'yes',
      );
      const done = applying.filter((step) => step.state === 'done');
      return result(
        `${String(done.length)} of ${countOf(applying, 'step')} that apply done.`,
        read.checklist,
      );
    },
    async simulations_list_recommendations(context, input) {
      const query = recommendationListQuerySchema.parse({
        ...paging(input),
        ...present(input, ['status', 'q', 'stage']),
      });
      const page = await services.recommendations.list(
        context,
        await workspaceOf(context, input),
        query,
      );
      return result(
        `${countOf(page.items, 'recommendation')}.${nextPage(page)}`,
        page,
        true,
      );
    },
    async simulations_get_recommendation(context, input) {
      try {
        const detail = await services.recommendations.get(
          context,
          await workspaceOf(context, input),
          required(input, 'recommendationId'),
        );
        return result(
          'The recommendation and the runs behind it. ' + UNTRUSTED_NOTICE,
          detail,
          true,
        );
      } catch (failure) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },
    async simulations_list_pr_checks(context, input) {
      const query = prCheckListQuerySchema.parse({
        ...paging(input),
        ...present(input, ['conclusion', 'repository']),
      });
      const page = await services.prChecks.list(
        context,
        await workspaceOf(context, input),
        query,
      );
      return result(
        `${countOf(page.items, 'PR check')}.${nextPage(page)}`,
        page,
        true,
      );
    },
    async simulations_get_pr_check(context, input) {
      try {
        const detail = await services.prChecks.get(
          context,
          await workspaceOf(context, input),
          required(input, 'checkId'),
        );
        return result(
          'The PR check, what changed and each entry of its check file. ' +
            UNTRUSTED_NOTICE,
          detail,
          true,
        );
      } catch (failure) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },
    async simulations_get_pr_check_file(context, input) {
      try {
        const draft = await services.prChecks.draft(
          context,
          await workspaceOf(context, input),
          required(input, 'repository'),
        );
        return result(
          `The drafted agentrail.yml for ${draft.repository}.`,
          draft,
          true,
        );
      } catch (failure) {
        if (failure instanceof NotFoundError) return error(failure.message);
        throw failure;
      }
    },
    async evaluations_list_workflows(context, input) {
      const workspaceId = await workspaceOf(context, input);
      const query = workflowListQuerySchema.parse({
        ...paging(input),
        q: field(input, 'q'),
        productKey: field(input, 'productKey'),
        product: field(input, 'product'),
        surface: field(input, 'surface'),
        lastAttempt: field(input, 'lastAttempt'),
        status: field(input, 'status'),
      });
      const [page, options] = await Promise.all([
        services.workflows.list(context, workspaceId, query),
        services.workflows.options(
          context,
          workspaceId,
          field<string>(input, 'brandVaultVersionId'),
        ),
      ]);
      return result(
        `${countOf(page.items, 'workflow')}.${nextPage(page)}`,
        { ...page, options },
        true,
      );
    },
    async evaluations_get_workflow(context, input) {
      const workflow = await services.workflows.get(context, {
        workspaceId: await workspaceOf(context, input),
        workflowId: required(input, 'workflowId'),
      });
      return result(
        'Workflow definition, asks and its last attempt.',
        workflow,
        true,
      );
    },
    async evaluations_get_workflow_last_attempt(context, input) {
      const read = await services.workflows.lastAttemptDetail(context, {
        workspaceId: await workspaceOf(context, input),
        workflowId: required(input, 'workflowId'),
      });
      return result(
        read.attempt === null
          ? 'No attempt at this job has a result yet.'
          : "The last attempt's steps and how it ended.",
        read,
        true,
      );
    },
    async topics_list(context, input) {
      const page = await services.topics.list(
        context,
        await workspaceOf(context, input),
        paging(input),
      );
      return result(`${countOf(page.items, 'topic')}.${nextPage(page)}`, page);
    },
    async tags_list(context, input) {
      const page = await services.tags.list(
        context,
        await workspaceOf(context, input),
        paging(input),
      );
      return result(`${countOf(page.items, 'tag')}.${nextPage(page)}`, page);
    },
    async brand_get_vault(context, input) {
      const versionId = field<string>(input, 'versionId');
      // A whole vault can be too large for a small window to read (the
      // chat refused one): `kinds` keeps only the entities asked for.
      const kinds = field<readonly string[]>(input, 'kinds');
      const kept = <T extends { readonly kind: string }>(
        entities: readonly T[],
      ) =>
        kinds === undefined
          ? entities
          : entities.filter((entity) => kinds.includes(entity.kind));
      if (versionId !== undefined) {
        const version = await services.brandVaults.version(context, {
          workspaceId: await workspaceOf(context, input),
          versionId,
        });
        return result('The immutable Brand Vault version.', {
          ...version,
          entities: kept(version.entities),
        });
      }
      const vault = await services.brandVaults.get(
        context,
        await workspaceOf(context, input),
      );
      return result('The Brand Vault.', {
        ...vault,
        entities: kept(vault.entities),
      });
    },

    async brand_get_access(context, input) {
      if (!services.gettingIn)
        return error(
          'Test credentials are not kept on this Agentrail server, so it has no access to read.',
        );
      const access = await services.gettingIn.access(
        context,
        await workspaceOf(context, input),
      );
      return result('Where getting into the product stands.', access);
    },
  };

  const simulations = services.simulations;

  async function scopeOf(
    context: OrganizationAccessContext,
    input: Record<string, unknown>,
  ) {
    const attempt = field<number>(input, 'attempt');
    return {
      ...context,
      workspaceId: await workspaceOf(context, input),
      runId: required(input, 'runId'),
      ...(attempt === undefined ? {} : { attempt }),
    };
  }
  const noSuchRun = (input: Record<string, unknown>) =>
    error(`No simulation run ${required(input, 'runId')} in this workspace.`);
  const noRecord = (reason: string) =>
    `The run has no record to read (${reason}): it never started, is still running, or lost what it stored.`;

  return {
    ...definitions,
    ...createAgentToolAnalyticsToolHandlers(services),
    ...createJourneysAlertsToolHandlers(services),
    ...createReadinessToolHandlers(services),
    ...createFeedbackToolHandlers(services),
    ...createWriteToolHandlers(services),
    ...createScenarioToolHandlers(services),
    ...createSdkToolHandlers(services),
    async simulations_list_runs(context, input) {
      const page = await simulations.list.list(
        context,
        await workspaceOf(context, input),
        {
          ...paging(input),
          ...present(input, [
            'agentModelId',
            'repository',
            'status',
            'askType',
            'judgingStatus',
            'recording',
            'from',
            'to',
          ]),
        },
      );
      return result(
        `${countOf(page.items, 'simulation run')}.${nextPage(page)}`,
        page,
      );
    },
    async simulations_list_run_models(context, input) {
      const models = await simulations.list.agentModels(
        context,
        await workspaceOf(context, input),
      );
      return result(`${countOf(models.items, 'agent model')}.`, models);
    },
    async simulations_list_agent_models() {
      const models = await simulations.catalogue.listSelectable();
      return result(`${countOf(models.items, 'agent model')} can run.`, models);
    },
    async simulations_get_settings(context, input) {
      const settings = await simulations.settings.get(
        context,
        await workspaceOf(context, input),
      );
      return result('The simulation schedule settings.', settings);
    },
    async simulations_list_starter_repositories(_context, input) {
      const page = await services.starters.listPage(paging(input));
      return result(
        `${countOf(page.items, 'starter')}.${nextPage(page)}`,
        page,
      );
    },
    async simulations_get_run(context, input) {
      const scope = await scopeOf(context, input);
      const [header, attempts, judgments] = await Promise.all([
        simulations.read.header(scope),
        simulations.read.attempts(scope),
        simulations.read.results(scope),
      ]);
      if (
        header.kind !== 'read' ||
        attempts.kind !== 'read' ||
        judgments.kind !== 'read'
      ) {
        return noSuchRun(input);
      }
      return result(
        `Simulation run ${scope.runId}. ${UNTRUSTED_NOTICE}`,
        {
          run: header.value,
          attempts: attempts.value,
          results: judgments.value,
        },
        true,
      );
    },
    async simulations_summarize_runs(context, input) {
      const workspaceId = await workspaceOf(context, input);
      // Read with the route's own contract: it refuses groupBy with interval.
      const query = simulationRunSummaryQuerySchema.safeParse(
        present(input, [
          'from',
          'to',
          'groupBy',
          'interval',
          'agentModelId',
          'topicId',
          'tagId',
        ]),
      );
      if (!query.success)
        return error(
          query.error.issues.map((issue) => issue.message).join(' '),
        );
      const summary = await simulations.summary.summarize(
        context,
        workspaceId,
        query.data,
      );
      return result(`${String(summary.runs)} simulation runs.`, summary);
    },
    async simulations_get_logs(context, input) {
      const fromSeq = field<number>(input, 'fromSeq');
      const outcome = await simulations.read.logs(
        await scopeOf(context, input),
        {
          limit: field<number>(input, 'limit') ?? DEFAULT_LOG_LIMIT,
          kinds: field<readonly RenderedKind[]>(input, 'kinds') ?? FOCUS_KINDS,
          ...(fromSeq === undefined ? {} : { fromSeq }),
        },
      );
      if (outcome.kind === 'not_found') return noSuchRun(input);
      if (
        outcome.kind === 'no_record' &&
        field(input, 'attempt') === undefined
      ) {
        // A run still going has no stored log yet; its live log is the one
        // to read, as SimulationLiveLogResponse says.
        const live = await simulations.read.liveLog(
          await scopeOf(context, input),
          {
            limit: field<number>(input, 'limit') ?? DEFAULT_LOG_LIMIT,
            kinds:
              field<readonly RenderedKind[]>(input, 'kinds') ?? FOCUS_KINDS,
            ...(fromSeq === undefined ? {} : { fromSeq }),
          },
        );
        if (live.kind === 'not_found') return noSuchRun(input);
        if (live.kind === 'read' && live.value.status === 'running') {
          return result(
            `${countOf(live.value.rows, 'log row')} so far; the run is still going. ${UNTRUSTED_NOTICE}`,
            live.value,
            true,
          );
        }
      }
      if (outcome.kind === 'no_record') {
        // The shape /logs answers with, as SimulationLogsResponse says.
        return result(noRecord(outcome.reason), {
          rows: [],
          counts: null,
          total: 0,
          nextSeq: null,
          unavailable: outcome.reason,
        });
      }
      return result(
        `${countOf(outcome.value.rows, 'log row')} of ${String(outcome.value.total)}. ${UNTRUSTED_NOTICE}`,
        outcome.value,
        true,
      );
    },
    async simulations_get_network(context, input) {
      const fromSeq = field<number>(input, 'fromSeq');
      const outcome = await simulations.read.network(
        await scopeOf(context, input),
        {
          limit: field<number>(input, 'limit') ?? DEFAULT_LOG_LIMIT,
          ...(fromSeq === undefined ? {} : { fromSeq }),
        },
      );
      if (outcome.kind === 'not_found') return noSuchRun(input);
      if (outcome.kind === 'no_record') {
        // The shape /network answers with, as SimulationNetworkResponse says.
        return result(noRecord(outcome.reason), {
          rows: [],
          total: 0,
          nextSeq: null,
          unavailable: outcome.reason,
        });
      }
      return result(
        `${countOf(outcome.value.rows, 'network row')} of ${String(outcome.value.total)}. ${UNTRUSTED_NOTICE}`,
        outcome.value,
        true,
      );
    },
    async simulations_get_journey(context, input) {
      const outcome = await simulations.read.journey(
        await scopeOf(context, input),
      );
      if (outcome.kind === 'not_found') return noSuchRun(input);
      if (outcome.kind === 'no_record') {
        // The shape /journey answers with, as SimulationJourneyResponse says.
        return result(noRecord(outcome.reason), {
          unavailable: outcome.reason,
        });
      }
      return result(
        `${countOf(
          outcome.value.stages.filter((stage) => stage.state === 'reached'),
          'stage',
        )} reached, over ${String(outcome.value.steps)} steps as shown. ${UNTRUSTED_NOTICE}`,
        outcome.value,
        true,
      );
    },
    async simulations_get_changes(context, input) {
      const scope = await scopeOf(context, input);
      const path = field<string>(input, 'path');
      if (path !== undefined) {
        const from = offsetOf(input);
        const outcome = await simulations.read.diffFilePage(scope, path, {
          from,
          limit: DIFF_EXCERPT_CHARACTERS,
        });
        if (outcome.kind === 'not_found') return noSuchRun(input);
        if (outcome.kind === 'no_record') {
          return result(noRecord(outcome.reason), {
            path,
            unavailable: outcome.reason,
          });
        }
        const to = from + outcome.value.text.length;
        const nextCursor = outcome.value.more ? String(to) : null;
        return result(
          `Characters ${String(from)} to ${String(to)} of the diff of ${path}.${nextCursor ? ' More remain: pass the returned nextCursor as cursor to read on.' : ''} ${UNTRUSTED_NOTICE}`,
          { path, diff: outcome.value.text, nextCursor },
          true,
        );
      }
      const outcome = await simulations.read.diff(scope);
      if (outcome.kind === 'not_found') return noSuchRun(input);
      if (outcome.kind === 'no_record') {
        return result(noRecord(outcome.reason), {
          files: [],
          unavailable: outcome.reason,
        });
      }
      return result(
        `${countOf(outcome.value, 'changed file')}. Pass path for one file's diff. ${UNTRUSTED_NOTICE}`,
        { files: outcome.value },
        true,
      );
    },
    async simulations_list_files(context, input) {
      const from = offsetOf(input);
      const outcome = await simulations.read.filesPage(
        await scopeOf(context, input),
        { from, limit: LISTED_FILES },
      );
      if (outcome.kind === 'not_found') return noSuchRun(input);
      if (outcome.kind === 'no_record') {
        return result(noRecord(outcome.reason), {
          files: [],
          unavailable: outcome.reason,
        });
      }
      const { files, more, undeterminedReason } = outcome.value;
      const nextCursor = more ? String(from + files.length) : null;
      return result(
        `${countOf(files, 'file')} of the run's repository, from the ${String(from)}th in the archive's order.${nextCursor ? ' More remain: pass the returned nextCursor as cursor for the next page.' : ''} ${UNTRUSTED_NOTICE}`,
        {
          files,
          nextCursor,
          ...(undeterminedReason === undefined ? {} : { undeterminedReason }),
        },
        true,
      );
    },
  };
}
