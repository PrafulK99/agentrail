import { Readable } from 'node:stream';

import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  simulationAgentModelListResponseSchema,
  simulationAttemptListResponseSchema,
  simulationBrowserFileQuerySchema,
  simulationDiffFileQuerySchema,
  simulationDiffResponseSchema,
  simulationNetworkResponseSchema,
  simulationExecutionPageQuerySchema,
  simulationRunSummaryQuerySchema,
  simulationRunSummaryResponseSchema,
  simulationExecutionPageSchema,
  simulationJourneyResponseSchema,
  simulationRecordQuerySchema,
  simulationRunRepositoryListResponseSchema,
  simulationRunAgentModelListResponseSchema,
  simulationRunHeaderSchema,
  simulationRunResultsSchema,
  simulationSessionFileQuerySchema,
} from '@agentrail/contracts';
import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import { NotFoundError } from '../../errors/index.js';
import { organizationContextOf } from '../../plugins/authentication.js';
import type { SimulationCatalogueService } from './catalogue-service.js';
import type { SimulationRunListService } from './run-list-service.js';
import type { SimulationRunSummaryService } from './run-summary-service.js';
import type { RunScope, SimulationRunReadService } from './run-read-service.js';
import { selectedKinds } from './session-rendering.js';
import {
  simulationLiveLogQuerySchema,
  simulationLogsQuerySchema,
  simulationNetworkQuerySchema,
  simulationRunParamsSchema,
  simulationWorkspaceParamsSchema,
} from './schema.js';

export interface SimulationRoutesOptions {
  readonly catalogue: SimulationCatalogueService;
  readonly list: SimulationRunListService;
  readonly summary: SimulationRunSummaryService;
  readonly read: SimulationRunReadService;
}

/**
 * Reading a workspace's runs and the catalogue. HTTP only: bind a schema,
 * call one service function, map the outcome to a status code.
 */
export const simulationRoutes: FastifyPluginAsync<SimulationRoutesOptions> = (
  app,
  { catalogue, list, summary, read },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // The catalogue is platform configuration, identical for every workspace,
  // so any member of any organization may read what can be launched.
  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/results',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunResults',
        summary: 'Read judgments and evidence for a simulation attempt',
        params: simulationRunParamsSchema,
        querystring: simulationRecordQuerySchema,
        response: { 200: simulationRunResultsSchema },
      },
    },
    async (request) => {
      const outcome = await read.results(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      return outcome.value;
    },
  );

  typed.get(
    '/v1/simulation-agent-models',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationAgentModels',
        summary: 'List the agents and models simulations can run',
        response: { 200: simulationAgentModelListResponseSchema },
      },
    },
    () => catalogue.listSelectable(),
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationRuns',
        summary: "List the workspace's simulation runs",
        description:
          'Pass recording=browser to count and page only runs with a browser video. Each item then includes recording.attemptNumber for the latest attempt with a video and recording.durationMs for its end minus its start in milliseconds. Duration is null if either timestamp is missing. Items omit recording when the filter is absent.',
        params: simulationWorkspaceParamsSchema,
        querystring: simulationExecutionPageQuerySchema,
        response: { 200: simulationExecutionPageSchema },
      },
    },
    (request) =>
      list.page(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/summary',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunsSummary',
        summary:
          "Count the workspace's simulation runs and what they spent, in a period",
        params: simulationWorkspaceParamsSchema,
        querystring: simulationRunSummaryQuerySchema,
        response: { 200: simulationRunSummaryResponseSchema },
      },
    },
    (request) =>
      summary.summarize(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/repositories',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationRepositories',
        summary: "List the repositories the workspace's simulation runs used",
        params: simulationWorkspaceParamsSchema,
        response: { 200: simulationRunRepositoryListResponseSchema },
      },
    },
    (request) =>
      list.repositories(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/agent-models',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listWorkspaceSimulationAgentModels',
        summary: 'List the agents and models this workspace can run',
        params: simulationWorkspaceParamsSchema,
        response: { 200: simulationRunAgentModelListResponseSchema },
      },
    },
    (request) =>
      list.agentModels(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/diff',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunDiff',
        summary: 'List the files a simulation run changed',
        params: simulationRunParamsSchema,
        querystring: simulationRecordQuerySchema,
        response: { 200: simulationDiffResponseSchema },
      },
    },
    async (request) => {
      const outcome = await read.diff(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      if (outcome.kind === 'no_record') {
        return { files: [], unavailable: outcome.reason };
      }
      return { files: [...outcome.value] };
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/diff/file',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunDiffFile',
        summary: "Read one changed file's diff",
        params: simulationRunParamsSchema,
        querystring: simulationDiffFileQuerySchema,
      },
    },
    async (request, reply) => {
      const outcome = await read.diffFile(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
        request.query.path,
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      // Reported the way `/stderr` reports a gap, rather than as an empty file.
      if (outcome.kind === 'no_record') {
        return reply.code(200).send({ unavailable: outcome.reason });
      }
      return reply
        .code(200)
        .type('text/plain; charset=utf-8')
        .send(outcome.value);
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/attempts',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationRunAttempts',
        summary: "List a simulation run's attempts",
        params: simulationRunParamsSchema,
        response: { 200: simulationAttemptListResponseSchema },
      },
    },
    async (request) => {
      const outcome = await read.attempts(
        scopeOf(request.params, organizationContextOf(request)),
      );
      if (outcome.kind !== 'read') throw noSuchRun();
      return outcome.value;
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/session-files',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunSessionFile',
        summary: "Download one of a simulation run's agent session files",
        params: simulationRunParamsSchema,
        querystring: simulationSessionFileQuerySchema,
      },
      // Streamed, and a session file has no ceiling on its size, so it is held
      // to progress rather than to the ordinary deadline, as the archive is.
      config: { download: true },
    },
    async (request, reply) => {
      const outcome = await read.sessionFile(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
        request.query.path,
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      // Reported the way `/stderr` reports a gap, rather than as an empty file.
      if (outcome.kind === 'no_record') {
        return reply.code(200).send({ unavailable: outcome.reason });
      }
      return reply
        .code(200)
        .type('text/plain; charset=utf-8')
        .send(Readable.from(outcome.value));
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/browser-files',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunBrowserFile',
        summary:
          "Download one of a simulation run's browser files: its video or a screenshot",
        params: simulationRunParamsSchema,
        querystring: simulationBrowserFileQuerySchema,
      },
      // Streamed, as a session file is: a video has no ceiling on its size.
      config: { download: true },
    },
    async (request, reply) => {
      const outcome = await read.browserFile(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
        request.query.path,
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      // A picture or a video has no place for a sentence, so a file the
      // attempt did not store is a 404 that says why.
      if (outcome.kind === 'no_record') throw new NotFoundError(outcome.reason);
      return reply
        .code(200)
        .type(browserFileType(request.query.path))
        .send(Readable.from(outcome.value));
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRun',
        summary: 'Read a simulation run',
        params: simulationRunParamsSchema,
        response: { 200: simulationRunHeaderSchema },
      },
    },
    async (request) => {
      const outcome = await read.header(
        scopeOf(request.params, organizationContextOf(request)),
      );
      if (outcome.kind !== 'read') throw noSuchRun();
      return outcome.value;
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/logs',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunLogs',
        summary: "Read a simulation run's agent log",
        params: simulationRunParamsSchema,
        querystring: simulationLogsQuerySchema,
      },
    },
    async (request, reply) => {
      const outcome = await read.logs(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
        {
          ...(request.query.fromSeq === undefined
            ? {}
            : { fromSeq: request.query.fromSeq }),
          limit: request.query.limit,
          kinds: selectedKinds(request.query.kinds),
        },
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      // A run with no record is not an error: it is a run that never
      // produced one, and saying which is the whole of .
      if (outcome.kind === 'no_record') {
        return reply.code(200).send({
          rows: [],
          counts: null,
          total: 0,
          nextSeq: null,
          unavailable: outcome.reason,
        });
      }
      return reply.code(200).send(outcome.value);
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/logs/live',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunLiveLog',
        summary: "Read a running simulation's agent log so far",
        params: simulationRunParamsSchema,
        querystring: simulationLiveLogQuerySchema,
      },
    },
    // No response schema, as `/logs` has none: its rows are the renderer's.
    async (request, reply) => {
      const outcome = await read.liveLog(
        scopeOf(request.params, organizationContextOf(request)),
        {
          ...(request.query.fromSeq === undefined
            ? {}
            : { fromSeq: request.query.fromSeq }),
          limit: request.query.limit,
          kinds: selectedKinds(request.query.kinds),
        },
      );
      if (outcome.kind !== 'read') throw noSuchRun();
      return reply.code(200).send(outcome.value);
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/network',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunNetwork',
        summary: "Read a simulation run's network connections and lookups",
        params: simulationRunParamsSchema,
        querystring: simulationNetworkQuerySchema,
        response: { 200: simulationNetworkResponseSchema },
      },
    },
    async (request) => {
      const outcome = await read.network(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
        {
          ...(request.query.fromSeq === undefined
            ? {}
            : { fromSeq: request.query.fromSeq }),
          limit: request.query.limit,
        },
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      // Reported the way `/logs` reports a missing record: an empty list
      // would say the agent connected to nothing.
      if (outcome.kind === 'no_record') {
        return {
          rows: [],
          total: 0 as const,
          nextSeq: null,
          unavailable: outcome.reason,
        };
      }
      return {
        ...outcome.value,
        rows: [...outcome.value.rows],
        damagedLines: [...outcome.value.damagedLines],
      };
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/journey',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunJourney',
        summary:
          "Read a simulation run's journey: its steps grouped into stages",
        params: simulationRunParamsSchema,
        querystring: simulationRecordQuerySchema,
        response: { 200: simulationJourneyResponseSchema },
      },
    },
    async (request) => {
      const outcome = await read.journey(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      // Reported the way `/network` reports a missing record.
      if (outcome.kind === 'no_record') return { unavailable: outcome.reason };
      return outcome.value;
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/stderr',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunStderr',
        summary: "Download a simulation run's error output",
        params: simulationRunParamsSchema,
        querystring: simulationRecordQuerySchema,
      },
      // Streamed, and error output has no ceiling on its size, so it is held
      // to progress rather than to the ordinary deadline, as the archive is.
      config: { download: true },
    },
    async (request, reply) => {
      const outcome = await read.stderr(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      // The runner stores `stderr.log` even when it is empty, so no record of
      // it is a gap, and it is reported the way `/logs` reports one. An empty
      // 200 would read as an agent that printed nothing.
      if (outcome.kind === 'no_record') {
        return reply.code(200).send({ unavailable: outcome.reason });
      }
      // Text, because that is what it is. A byte count and a checksum in its
      // place would leave nothing to diagnose from. Streamed, as the archive
      // is: what an agent writes to its error output has no ceiling.
      return reply
        .code(200)
        .type('text/plain; charset=utf-8')
        .send(Readable.from(outcome.value));
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/files',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationRunFiles',
        summary: 'List the files a simulation run kept',
        params: simulationRunParamsSchema,
        querystring: simulationRecordQuerySchema,
      },
    },
    async (request, reply) => {
      const outcome = await read.files(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      if (outcome.kind === 'no_record') {
        // The run produced no archive, or what it produced is gone. Either
        // way that is a fact about the record, not a failure of this service.
        return reply.code(200).send({
          files: [],
          fileCount: 0,
          linesAdded: null,
          linesRemoved: null,
          unavailable: outcome.reason,
        });
      }
      return reply.code(200).send(outcome.value);
    },
  );

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/:runId/workspace',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationRunWorkspace',
        summary: "Download a simulation run's repository archive",
        params: simulationRunParamsSchema,
        querystring: simulationRecordQuerySchema,
      },
      // An archive holds the repository's whole history, so on an ordinary
      // connection it can take longer than a request is allowed to.
      config: { download: true },
    },
    async (request, reply) => {
      const outcome = await read.archive(
        scopeOf(
          request.params,
          organizationContextOf(request),
          request.query.attempt,
        ),
      );
      if (outcome.kind === 'not_found') throw noSuchRun();
      if (outcome.kind === 'no_record') {
        // The reason says why there is nothing yet, unlike a run that does
        // not exist.
        throw new NotFoundError(outcome.reason);
      }

      // Streamed rather than buffered: an archive has no ceiling on its size,
      // and holding one in memory to hand it over would make a large run the
      // thing that takes the process down.
      return (
        reply
          .code(200)
          .type('application/x-tar')
          .header(
            'content-disposition',
            `attachment; filename="${outcome.value.filename}"`,
          )
          .header('content-length', outcome.value.byteCount)
          // The digest the store verified on the way in, so a caller can check
          // what it received against what was recorded.
          .header('x-argus-sha256', outcome.value.sha256)
          .send(Readable.from(outcome.value.body))
      );
    },
  );

  return Promise.resolve();
};

/** A browser file's type, by its name, as the runner stored it. */
function browserFileType(path: string): string {
  if (path.endsWith('.mp4')) return 'video/mp4';
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.jsonl')) return 'application/x-ndjson';
  return 'application/octet-stream';
}

function scopeOf(
  params: { workspaceId: string; runId: string },
  context: OrganizationAccessContext,
  attempt?: number,
): RunScope {
  return {
    ...context,
    workspaceId: params.workspaceId,
    runId: params.runId,
    ...(attempt === undefined ? {} : { attempt }),
  };
}

/**
 * A run in another workspace and a run that does not exist are the same
 * answer, deliberately: a 404 that distinguishes them tells a caller whether
 * an id is real in a tenant they cannot see.
 */
function noSuchRun(): NotFoundError {
  return new NotFoundError(
    'This run, or the attempt you asked for, does not exist or you do not have access to it.',
  );
}
