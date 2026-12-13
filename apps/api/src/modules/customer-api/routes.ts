import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  ApplicationError,
  ConflictError,
  recordNotFound,
} from '../../errors/index.js';
import { apiKeyContextOf } from '../../plugins/authentication.js';
import {
  customerApiReadRateLimit,
  customerApiRouteConfig,
  customerApiWriteRateLimit,
} from '../../plugins/rate-limit.js';
import { refusalMessage } from '../simulations/run-now-refusal.js';
import type { RunNowRefusal } from '../simulations/run-now-service.js';
import * as schemas from './schema.js';
import type { CustomerApiService, CustomerLaunchOutcome } from './service.js';

const TAGS = ['Customer API'];

/** A launch the organization's execution allowance refuses. */
class ExecutionQuotaExceededError extends ApplicationError {
  readonly code = 'EXECUTION_QUOTA_EXCEEDED';
  readonly statusCode = 402;

  constructor(refusal: Extract<RunNowRefusal, { kind: 'quota_exceeded' }>) {
    super(refusalMessage(refusal));
  }
}

/** A batch none of whose scenarios can run now. */
class NothingToLaunchError extends ApplicationError {
  readonly code = 'NOTHING_TO_LAUNCH';
  readonly statusCode = 422;

  constructor(message: string) {
    super(message);
  }
}

function launchRefusal(
  outcome: Exclude<CustomerLaunchOutcome, { kind: 'launched' }>,
): ApplicationError {
  switch (outcome.kind) {
    case 'not_found':
    case 'held_out':
      return recordNotFound('scenario');
    case 'quota_exceeded':
      return new ExecutionQuotaExceededError(outcome);
    case 'none_runnable':
      return new NothingToLaunchError(outcome.message);
    case 'changed':
    case 'not_ready':
    case 'starter_not_prepared':
    case 'agent_model_not_offered':
    case 'product_missing':
    case 'vault_not_ready':
    case 'mcp_not_preinstallable':
      return new ConflictError(refusalMessage(outcome));
  }
}

function noSuchExecution() {
  return recordNotFound('execution');
}

/**
 * The 19 Customer API routes. Each is reached by an API key alone, with the permission it names, and limited
 * per key: reads and writes in their own buckets.
 */
export const customerApiRoutes: FastifyPluginAsync<{
  customerApi: CustomerApiService;
}> = (app, { customerApi }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const read = (permission?: Parameters<typeof app.requireApiKey>[0]) => [
    app.requireApiKey(permission),
    app.rateLimit(customerApiReadRateLimit),
  ];
  const write = (permission: Parameters<typeof app.requireApiKey>[0]) => [
    app.requireApiKey(permission),
    app.rateLimit(customerApiWriteRateLimit),
  ];

  typed.get(
    '/v1/workspace',
    {
      preHandler: read(),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerGetWorkspace',
        summary: "Read the API key's workspace, its products and its quota",
        description:
          'Returns the workspace associated with the API key, including its product keys and execution quota.',
        tags: TAGS,
        response: { 200: schemas.customerWorkspaceResponseSchema },
      },
    },
    (request) => customerApi.workspace(apiKeyContextOf(request)),
  );

  typed.get(
    '/v1/models',
    {
      preHandler: read(),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerListModels',
        summary: 'List available agent harnesses and runnable models',
        description:
          'Returns every offered agent harness grouped with its runnable models under `harnesses`, with each pair’s `id` (`agentModelId`).',
        tags: TAGS,
        response: { 200: schemas.customerModelsListResponseSchema },
      },
    },
    (request) => customerApi.listModels(apiKeyContextOf(request)),
  );

  typed.get(
    '/v1/starter-repositories',
    {
      preHandler: read(),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerListStarterRepositories',
        summary: 'List available starter repositories for simulation runs',
        description:
          'Returns starter repositories that can be selected via `starterRepository` when creating standalone scenarios (or `starterRepositoryId` on workflows). For standalone scenarios, use `"auto"` for automatic selection or `"empty"` for an empty directory.',
        tags: TAGS,
        response: { 200: schemas.customerStarterRepositoryListResponseSchema },
      },
    },
    (request) => customerApi.listStarterRepositories(apiKeyContextOf(request)),
  );

  typed.post(
    '/v1/topics',
    {
      preHandler: write('scenarios:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerCreateTopic',
        summary: 'Create a topic to group scenarios',
        description:
          'Creates a reusable topic in the workspace. Use its ID as `topicId` when creating scenarios.',
        tags: TAGS,
        body: schemas.customerTopicCreateRequestSchema,
        response: { 201: schemas.customerTopicSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await customerApi.createTopic(apiKeyContextOf(request), request.body),
        ),
  );

  typed.get(
    '/v1/workflows',
    {
      preHandler: read('workflows:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerListWorkflows',
        summary: "List the workspace's workflows",
        description:
          'Returns a paginated list of workflows with their readiness and visible scenario counts.',
        tags: TAGS,
        querystring: schemas.customerWorkflowListQuerySchema,
        response: { 200: schemas.customerWorkflowListResponseSchema },
      },
    },
    (request) =>
      customerApi.listWorkflows(apiKeyContextOf(request), request.query),
  );

  typed.post(
    '/v1/workflows',
    {
      preHandler: write('workflows:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerCreateWorkflow',
        summary: 'Add a workflow from a job described in one sentence',
        description:
          'Adds a workflow for each selected or inferred surface and indicates which workflows were newly created.',
        tags: TAGS,
        body: schemas.customerWorkflowCreateRequestSchema,
        response: { 201: schemas.customerWorkflowCreateResponseSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await customerApi.createWorkflow(
            apiKeyContextOf(request),
            request.body,
          ),
        ),
  );

  typed.get(
    '/v1/workflows/:workflowId',
    {
      preHandler: read('workflows:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerGetWorkflow',
        summary: 'Read a workflow, its steps and its scenarios',
        description: 'Returns the workflow’s in-use steps and scenarios.',
        tags: TAGS,
        params: schemas.customerWorkflowParamsSchema,
        response: { 200: schemas.customerWorkflowDetailSchema },
      },
    },
    (request) =>
      customerApi.getWorkflow(
        apiKeyContextOf(request),
        request.params.workflowId,
      ),
  );

  typed.get(
    '/v1/scenarios',
    {
      preHandler: read('scenarios:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerListScenarios',
        summary: "List the workspace's scenarios",
        description:
          'Returns visible scenarios with optional filters for workflow, surface, or search text.',
        tags: TAGS,
        querystring: schemas.customerScenarioListQuerySchema,
        response: { 200: schemas.customerScenarioListResponseSchema },
      },
    },
    (request) =>
      customerApi.listScenarios(apiKeyContextOf(request), request.query),
  );

  typed.post(
    '/v1/scenarios',
    {
      preHandler: write('scenarios:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerCreateScenario',
        summary: 'Create a scenario',
        description:
          'Creates a standalone or workflow-linked scenario. A workflow-linked scenario uses its workflow’s surface and starter repository.',
        tags: TAGS,
        body: schemas.customerScenarioCreateRequestSchema,
        response: { 201: schemas.customerScenarioSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await customerApi.createScenario(
            apiKeyContextOf(request),
            request.body,
          ),
        ),
  );

  typed.post(
    '/v1/scenarios/bulk',
    {
      preHandler: write('scenarios:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerBulkCreateScenarios',
        summary: 'Create up to 100 scenarios atomically',
        description:
          'Creates between 1 and 100 scenarios in one atomic transaction. Omitted `productKey` and `topicId` default to the linked workflow’s product (or the workspace primary product) and the General topic. Omitted `kind` is inferred: `head_to_head` when `competitorKey` is set, `named` for workflow scenarios or when `ask` mentions your product, and `not_named` otherwise.',
        tags: TAGS,
        body: schemas.customerScenarioBulkCreateRequestSchema,
        response: { 201: schemas.customerScenarioBulkCreateResponseSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await customerApi.bulkCreateScenarios(
            apiKeyContextOf(request),
            request.body,
          ),
        ),
  );

  typed.post(
    '/v1/scenarios/archive',
    {
      preHandler: write('scenarios:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerArchiveScenarios',
        summary: 'Archive up to 100 scenarios',
        description:
          'Archives the named scenarios while preserving their historical executions and judging results.',
        tags: TAGS,
        body: schemas.customerScenarioArchiveRequestSchema,
        response: { 200: schemas.customerScenarioArchiveResponseSchema },
      },
    },
    (request) =>
      customerApi.archiveScenarios(apiKeyContextOf(request), request.body),
  );

  typed.get(
    '/v1/scenarios/:scenarioId',
    {
      preHandler: read('scenarios:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerGetScenario',
        summary: 'Read a scenario',
        description:
          'Returns the scenario configuration, including its prompt and assigned agent models.',
        tags: TAGS,
        params: schemas.customerScenarioParamsSchema,
        response: { 200: schemas.customerScenarioSchema },
      },
    },
    async (request) => {
      const outcome = await customerApi.getScenario(
        apiKeyContextOf(request),
        request.params.scenarioId,
      );
      if (outcome.kind === 'not_found') throw recordNotFound('scenario');
      return outcome.value;
    },
  );

  typed.patch(
    '/v1/scenarios/:scenarioId',
    {
      preHandler: write('scenarios:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerUpdateScenario',
        summary: 'Update a scenario',
        description:
          'Partially updates a scenario. Changing `ask`, `persona`, or `judgeInstructions` records a new immutable scenario version.',
        tags: TAGS,
        params: schemas.customerScenarioParamsSchema,
        body: schemas.customerScenarioUpdateRequestSchema,
        response: { 200: schemas.customerScenarioSchema },
      },
    },
    async (request) => {
      const outcome = await customerApi.updateScenario(
        apiKeyContextOf(request),
        request.params.scenarioId,
        request.body,
      );
      if (outcome.kind === 'not_found') throw recordNotFound('scenario');
      return outcome.value;
    },
  );

  typed.delete(
    '/v1/scenarios/:scenarioId',
    {
      preHandler: write('scenarios:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerDeleteScenario',
        summary: 'Delete (archive) a scenario and keep its historical runs',
        description:
          'Archives the scenario and keeps its executions and judging results available.',
        tags: TAGS,
        params: schemas.customerScenarioParamsSchema,
        response: { 200: schemas.customerScenarioDeleteResponseSchema },
      },
    },
    async (request) => {
      const outcome = await customerApi.deleteScenario(
        apiKeyContextOf(request),
        request.params.scenarioId,
      );
      if (outcome.kind === 'not_found') throw recordNotFound('scenario');
      return outcome.value;
    },
  );

  typed.post(
    '/v1/executions',
    {
      preHandler: write('executions:write'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerLaunchExecution',
        summary: 'Launch a single execution or a batch',
        description:
          'Send `scenarioId` and `agentModelId` for one execution (`batchId: null`), or `scenarioIds` or `workflowIds` for a batch (UUID `batchId`) with optional `agentModelIds` to run each eligible scenario on every specified model (omit `agentModelIds` to use each scenario’s linked models). For either mode, `mcpSetting` defaults to `"found"` (agent discovery), `"preinstalled"` configures the product’s MCP servers before the run, and reusing the same `Idempotency-Key` replays the original launch for the same request without starting new executions (when the named scenarios are still visible), or returns 409 for a different request.',
        tags: TAGS,
        headers: schemas.customerIdempotencyHeadersSchema,
        body: schemas.customerExecutionLaunchRequestSchema,
        response: {
          201: schemas.customerExecutionLaunchResponseSchema,
          402: schemas.publicErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await customerApi.launch(
        apiKeyContextOf(request),
        request.body,
        request.headers['idempotency-key'],
      );
      if (outcome.kind !== 'launched') throw launchRefusal(outcome);
      return reply.code(201).send(outcome.value);
    },
  );

  typed.get(
    '/v1/executions',
    {
      preHandler: read('executions:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerListExecutions',
        summary: "List the workspace's executions, newest first",
        description:
          'Filter by batch, scenario, workflow, surface, model, status, judging status, or creation time.',
        tags: TAGS,
        querystring: schemas.customerExecutionListQuerySchema,
        response: { 200: schemas.customerExecutionListResponseSchema },
      },
    },
    (request) =>
      customerApi.listExecutions(apiKeyContextOf(request), request.query),
  );

  typed.get(
    '/v1/executions/:executionId',
    {
      preHandler: read('executions:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerGetExecution',
        summary: 'Read an execution and its attempts',
        description:
          'Returns execution status, timing, usage and individual attempts.',
        tags: TAGS,
        params: schemas.customerExecutionParamsSchema,
        response: { 200: schemas.customerExecutionDetailSchema },
      },
    },
    async (request) => {
      const outcome = await customerApi.getExecution(
        apiKeyContextOf(request),
        request.params.executionId,
      );
      if (outcome.kind === 'not_found') throw noSuchExecution();
      return outcome.value;
    },
  );

  typed.get(
    '/v1/executions/:executionId/result',
    {
      preHandler: read('executions:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerGetExecutionResult',
        summary: "Read an execution's outcome and the judge's verdicts",
        description:
          'Returns structured judging results for the selected attempt, or the current attempt when omitted.',
        tags: TAGS,
        params: schemas.customerExecutionParamsSchema,
        querystring: schemas.customerExecutionResultQuerySchema,
        response: { 200: schemas.customerExecutionResultSchema },
      },
    },
    async (request) => {
      const outcome = await customerApi.getExecutionResult(
        apiKeyContextOf(request),
        request.params.executionId,
        request.query,
      );
      if (outcome.kind === 'not_found') throw noSuchExecution();
      return outcome.value;
    },
  );

  typed.get(
    '/v1/executions/:executionId/logs',
    {
      preHandler: read('executions:read'),
      config: customerApiRouteConfig,
      schema: {
        operationId: 'customerGetExecutionLogs',
        summary: "Read an execution's agent transcript",
        description:
          'Returns paginated transcript rows from the live execution or a stored attempt. Use `kinds` to select the row types.',
        tags: TAGS,
        params: schemas.customerExecutionParamsSchema,
        querystring: schemas.customerExecutionLogsQuerySchema,
        response: { 200: schemas.customerExecutionLogsResponseSchema },
      },
    },
    async (request) => {
      const outcome = await customerApi.getExecutionLogs(
        apiKeyContextOf(request),
        request.params.executionId,
        request.query,
      );
      if (outcome.kind === 'not_found') throw noSuchExecution();
      return outcome.value;
    },
  );

  return Promise.resolve();
};
