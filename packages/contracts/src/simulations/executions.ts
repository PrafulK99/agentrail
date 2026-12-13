import { simulationTestSideSchema } from './tests.js';
import {
  bulkSelectionError,
  bulkSelectionFields,
  hasOneBulkSelection,
} from '../bulk-selection.js';
import { idempotencyKeySchema } from '../auth-tenancy/common.js';
import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  cursorSchema,
  pageNumberQueryShape,
  pageNumberResponseSchema,
  paginatedResponseSchema,
  searchTextSchema,
} from '../auth-tenancy/common.js';
import {
  simulationArtifactKindSchema,
  simulationMcpSettingSchema,
  simulationRunEndingSchema,
  simulationRunStateSchema,
  simulationStageSchema,
} from './closed-values.js';
import {
  simulationAskTypeSchema,
  simulationJudgingConclusionSchema,
  simulationJudgingStatusSchema,
  simulationRunValiditySchema,
} from './judging.js';
import { simulationPersonaViaSchema } from './persona.js';
import { repositoryUrlSchema } from './repository.js';

/**
 * What a person reads and does with runs over HTTP. A run is what the product
 * calls an execution: one prompt, one agent/model, executed once, recorded in
 * full. Everything here is read back from a stored record or row; nothing is
 * interpreted beyond the rendering the API owns.
 */

// -- One run, as a row and as a header ---------------------------------------

/** What the run asked for, and the commit it was frozen at when launched. */
export const simulationRunRepositorySchema = z
  .object({
    url: z.string(),
    revision: z.string(),
    commit: z.string().nullable(),
  })
  .strict()
  .meta({ id: 'SimulationRunRepository' });

export const simulationModelUsageSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    tokensIn: z.string(),
    tokensOut: z.string(),
    cacheReadTokens: z.string(),
    cacheWriteTokens: z.string(),
    reasoningTokens: z.string().nullable(),
    totalTokens: z.string(),
    providerCalls: z.number().int(),
    /** US dollars, as a decimal string, or null when the model had no price. */
    cost: z.string().nullable(),
  })
  .strict()
  .meta({ id: 'SimulationModelUsage' });

export type SimulationModelUsage = z.infer<typeof simulationModelUsageSchema>;

/**
 * What one attempt's model calls spent, as the credential gateway counted
 * them. Each is null when nothing was counted -- never zero -- and the cost is
 * null once any call could not be priced.
 */
export const simulationUsageSchema = z
  .object({
    tokensIn: z.string().nullable(),
    tokensOut: z.string().nullable(),
    cacheReadTokens: z.string().nullable(),
    cacheWriteTokens: z.string().nullable(),
    reasoningTokens: z.string().nullable().optional(),
    totalTokens: z.string().nullable().optional(),
    providerCalls: z.number().int().nullable(),
    /** US dollars, as a decimal string. */
    cost: z.string().nullable(),
    byModel: z.array(simulationModelUsageSchema).optional(),
  })
  .strict()
  .meta({ id: 'SimulationUsage' });

export const RECORDING_SUMMARY_MAX_SEGMENTS = 12;

export const simulationRecordingSummarySchema = z
  .object({
    pageCount: z.number().int().nonnegative(),
    endedOn: z.string().min(1),
    segments: z
      .array(
        z
          .object({
            label: z.string().min(1),
            kind: z.enum(['browser', 'terminal']),
            durationSeconds: z.number().nonnegative(),
            share: z.number().min(0).max(1),
            failed: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(RECORDING_SUMMARY_MAX_SEGMENTS),
  })
  .strict()
  .meta({ id: 'SimulationRecordingSummary' });

export type SimulationRecordingSummary = z.infer<
  typeof simulationRecordingSummarySchema
>;

const listedExecutionFields = {
  recordingSummary: simulationRecordingSummarySchema
    .nullable()
    .optional()
    .describe(
      'Timeline of the recorded attempt, only with recording=browser. Null when no timeline summary is available because it is pending or not applicable to that attempt.',
    ),
  recording: z
    .object({
      attemptNumber: z
        .number()
        .int()
        .positive()
        .describe('Latest attempt with a browser video.'),
      durationMs: z
        .number()
        .nullable()
        .describe(
          'Attempt end minus start in milliseconds, or null if either timestamp is missing.',
        ),
    })
    .strict()
    .optional()
    .describe(
      'Browser recording metadata, returned only with recording=browser.',
    ),
  judgingStatus: simulationJudgingStatusSchema.nullable(),
  runValidity: simulationRunValiditySchema.nullable(),
  askType: simulationAskTypeSchema.nullable(),
  conclusion: simulationJudgingConclusionSchema.nullable(),
  runId: canonicalUuidSchema,
  promptText: z.string(),
  agent: z.string(),
  model: z.string(),
  provider: z.string(),
  repository: simulationRunRepositorySchema.nullable(),
  /** The run's current attempt's, as on its header. */
  usage: simulationUsageSchema,
  /** When it was launched, which is what the list is ordered by. */
  createdAt: canonicalDateTimeSchema,
  /**
   * A recommendation test's run: `a` saw the product as it is, `b` with the
   * change swapped in by the run's proxy. Null for every other run.
   */
  testSide: simulationTestSideSchema.nullable(),
};

/**
 * A run's status, in the words a person reads on its row: still waiting for a
 * runner, running, or how it ended. The database keeps a run's `state` and its
 * `ending` apart; this is the one word the list shows and filters by, and the
 * API maps between the two. `failed` is the agent failing, `timed_out` the
 * time budget running out, `couldnt_start` and `interrupted` something of
 * ours failing before or under the agent, and `cancelled` a test run that
 * never started because its PR check was superseded or its pull request
 * closed.
 */
export const SIMULATION_RUN_STATUSES = [
  'waiting',
  'running',
  'finished',
  'failed',
  'timed_out',
  'couldnt_start',
  'interrupted',
  'cancelled',
] as const;

export const simulationRunStatusSchema = z.enum(SIMULATION_RUN_STATUSES);

/**
 * An execution in a list: the frozen strings, never the catalogue's current
 * ones. Every run but a gate run is listed, whatever its ending. `state`
 * says which times a row has: `startedAt` is when the attempt working on it,
 * or that ended it, was claimed.
 */
export const simulationExecutionSchema = z
  .discriminatedUnion('state', [
    z
      .object({
        ...listedExecutionFields,
        state: z.literal('queued'),
        status: z.literal('waiting'),
      })
      .strict(),
    z
      .object({
        ...listedExecutionFields,
        state: z.literal('running'),
        status: z.literal('running'),
        startedAt: canonicalDateTimeSchema,
      })
      .strict(),
    z
      .object({
        ...listedExecutionFields,
        state: z.literal('ended'),
        status: simulationRunStatusSchema.exclude(['waiting', 'running']),
        /**
         * Null only for a run cancelled before any runner claimed it
         * (`cancelled`): no attempt ever started.
         */
        startedAt: canonicalDateTimeSchema.nullable(),
        endedAt: canonicalDateTimeSchema,
      })
      .strict(),
  ])
  .meta({ id: 'SimulationExecution' });

const executionFilterFields = {
  recording: z
    .literal('browser')
    .optional()
    .describe('Only runs with a browser video, selected before pagination.'),
  agentModelId: canonicalUuidSchema.optional(),
  repository: z.union([z.literal('none'), repositoryUrlSchema]).optional(),
  status: simulationRunStatusSchema.optional(),
  askType: simulationAskTypeSchema.optional(),
  judgingStatus: simulationJudgingStatusSchema.optional(),
};

/**
 * The workspace's executions, every one whatever its ending, newest first, a
 * cursor page at a time: what agents read through `simulations_list_runs`.
 * `repository` is a URL, or `none` for an empty project; `status` is one
 * status.
 */
export const simulationExecutionListQuerySchema = z
  .object({
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    ...executionFilterFields,
    /** Matches the frozen prompt, anywhere in the text. */
    q: searchTextSchema.optional(),
    /**
     * Only runs that count as having run at or after this time. A run still
     * waiting counts from when it was queued; any other counts from when its
     * current attempt started.
     */
    from: canonicalDateTimeSchema.optional(),
    /** Only runs that count as having run before this time. The same instant as `from`. */
    to: canonicalDateTimeSchema.optional(),
  })
  .strict()
  .refine(
    (query) =>
      query.from === undefined ||
      query.to === undefined ||
      Date.parse(query.from) < Date.parse(query.to),
    {
      message: 'The start of the date range must precede its end.',
      path: ['to'],
    },
  )
  .meta({ id: 'SimulationExecutionListQuery' });

export const simulationExecutionListResponseSchema = paginatedResponseSchema(
  simulationExecutionSchema,
  'SimulationExecutionListResponse',
);

/**
 * The same executions as the Executions table pages them: by number, with
 * the filters' total. `q` is text the prompt contains, in any case.
 */
export const simulationExecutionPageQuerySchema = z
  .object({
    ...pageNumberQueryShape,
    ...executionFilterFields,
    q: searchTextSchema.optional(),
    /**
     * Only runs that count as having run at or after this time. A run still
     * waiting counts from when it was queued; any other counts from when its
     * current attempt started.
     */
    from: canonicalDateTimeSchema.optional(),
    /** Only runs that count as having run before this time. */
    to: canonicalDateTimeSchema.optional(),
  })
  .strict()
  .refine(
    (query) =>
      query.from === undefined ||
      query.to === undefined ||
      Date.parse(query.from) < Date.parse(query.to),
    {
      message: 'The start of the date range must precede its end.',
      path: ['to'],
    },
  )
  .meta({ id: 'SimulationExecutionPageQuery' });

export const simulationExecutionPageSchema = pageNumberResponseSchema(
  simulationExecutionSchema,
  'SimulationExecutionPage',
);

/** The repositories the workspace's executions started from. */
export const simulationRunRepositoryListResponseSchema = z
  .object({ items: z.array(z.string()) })
  .strict()
  .meta({ id: 'SimulationRunRepositoryListResponse' });

/**
 * The agent/models the workspace's executions ran on, named as each run
 * froze them. `id` is the catalogue row the list filters by, which a retired
 * pair keeps.
 */
export const simulationRunAgentModelListResponseSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: canonicalUuidSchema,
          agent: z.string(),
          model: z.string(),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'SimulationRunAgentModelListResponse' });

const stageEntrySchema = z
  .object({ stage: simulationStageSchema, enteredAt: canonicalDateTimeSchema })
  .strict();

/**
 * Three independent states, reported separately. Execution is how the run
 * ended; evidence is whether the record is whole; the legacy evaluation field
 * points callers to the attempt-scoped Results read.
 */
export const simulationRunHeaderSchema = z
  .object({
    runId: canonicalUuidSchema,
    agentModelId: canonicalUuidSchema,
    /** Null for a run without a scenario or whose scenario was deleted. */
    scenarioId: canonicalUuidSchema.nullable(),
    promptText: z.string(),
    agent: z.string(),
    agentImageDigest: z.string(),
    /** What the agent said it was, which can differ from what was requested. */
    agentReportedVersion: z.string().nullable(),
    provider: z.string(),
    model: z.string(),
    repository: simulationRunRepositorySchema.nullable(),
    timeBudgetSeconds: z.number().int(),
    /** As on a listed run: a test run's side, null for every other run. */
    testSide: simulationTestSideSchema.nullable(),
    execution: z
      .object({
        state: simulationRunStateSchema,
        ending: simulationRunEndingSchema.nullable(),
        cause: z.string().nullable(),
        endedAt: canonicalDateTimeSchema.nullable(),
        attempt: z.number().int().nullable(),
        startedAt: canonicalDateTimeSchema.nullable(),
        stages: z.array(stageEntrySchema),
      })
      .strict(),
    /** Null while the current attempt is still running. */
    evidence: z
      .object({
        complete: z.boolean().nullable(),
        note: z.string().nullable(),
        files: z.array(
          z
            .object({
              kind: simulationArtifactKindSchema,
              storageKey: z.string(),
              byteCount: z.string(),
              sha256: z.string(),
            })
            .strict(),
        ),
      })
      .strict()
      .nullable(),
    evaluation: z
      .object({ state: z.literal('not_available'), reason: z.string() })
      .strict(),
    /** The run's current attempt's: the one this header describes. */
    usage: simulationUsageSchema,
    createdAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'SimulationRunHeader' });

/** Every attempt of a run, oldest first: a retry never replaces the first. */
export const simulationAttemptListResponseSchema = z
  .object({
    attempts: z.array(
      z
        .object({
          attempt: z.number().int().min(1),
          startedAt: canonicalDateTimeSchema,
          endedAt: canonicalDateTimeSchema.nullable(),
          ending: simulationRunEndingSchema.nullable(),
          cause: z.string().nullable(),
          /**
           * The commit it started from, as its runner reported it; null for an
           * empty project or an attempt that never reported.
           */
          repositoryCommit: z.string().nullable(),
          usage: simulationUsageSchema,
          /** Null while the attempt is still running. */
          evidence: z
            .object({ complete: z.boolean(), note: z.string().nullable() })
            .strict()
            .nullable(),
          stages: z.array(stageEntrySchema),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'SimulationAttemptListResponse' });

// -- The record, rendered ------------------------------------------------------

/**
 * The rendered vocabulary. `pkg` is reported in the counts as unavailable,
 * never as a row kind. Network activity is not a log kind: it is read through
 * `/network`. A call is `web` when it searched the web or fetched a page
 * (a shell command that only reads a page with one `curl` or `wget` GET too),
 * `browser` when it drove
 * the run's browser, `mcp` when it called one of the product's MCP servers,
 * `cli` when a shell command installed packages, made a network call or ran
 * a package's command line through a package runner (`npx`), and `tools`
 * otherwise.
 */
export const SIMULATION_RENDERED_KINDS = [
  'msg',
  'user',
  'think',
  'tools',
  'web',
  'browser',
  'mcp',
  'cli',
  'usage',
  'meta',
] as const;

export const simulationRenderedKindSchema = z.enum(SIMULATION_RENDERED_KINDS);

/**
 * The `tool` a web call carries, whatever the agent named it: a search of the
 * web, or a page it fetched. The renderers write these, and web activity is
 * picked out of the log by them.
 */
export const SIMULATION_WEB_TOOLS = {
  search: 'search',
  fetch: 'fetch',
} as const;

/**
 * The largest attempt number: the database column's own maximum. A larger
 * number names no attempt, and is refused as such instead of reaching the
 * query.
 */
export const SIMULATION_ATTEMPT_MAX = 2_147_483_647;

/** Which attempt's record to read. Absent: the run's current attempt. */
export const simulationRecordQuerySchema = z
  .object({
    attempt: z.coerce
      .number()
      .int()
      .min(1)
      .max(SIMULATION_ATTEMPT_MAX)
      .optional(),
  })
  .strict();

/**
 * What a row shows, read out of the agent's own event so a reader never needs
 * its format: what the agent wrote, text in a user-role message, its
 * reasoning, a tool it called, what a call gave back, an error it reported, or
 * a bookkeeping event named by what it was. `callId` is the agent's own id,
 * which pairs a call with its output.
 */
export const simulationRowContentSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('message'), text: z.string() }).strict(),
    z.object({ type: z.literal('user'), text: z.string() }).strict(),
    /** Empty when the provider withheld the text, as Claude's does. */
    z.object({ type: z.literal('thinking'), text: z.string() }).strict(),
    z
      .object({
        type: z.literal('call'),
        callId: z.string().optional(),
        tool: z.string(),
        /**
         * What the call is about, on one line: the command, query, URL, path
         * or pattern when the tool has one, and otherwise all it was given.
         */
        input: z.string(),
        /**
         * All the tool was given, as the agent wrote it, when `input` shows
         * only part of it.
         */
        fullInput: z.string().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal('output'),
        callId: z.string().optional(),
        text: z.string(),
        failed: z.boolean(),
        /**
         * Where the whole output is when the agent kept it out of its stream:
         * a path under the attempt's stored session files.
         */
        storedResult: z.string().optional(),
      })
      .strict(),
    z.object({ type: z.literal('error'), text: z.string() }).strict(),
    z.object({ type: z.literal('event'), text: z.string() }).strict(),
    /**
     * The run's default persona at one of the agent's questions: what the
     * agent asked, and the persona's reply, `null` when it judged the agent
     * was not waiting on it, or why it could not answer.
     */
    z
      .object({
        type: z.literal('persona'),
        via: simulationPersonaViaSchema,
        asked: z.string(),
        reply: z.string().nullable(),
        failed: z.string().optional(),
      })
      .strict(),
  ])
  .meta({ id: 'SimulationRowContent' });

export const simulationRenderedRowSchema = z
  .object({
    /** The stored line's own position. Permanent, and never renumbered. */
    seq: z.number().int(),
    at: z.string(),
    kind: simulationRenderedKindSchema,
    /** One entry for each block the line held; most lines hold one. */
    content: z.array(simulationRowContentSchema),
  })
  .strict()
  .meta({ id: 'SimulationRenderedRow' });

const kindCountSchema = z
  .object({
    kind: z.string(),
    count: z.number().int().nullable(),
    inFocus: z.boolean(),
    unavailable: z.string().optional(),
  })
  .strict();

export const simulationSessionCountsSchema = z
  .object({
    kinds: z.array(kindCountSchema),
    focus: z.number().int(),
    all: z.number().int(),
  })
  .strict()
  .meta({ id: 'SimulationSessionCounts' });

/**
 * A running run's log so far, from the files the runner keeps while the agent
 * works. `status` is the run's, in the words its row uses: rows come only
 * while it is `running`; once it has ended its log is read from `/logs`.
 * There are no counts: they would cover only the lines read.
 */
export const simulationLiveLogResponseSchema = z
  .object({
    status: simulationRunStatusSchema,
    /** The attempt the rows belong to; null before any was claimed. */
    attempt: z.number().int().nullable(),
    rows: z.array(simulationRenderedRowSchema),
    nextSeq: z.number().int().nullable(),
  })
  .strict()
  .meta({ id: 'SimulationLiveLogResponse' });

/** A page of rows, or the reason there is no record to page through. */
export const simulationLogsResponseSchema = z
  .union([
    z
      .object({
        rows: z.array(simulationRenderedRowSchema),
        counts: simulationSessionCountsSchema,
        total: z.number().int(),
        nextSeq: z.number().int().nullable(),
        damagedLines: z.array(z.number().int()),
      })
      .strict(),
    z
      .object({
        rows: z.array(simulationRenderedRowSchema).max(0),
        counts: z.null(),
        total: z.literal(0),
        nextSeq: z.null(),
        unavailable: z.string(),
      })
      .strict(),
  ])
  .meta({ id: 'SimulationLogsResponse' });

/**
 * When a network row's request, connection or lookup began, against the
 * agent's run: before the agent's container started (the seeds and the
 * sign-in), while it ran, or from the state reads on.
 */
export const simulationNetworkPhaseSchema = z.enum(['setup', 'agent', 'after']);

/**
 * What every row of an attempt's network record carries: the record's own
 * line number, when the line was written, its phase, and when what it
 * describes began (a line is written when its exchange or connection ends).
 */
const networkRowFields = {
  seq: z.number().int(),
  at: z.string(),
  phase: simulationNetworkPhaseSchema,
  startedAt: z.string(),
};

/**
 * One HTTP exchange the proxy read: a decrypted HTTPS request, or plain
 * HTTP. Its headers and bodies are in the record and not in the row.
 */
const simulationNetworkExchangeSchema = z
  .object({
    ...networkRowFields,
    type: z.literal('exchange'),
    method: z.string(),
    /**
     * As the program sent it, without its query or fragment: a test key
     * appears as its placeholder. Requests to Argus's own services are not
     * rows.
     */
    url: z.string(),
    /** The response's status, when one came back. */
    status: z.number().int().optional(),
    /** Why no response came back, in the proxy's words. */
    error: z.string().optional(),
    ms: z.number().int(),
    /**
     * Bytes of the request's body and of the response's, as stored in the
     * record (headers not counted; a body kept as base64 by its decoded size).
     */
    sent: z.number().int(),
    received: z.number().int(),
    decrypted: z.boolean(),
    /** Whether the proxy put the test key in place of its placeholder. */
    keyPlaced: z.boolean(),
  })
  .strict();

/** One TCP connection that was not HTTP, such as SSH or a database client. */
const simulationNetworkTcpSchema = z
  .object({
    ...networkRowFields,
    type: z.literal('tcp'),
    /** The port connected to. The address is never sent: it says nothing a reader acts on and exposes infrastructure. */
    port: z.number().int().positive(),
    /** Bytes the program sent, and bytes it received. */
    sent: z.number().int(),
    received: z.number().int(),
    error: z.string().optional(),
  })
  .strict();

/**
 * One TLS connection passed through undecrypted, because an earlier one to
 * the same server name refused the run's certificate.
 */
const simulationNetworkPassthroughSchema = z
  .object({
    ...networkRowFields,
    type: z.literal('passthrough'),
    /** The TLS server name; absent when the program sent none. */
    serverName: z.string().optional(),
    why: z.string(),
  })
  .strict();

/**
 * One TLS handshake that did not complete: refused, when the program
 * rejected the run's certificate (its server name is passed through from
 * then on), or abandoned, when it only hung up mid-handshake.
 */
const simulationNetworkTlsSchema = z
  .object({
    ...networkRowFields,
    type: z.enum(['tls_refused', 'tls_abandoned']),
    serverName: z.string().optional(),
    /** The handshake's error, in the proxy's words. */
    why: z.string(),
  })
  .strict();

export const simulationNetworkRowSchema = z
  .discriminatedUnion('type', [
    simulationNetworkExchangeSchema,
    simulationNetworkTcpSchema,
    simulationNetworkPassthroughSchema,
    simulationNetworkTlsSchema,
  ])
  .meta({ id: 'SimulationNetworkRow' });

/**
 * A page of an attempt's network record, or the reason there is none. `seq`
 * is the record's own line number, permanent like the log's.
 */
export const simulationNetworkResponseSchema = z
  .union([
    z
      .object({
        rows: z.array(simulationNetworkRowSchema),
        total: z.number().int(),
        nextSeq: z.number().int().nullable(),
        /** What the record holds and what it leaves out. */
        recorded: z.string(),
        damagedLines: z.array(z.number().int()),
      })
      .strict(),
    z
      .object({
        rows: z.array(simulationNetworkRowSchema).max(0),
        total: z.literal(0),
        nextSeq: z.null(),
        unavailable: z.string(),
      })
      .strict(),
  ])
  .meta({ id: 'SimulationNetworkResponse' });

export const simulationFilesResponseSchema = z
  .object({
    files: z.array(
      z
        .object({
          path: z.string(),
          byteCount: z.number().int(),
          lineCount: z.number().int().nullable(),
          status: z.enum(['added', 'undetermined']),
          linkTarget: z.string().optional(),
        })
        .strict(),
    ),
    fileCount: z.number().int(),
    linesAdded: z.number().int().nullable(),
    linesRemoved: z.number().int().nullable(),
    undeterminedReason: z.string().optional(),
    unavailable: z.string().optional(),
  })
  .strict()
  .meta({ id: 'SimulationFilesResponse' });

/**
 * The agent's changes against the code it was given, one entry per file, as
 * git printed them. `unavailable` says why an attempt has none. A file's part
 * of the patch is read on its own (`simulationDiffFileQuerySchema`), because a
 * patch has no ceiling on its size and one response holding all of it would.
 */
export const simulationDiffResponseSchema = z
  .object({
    files: z.array(
      z
        .object({
          path: z.string(),
          /** Where a renamed file was before. */
          previousPath: z.string().optional(),
          status: z.enum(['added', 'modified', 'deleted', 'renamed']),
          /** Git printed the bytes rather than lines, so none are counted. */
          binary: z.boolean(),
          linesAdded: z.number().int(),
          linesRemoved: z.number().int(),
        })
        .strict(),
    ),
    unavailable: z.string().optional(),
  })
  .strict()
  .meta({ id: 'SimulationDiffResponse' });

/** One file's part of an attempt's patch, by the path the list names. */
export const simulationDiffFileQuerySchema = z
  .object({
    path: z.string().min(1).max(4096),
    attempt: z.coerce
      .number()
      .int()
      .min(1)
      .max(SIMULATION_ATTEMPT_MAX)
      .optional(),
  })
  .strict();

/** One stored session file, by its path under `session/`. */
export const simulationSessionFileQuerySchema = z
  .object({
    path: z.string().min(1).max(1024),
    attempt: z.coerce
      .number()
      .int()
      .min(1)
      .max(SIMULATION_ATTEMPT_MAX)
      .optional(),
  })
  .strict();

/** One file of an attempt's browser part, by its path under `browser/`. */
export const simulationBrowserFileQuerySchema =
  simulationSessionFileQuerySchema;

export type SimulationRunStatus = z.infer<typeof simulationRunStatusSchema>;
export type SimulationExecution = z.infer<typeof simulationExecutionSchema>;
export type SimulationExecutionListQuery = z.infer<
  typeof simulationExecutionListQuerySchema
>;
export type SimulationExecutionPageQuery = z.infer<
  typeof simulationExecutionPageQuerySchema
>;
export type SimulationExecutionPage = z.infer<
  typeof simulationExecutionPageSchema
>;
export type SimulationExecutionListResponse = z.infer<
  typeof simulationExecutionListResponseSchema
>;
export type SimulationRunRepositoryListResponse = z.infer<
  typeof simulationRunRepositoryListResponseSchema
>;
export type SimulationRunAgentModelListResponse = z.infer<
  typeof simulationRunAgentModelListResponseSchema
>;
export type SimulationRunHeader = z.infer<typeof simulationRunHeaderSchema>;
export type SimulationUsage = z.infer<typeof simulationUsageSchema>;
export type SimulationAttemptListResponse = z.infer<
  typeof simulationAttemptListResponseSchema
>;
export type SimulationRenderedKind = z.infer<
  typeof simulationRenderedKindSchema
>;
export type SimulationRowContent = z.infer<typeof simulationRowContentSchema>;
export type SimulationNetworkRow = z.infer<typeof simulationNetworkRowSchema>;
export type SimulationNetworkPhase = z.infer<
  typeof simulationNetworkPhaseSchema
>;
export type SimulationNetworkResponse = z.infer<
  typeof simulationNetworkResponseSchema
>;
export type SimulationRenderedRow = z.infer<typeof simulationRenderedRowSchema>;
export type SimulationSessionCounts = z.infer<
  typeof simulationSessionCountsSchema
>;
export type SimulationLiveLogResponse = z.infer<
  typeof simulationLiveLogResponseSchema
>;
export type SimulationLogsResponse = z.infer<
  typeof simulationLogsResponseSchema
>;
export type SimulationFilesResponse = z.infer<
  typeof simulationFilesResponseSchema
>;
export type SimulationDiffResponse = z.infer<
  typeof simulationDiffResponseSchema
>;

// -- Running one scenario now --------------------------------------------------

/**
 * Run one scenario now: exactly one
 * run, on the agent model named, which must be one the scenario runs on.
 * `mcpSetting` is `found` unless the request asks for the product's MCP
 * servers to be `preinstalled` in the agent's configuration.
 */
export const simulationScenarioRunRequestSchema = z
  .object({
    agentModelId: canonicalUuidSchema,
    mcpSetting: simulationMcpSettingSchema.default('found'),
  })
  .strict()
  .meta({ id: 'SimulationScenarioRunRequest' });

/** The run started, with its agent and model, as the run list names them. */
export const simulationScenarioRunResponseSchema = z
  .object({
    runs: z.array(
      z
        .object({
          id: canonicalUuidSchema,
          agentModelId: canonicalUuidSchema,
          agent: z.string(),
          model: z.string(),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'SimulationScenarioRunResponse' });

export type SimulationScenarioRunRequest = z.infer<
  typeof simulationScenarioRunRequestSchema
>;
export type SimulationScenarioRunResponse = z.infer<
  typeof simulationScenarioRunResponseSchema
>;

export const simulationBulkRunRequestSchema = z
  .strictObject({
    ...bulkSelectionFields,
    agentModelIds: z
      .array(canonicalUuidSchema)
      .min(1)
      .max(20)
      .overwrite((ids) => [...new Set(ids)])
      .optional(),
    mcpSetting: simulationMcpSettingSchema.default('found'),
  })
  .refine(hasOneBulkSelection, bulkSelectionError);

export const simulationBulkRunHeadersSchema = z.object({
  'idempotency-key': idempotencyKeySchema,
});

export const simulationBulkRunResponseSchema = z.strictObject({
  batchId: canonicalUuidSchema.optional(),
  runs: simulationScenarioRunResponseSchema.shape.runs,
  skipped: z.array(
    z.strictObject({
      scenarioId: canonicalUuidSchema,
      reason: z.string(),
    }),
  ),
});

export type SimulationBulkRunRequest = z.infer<
  typeof simulationBulkRunRequestSchema
>;
export type SimulationBulkRunResponse = z.infer<
  typeof simulationBulkRunResponseSchema
>;
