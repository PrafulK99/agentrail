import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  cursorSchema,
  listSearchSchema,
  paginatedResponseSchema,
} from './auth-tenancy/common.js';
import { simulationFailureKindSchema } from './simulations/closed-values.js';

/**
 * Journey alerts: where agents in
 * a workspace's real traffic start one of its jobs and stop before finishing
 * it, and where they stop outside any job. Every count is a count of
 * journeys, each one agent's attempt.
 */

/** The periods the Alerts page reads, each against the period before it. */
export const JOURNEY_ALERT_PERIODS = ['24h', '7d', '30d'] as const;
export const journeyAlertPeriodSchema = z
  .enum(JOURNEY_ALERT_PERIODS)
  .meta({ id: 'JourneyAlertPeriod' });
export type JourneyAlertPeriod = z.infer<typeof journeyAlertPeriodSchema>;
/** The Alerts page's period when none is picked; the badge counts within it. */
export const DEFAULT_JOURNEY_ALERT_PERIOD: JourneyAlertPeriod = '7d';

/**
 * The surface word of an outside-known-jobs group, from the failed call
 * itself: the API, the MCP server, or docs and website. `web_app` is never
 * produced by the matcher; the database enum keeps it.
 */
export const JOURNEY_ALERT_ENTRY_SURFACES = [
  'api',
  'mcp',
  'web_app',
  'docs',
] as const;
export const journeyAlertEntrySurfaceSchema = z
  .enum(JOURNEY_ALERT_ENTRY_SURFACES)
  .meta({ id: 'JourneyAlertEntrySurface' });

/**
 * How agents stopped at a job's step: refused there, did not continue after
 * it, or waiting on sign-in there (a 401: correct behaviour, never alerted,
 * never in the stopped count).
 */
export const JOURNEY_ALERT_LINE_KINDS = [
  'refused',
  'did_not_continue',
  'waiting_on_sign_in',
] as const;
export const journeyAlertLineKindSchema = z
  .enum(JOURNEY_ALERT_LINE_KINDS)
  .meta({ id: 'JourneyAlertLineKind' });
export type JourneyAlertLineKind = z.infer<typeof journeyAlertLineKindSchema>;

export const JOURNEY_ALERT_REPLAY_STATES = [
  'not_possible',
  'running',
  'explained',
  'not_reproduced',
] as const;
/** Why no replay runs: no job covers the stop, the agent cannot run in simulations, or the journey recorded no model. */
export const JOURNEY_ALERT_REPLAY_REASONS = [
  'no_job',
  'agent_not_runnable',
  'model_not_recorded',
] as const;

/**
 * Why agents stop here, from the judged replay runs (stored in
 * `journey_alert_stops.replay_explanation`): where each run that stopped
 * stopped, its judged failure kind and the agent's own words at that step.
 * `stopped` is empty when every run finished the job (`not_reproduced`).
 */
export const journeyAlertReplayExplanationSchema = z
  .object({
    /** Every replay run, each judged. */
    runIds: z.array(canonicalUuidSchema).min(1),
    stopped: z.array(
      z
        .object({
          runId: canonicalUuidSchema,
          /** The workflow step the run stopped at; null when it matched none. */
          stepKey: z.string().nullable(),
          stepTitle: z.string().nullable(),
          failureKind: simulationFailureKindSchema.nullable(),
          /** The agent's own words at that step, where judging quoted them. */
          quote: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'JourneyAlertReplayExplanation' });
export type JourneyAlertReplayExplanation = z.infer<
  typeof journeyAlertReplayExplanationSchema
>;

/** A stop's replay, once decided; null on the stop until then. */
export const journeyAlertReplaySchema = z
  .object({
    state: z.enum(JOURNEY_ALERT_REPLAY_STATES),
    reason: z.enum(JOURNEY_ALERT_REPLAY_REASONS).nullable(),
    /** Set once every replay run is judged. */
    explanation: journeyAlertReplayExplanationSchema.nullable(),
  })
  .strict()
  .meta({ id: 'JourneyAlertReplay' });

const count = z.number().int().min(0);

/**
 * What the product answered where the agents were refused: an HTTP status
 * (`422`), `mcp_tool_error`, `jsonrpc_error`, or, where production tracking
 * decided, `failed` (refused) or `unknown` (did not continue).
 */
export const journeyAlertAnswerSchema = z
  .object({ answer: z.string(), count })
  .strict()
  .meta({ id: 'JourneyAlertAnswer' });

/** One agent and model among the journeys; null where the journey named none. */
export const journeyAlertAgentSchema = z
  .object({
    name: z.string().nullable(),
    model: z.string().nullable(),
    count,
  })
  .strict()
  .meta({ id: 'JourneyAlertAgent' });

/**
 * One agent and model among a job's journeys in the period: how many counted
 * in the job, finished it, stopped in it (refused or did not continue) and
 * are waiting on sign-in in it. `counted` is the other three summed.
 */
export const journeyAlertJobAgentSchema = z
  .object({
    name: z.string().nullable(),
    model: z.string().nullable(),
    counted: count,
    finished: count,
    stopped: count,
    waitingOnSignIn: count,
  })
  .strict()
  .meta({ id: 'JourneyAlertJobAgent' });

/** Journeys whose every step was proven, and those with any inferred or ambiguous step. */
const evidence = { proven: count, inferred: count };

const dayCountSchema = z.object({ day: z.iso.date(), stopped: count }).strict();

/** One way agents stopped at a step: one stop, with its numbers. */
export const journeyAlertLineSchema = z
  .object({
    kind: journeyAlertLineKindSchema,
    stopped: count,
    previousStopped: count,
    /**
     * A refused line's answers; a did-not-continue line's are only the
     * journeys production tracking saw go quiet (`unknown`), the rest made
     * no further request; empty for waiting on sign-in.
     */
    answers: z.array(journeyAlertAnswerSchema),
    agents: z.array(journeyAlertAgentSchema),
    ...evidence,
    stopId: canonicalUuidSchema,
    firstSeenAt: canonicalDateTimeSchema,
    replay: journeyAlertReplaySchema.nullable(),
  })
  .strict()
  .meta({ id: 'JourneyAlertLine' });

export const journeyAlertJobStepSchema = z
  .object({
    /** The workflow step's key. */
    key: z.string(),
    /**
     * The step's title in the job's ready version, or for a step no longer in
     * it, in the latest version agents were counted against; null when no
     * stored version names it.
     */
    title: z.string().nullable(),
    /** Whether the job's ready version has this step. */
    inJob: z.boolean(),
    /** Refused, did not continue, then waiting on sign-in: each where agents ever stopped that way here. */
    lines: z.array(journeyAlertLineSchema),
  })
  .strict()
  .meta({ id: 'JourneyAlertJobStep' });

const jobCounts = {
  counted: count,
  finished: count,
  /** Refused or did not continue; waiting on sign-in is not stopped. */
  stopped: count,
  waitingOnSignIn: count,
};

export const journeyAlertJobSchema = z
  .object({
    workflowId: canonicalUuidSchema,
    title: z.string(),
    ...jobCounts,
    previous: z.object(jobCounts).strict(),
    /** Over every journey counted in the job in the period, finished or not. */
    ...evidence,
    /** Which agents counted in the job, the most counted first. */
    agents: z.array(journeyAlertJobAgentSchema),
    /** The ready version's steps in order, then any step agents stopped at that it no longer has. */
    steps: z.array(journeyAlertJobStepSchema),
    /** Journeys per UTC day of the period, per step and line. */
    perDay: z.array(
      z
        .object({
          day: z.iso.date(),
          stepKey: z.string(),
          kind: journeyAlertLineKindSchema,
          stopped: count,
        })
        .strict(),
    ),
  })
  .strict()
  .meta({ id: 'JourneyAlertJob' });

/** A group of drops outside known jobs: the failed call's host and the answer it got. */
export const journeyAlertOutsideStopSchema = z
  .object({
    stopId: canonicalUuidSchema,
    surface: journeyAlertEntrySurfaceSchema,
    /** The failed call's host, lowercased: `api.mailer.example`. */
    host: z.string(),
    /** What it answered: `404`, `mcp_tool_error` or `jsonrpc_error`. */
    answer: z.string(),
    stopped: count,
    previousStopped: count,
    agents: z.array(journeyAlertAgentSchema),
    ...evidence,
    perDay: z.array(dayCountSchema),
    firstSeenAt: canonicalDateTimeSchema,
    replay: journeyAlertReplaySchema.nullable(),
  })
  .strict()
  .meta({ id: 'JourneyAlertOutsideStop' });

export const journeyAlertsQuerySchema = z
  .object({
    period: journeyAlertPeriodSchema.default(DEFAULT_JOURNEY_ALERT_PERIOD),
  })
  .strict()
  .meta({ id: 'JourneyAlertsQuery' });
export type JourneyAlertsQuery = z.infer<typeof journeyAlertsQuerySchema>;

export const JOURNEY_ALERT_STOP_STATES = ['open', 'resolved'] as const;
export const journeyAlertStopStateSchema = z
  .enum(JOURNEY_ALERT_STOP_STATES)
  .meta({ id: 'JourneyAlertStopState' });
export type JourneyAlertStopState = z.infer<typeof journeyAlertStopStateSchema>;

export const journeyAlertStateRequestSchema = z
  .object({
    state: journeyAlertStopStateSchema,
  })
  .strict()
  .meta({ id: 'JourneyAlertStateRequest' });

export const journeyAlertStopStatusSchema = journeyAlertStateRequestSchema
  .extend({
    muted: z.boolean(),
  })
  .meta({ id: 'JourneyAlertStopStatus' });
export type JourneyAlertStopStatus = z.infer<
  typeof journeyAlertStopStatusSchema
>;

const alertTabSchema = z.enum(['open', 'resolved', 'muted']);
const alertKindSchema = z.enum(['job', 'outside']);

export const journeyAlertsReadQuerySchema = journeyAlertsQuerySchema
  .extend({
    view: z
      .literal('table')
      .optional()
      .describe('Opt in to the alert table response'),
    tab: alertTabSchema
      .optional()
      .describe('Table view only. Defaults to open.'),
    kind: alertKindSchema
      .optional()
      .describe('Table view only. Filter by kind.'),
    q: listSearchSchema
      .optional()
      .describe('Table view only. Search the visible alert text.'),
  })
  .refine(
    ({ view, tab, kind, q }) =>
      view === 'table' ||
      (tab === undefined && kind === undefined && q === undefined),
    { message: 'tab, kind and q require view=table' },
  )
  .meta({ id: 'JourneyAlertsReadQuery' });
export type JourneyAlertsReadQuery = z.infer<
  typeof journeyAlertsReadQuerySchema
>;

export const journeyAlertStopReadQuerySchema = journeyAlertsQuerySchema
  .extend({
    view: z.literal('table').optional(),
  })
  .meta({ id: 'JourneyAlertStopReadQuery' });
export type JourneyAlertStopReadQuery = z.infer<
  typeof journeyAlertStopReadQuerySchema
>;

export const journeyAlertsResponseSchema = z
  .object({
    period: journeyAlertPeriodSchema,
    /** The jobs, those with the most stopped journeys first. */
    jobs: z.array(journeyAlertJobSchema),
    /** Stops outside known jobs, the most stopped first. Only stops with journeys in either period. */
    outside: z.array(journeyAlertOutsideStopSchema),
    /** Scanner and probe journeys in the period: counted, never stops. */
    probes: count,
    /** The navigation badge: open alerts stored since this member last opened Alerts that the default period's Open tab lists, sign-in stops left out. */
    newStops: count,
    /** Whether the workspace has any stored alert stop across all time, independent of the chosen period. */
    hasAnyStops: z.boolean(),
    /** How long a journey stays quiet before the linker settles it and alerts evaluate it, in minutes. */
    settlementWindowMinutes: z.number().int().min(1),
  })
  .strict()
  .meta({ id: 'JourneyAlertsResponse' });
export type JourneyAlertsResponse = z.infer<typeof journeyAlertsResponseSchema>;

const alertNumberSchema = z.number().int().positive();

export const journeyAlertTableRowSchema = journeyAlertStopStatusSchema
  .extend({
    stopId: canonicalUuidSchema,
    number: alertNumberSchema,
    kind: alertKindSchema,
    category: z.enum([...JOURNEY_ALERT_LINE_KINDS, 'outside']),
    title: z.string(),
    reason: z.string(),
    surface: journeyAlertEntrySurfaceSchema.nullable(),
    host: z.string().nullable(),
    stopped: count,
    previousStopped: count,
    agents: count,
    firstSeenAt: canonicalDateTimeSchema,
  })
  .meta({ id: 'JourneyAlertTableRow' });
export type JourneyAlertTableRow = z.infer<typeof journeyAlertTableRowSchema>;

export const journeyAlertsTableResponseSchema = journeyAlertsResponseSchema
  .extend({
    alerts: z.array(journeyAlertTableRowSchema),
    counts: z.object({ open: count, resolved: count, muted: count }).strict(),
    kindCounts: z.object({ job: count, outside: count }).strict(),
  })
  .meta({ id: 'JourneyAlertsTableResponse' });
export type JourneyAlertsTableResponse = z.infer<
  typeof journeyAlertsTableResponseSchema
>;

export const journeyAlertsReadResponseSchema = z.union([
  journeyAlertsTableResponseSchema,
  journeyAlertsResponseSchema,
]);

/** The sidebar navigation badge count, read without aggregating a full period. */
export const journeyAlertsBadgeResponseSchema = z
  .object({
    newStops: count,
  })
  .strict()
  .meta({ id: 'JourneyAlertsBadgeResponse' });
export type JourneyAlertsBadgeResponse = z.infer<
  typeof journeyAlertsBadgeResponseSchema
>;
export type JourneyAlertJob = z.infer<typeof journeyAlertJobSchema>;
export type JourneyAlertJobStep = z.infer<typeof journeyAlertJobStepSchema>;
export type JourneyAlertLine = z.infer<typeof journeyAlertLineSchema>;
export type JourneyAlertOutsideStop = z.infer<
  typeof journeyAlertOutsideStopSchema
>;
export type JourneyAlertAgent = z.infer<typeof journeyAlertAgentSchema>;
export type JourneyAlertJobAgent = z.infer<typeof journeyAlertJobAgentSchema>;
export type JourneyAlertAnswer = z.infer<typeof journeyAlertAnswerSchema>;
export type JourneyAlertReplay = z.infer<typeof journeyAlertReplaySchema>;

export const journeyAlertStopParamsSchema = z
  .object({ workspaceId: canonicalUuidSchema, stopId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'JourneyAlertStopParams' });
export type JourneyAlertStopParams = z.infer<
  typeof journeyAlertStopParamsSchema
>;

/** One step of a journey as the stop's panel shows it. */
export const journeyAlertJourneyStepSchema = z
  .object({
    at: canonicalDateTimeSchema,
    surface: z.string(),
    method: z.string().nullable(),
    host: z.string().nullable(),
    path: z.string().nullable(),
    status: z.number().int().nullable(),
    /** The MCP tool it called, where recorded. */
    tool: z.string().nullable(),
    failed: z.boolean(),
    /** For a job's stop, the title of the job step it matches; null when it matches none. */
    jobStepTitle: z.string().nullable(),
  })
  .strict()
  .meta({ id: 'JourneyAlertJourneyStep' });

export type JourneyAlertJourneyStep = z.infer<
  typeof journeyAlertJourneyStepSchema
>;

/**
 * Deterministic explanation category for an outside-known-jobs stop: why agents
 * hit this error (for example probing unpublished discovery files vs. guessing
 * an undocumented API route or hitting a broken web page).
 */
export const JOURNEY_ALERT_OUTSIDE_REASON_CATEGORIES = [
  'discovery_file_missing',
  'missing_api_endpoint',
  'missing_web_page',
  'auth_or_permission_denied',
  'state_conflict',
  'invalid_request',
  'rate_limited',
  'server_error',
  'mcp_error',
  'other_error',
] as const;
export const journeyAlertOutsideReasonCategorySchema = z
  .enum(JOURNEY_ALERT_OUTSIDE_REASON_CATEGORIES)
  .meta({ id: 'JourneyAlertOutsideReasonCategory' });
export type JourneyAlertOutsideReasonCategory = z.infer<
  typeof journeyAlertOutsideReasonCategorySchema
>;

/** One grouped failing request template inside an outside stop, with why it happened. */
export const journeyAlertOutsideRequestSchema = z
  .object({
    request: z.string(),
    count,
    category: journeyAlertOutsideReasonCategorySchema,
    explanation: z.string(),
  })
  .strict()
  .meta({ id: 'JourneyAlertOutsideRequest' });
export type JourneyAlertOutsideRequest = z.infer<
  typeof journeyAlertOutsideRequestSchema
>;

/** Grouped failing requests and plain-English explanation for an outside stop. */
export const journeyAlertOutsideBreakdownSchema = z
  .object({
    primaryCategory: journeyAlertOutsideReasonCategorySchema,
    summary: z.string(),
    sampledJourneys: count,
    topRequests: z.array(journeyAlertOutsideRequestSchema),
  })
  .strict()
  .meta({ id: 'JourneyAlertOutsideBreakdown' });
export type JourneyAlertOutsideBreakdown = z.infer<
  typeof journeyAlertOutsideBreakdownSchema
>;

export const journeyAlertStopResponseSchema = z
  .object({
    stopId: canonicalUuidSchema,
    kind: z.enum(['job', 'outside']),
    /** A job stop's line; null outside known jobs. */
    line: journeyAlertLineKindSchema.nullable(),
    /** A job stop's workflow step key; null outside known jobs. */
    stepKey: z.string().nullable(),
    stepTitle: z.string().nullable(),
    /** An outside group's surface word, host and answer; null for a job stop. */
    surface: journeyAlertEntrySurfaceSchema.nullable(),
    host: z.string().nullable(),
    answer: z.string().nullable(),
    /** For an outside stop, grouped failing request templates and why they happened; null for a job stop. */
    outsideBreakdown: journeyAlertOutsideBreakdownSchema.nullable(),
    firstSeenAt: canonicalDateTimeSchema,
    /** Journeys that stopped here in the period. */
    stopped: count,
    /** The agents that stopped here in the period. */
    agents: z.array(journeyAlertAgentSchema),
    /** For a job stop, the agents that finished the job in the period; null outside known jobs. */
    finishedAgents: z.array(journeyAlertAgentSchema).nullable(),
    ...evidence,
    /** The most recent journey that stopped here in the period, with its last three steps. */
    recentJourney: z
      .object({
        journeyId: z.string(),
        agent: z.string().nullable(),
        endedAt: canonicalDateTimeSchema,
        steps: z.array(journeyAlertJourneyStepSchema),
      })
      .strict()
      .nullable(),
    replay: journeyAlertReplaySchema.nullable(),
  })
  .strict()
  .meta({ id: 'JourneyAlertStopResponse' });
export type JourneyAlertStopResponse = z.infer<
  typeof journeyAlertStopResponseSchema
>;

export const journeyAlertStopTableResponseSchema =
  journeyAlertStopResponseSchema
    .extend({
      ...journeyAlertStopStatusSchema.shape,
      number: alertNumberSchema,
    })
    .meta({ id: 'JourneyAlertStopTableResponse' });
export type JourneyAlertStopTableResponse = z.infer<
  typeof journeyAlertStopTableResponseSchema
>;

export const journeyAlertStopReadResponseSchema = z.union([
  journeyAlertStopTableResponseSchema,
  journeyAlertStopResponseSchema,
]);
export type JourneyAlertStopReadResponse = z.infer<
  typeof journeyAlertStopReadResponseSchema
>;

export const journeyAlertStopJourneysQuerySchema = z
  .object({
    period: journeyAlertPeriodSchema.default('7d'),
    cursor: cursorSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .meta({ id: 'JourneyAlertStopJourneysQuery' });
export type JourneyAlertStopJourneysQuery = z.infer<
  typeof journeyAlertStopJourneysQuerySchema
>;

/** One journey that stopped at a stop. */
export const journeyAlertStopJourneySchema = z
  .object({
    journeyId: z.string(),
    endedAt: canonicalDateTimeSchema,
    /**
     * Outside known jobs, the journey's last failed request as its method and
     * path template (`GET /domains/:id/records`); null for a job stop.
     */
    request: z.string().nullable(),
  })
  .strict()
  .meta({ id: 'JourneyAlertStopJourney' });
export type JourneyAlertStopJourney = z.infer<
  typeof journeyAlertStopJourneySchema
>;

/** The journeys that stopped at a stop in the period, the latest first. */
export const journeyAlertStopJourneysResponseSchema = paginatedResponseSchema(
  journeyAlertStopJourneySchema,
  'JourneyAlertStopJourneysResponse',
);
export type JourneyAlertStopJourneysResponse = z.infer<
  typeof journeyAlertStopJourneysResponseSchema
>;

/** Marking the page seen only clears the badge; no screen shows when. */
export const journeyAlertsSeenResponseSchema = z
  .object({})
  .strict()
  .meta({ id: 'JourneyAlertsSeenResponse' });

/** The signed-in person's own journey-alert email switch. */
export const journeyAlertEmailsSchema = z
  .object({ enabled: z.boolean() })
  .strict()
  .meta({ id: 'JourneyAlertEmails' });
export type JourneyAlertEmails = z.infer<typeof journeyAlertEmailsSchema>;

/** A public channel of the workspace's Slack. */
export const slackChannelSchema = z
  .object({ id: z.string().min(1), name: z.string().min(1) })
  .strict()
  .meta({ id: 'SlackChannel' });
export type SlackChannel = z.infer<typeof slackChannelSchema>;

export const slackAlertChannelSchema = z
  .object({ channel: slackChannelSchema.nullable() })
  .strict()
  .meta({ id: 'SlackAlertChannel' });
export type SlackAlertChannel = z.infer<typeof slackAlertChannelSchema>;

export const slackChannelListSchema = z
  .object({
    channels: z.array(slackChannelSchema),
    /** The channel journey alerts go to; null when none is picked. */
    selected: slackChannelSchema.nullable(),
  })
  .strict()
  .meta({ id: 'SlackChannelList' });
export type SlackChannelList = z.infer<typeof slackChannelListSchema>;

export const slackAlertChannelRequestSchema = z
  .object({ channelId: z.string().min(1).max(64) })
  .strict()
  .meta({ id: 'SlackAlertChannelRequest' });
export type SlackAlertChannelRequest = z.infer<
  typeof slackAlertChannelRequestSchema
>;
