import {
  JOURNEY_ALERT_PERIODS,
  JOURNEY_EVIDENCE_FILTERS,
  JOURNEY_IDENTITY_FILTERS,
  JOURNEY_SURFACES,
  JOURNEY_WHO_FILTERS,
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  listSearchSchema,
} from '@agentrail/contracts';
import { z } from 'zod';

import {
  READ_ONLY,
  pagingFields,
  workspaceField,
  type AgentTool,
} from './definition.js';

const JOURNEY_VIEWS = ['list', 'summary'] as const;
const JOURNEY_ACTIVITIES = ['journeys', 'diagnostics'] as const;
const ALERT_TABS = ['open', 'resolved', 'muted'] as const;
const ALERT_KINDS = ['job', 'outside'] as const;

const stepCountField = z.number().int().min(1).max(2_147_483_647);

const journeyIdField = z
  .string()
  .min(1)
  .max(300)
  .describe(
    'Journey ID, as journeys_list or alerts_list_stop_journeys lists it.',
  );

const stopIdField = canonicalUuidSchema.describe(
  'Alert stop ID, as alerts_list lists it.',
);

/**
 * Real-traffic customer journeys and journey alerts.
 */
export const journeysAlertsTools: readonly AgentTool[] = [
  {
    name: 'journeys_list',
    title: 'List journeys',
    description:
      'Lists or summarizes linked real-traffic journeys for a workspace. view list (default) returns one numbered page of journeys with actor kind, identity, entry surface, step count, evidence counts and timestamps. view summary returns totals, surface breakdown and the eight most recent matching journeys. Excludes crawlers unless who includes crawler. Read one journey with journeys_get and its ordered steps with journeys_get_steps.',
    annotations: READ_ONLY,
    role: 'member',
    // Ask Agentrail does not offer it: that needs product approval.
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        view: z
          .enum(JOURNEY_VIEWS)
          .optional()
          .describe(
            'list (default) for a paged table, or summary for totals and surface counts.',
          ),
        activity: z
          .enum(JOURNEY_ACTIVITIES)
          .optional()
          .describe(
            'journeys (default) or diagnostics for diagnostic-only records.',
          ),
        q: z
          .string()
          .trim()
          .max(300)
          .regex(/^[^\u0000]*$/u)
          .optional()
          .describe(
            'Search text matched against journey actor, client, host or path.',
          ),
        who: z
          .array(z.enum(JOURNEY_WHO_FILTERS))
          .min(1)
          .optional()
          .describe(
            'Only journeys by these actor kinds (agent, person, unknown, crawler).',
          ),
        identity: z
          .array(z.enum(JOURNEY_IDENTITY_FILTERS))
          .min(1)
          .optional()
          .describe(
            'Only journeys with these identity levels (verified, declared, observed, none).',
          ),
        surface: z
          .array(z.enum(JOURNEY_SURFACES))
          .min(1)
          .optional()
          .describe('Only journeys that touched these surfaces.'),
        evidence: z
          .array(z.enum(JOURNEY_EVIDENCE_FILTERS))
          .min(1)
          .optional()
          .describe(
            'Only journeys with these link evidence qualities (all_proven, has_inferred, has_ambiguous).',
          ),
        from: canonicalDateTimeSchema
          .optional()
          .describe('Only journeys at or after this ISO-8601 UTC timestamp.'),
        to: canonicalDateTimeSchema
          .optional()
          .describe('Only journeys before this ISO-8601 UTC timestamp.'),
        minSteps: stepCountField
          .optional()
          .describe('Only journeys with at least this many steps.'),
        maxSteps: stepCountField
          .optional()
          .describe('Only journeys with at most this many steps.'),
        minDuration: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            'Only journeys whose first to last step took at least this many seconds.',
          ),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('view list only: 1-based page number. Defaults to 1.'),
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('view list only: items per page (1-100). Defaults to 50.'),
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
      .refine(
        (query) =>
          query.minSteps === undefined ||
          query.maxSteps === undefined ||
          query.minSteps <= query.maxSteps,
        {
          message: 'The fewest steps cannot be more than the most steps.',
          path: ['maxSteps'],
        },
      ),
    covers: ['listJourneys', 'getJourneySummary'],
  },
  {
    name: 'journeys_get',
    title: 'Get journey',
    description:
      'Returns the inspection view of one real-traffic journey: actor identity, behaviour and harness reading, surfaces crossed, and evidence summary. If the journey was merged into another after re-linking, returns movedTo with the target journey ID. Read the ordered steps with journeys_get_steps.',
    annotations: READ_ONLY,
    role: 'member',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        journeyId: journeyIdField,
      })
      .strict(),
    covers: ['getJourneyInspection'],
  },
  {
    name: 'journeys_get_steps',
    title: 'List journey steps',
    description:
      'Returns one cursor-paged slice of ordered steps in a real-traffic journey: timestamp, surface, HTTP method/path/status, MCP method/tool, CLI command, client, link join reason and confidence.',
    annotations: READ_ONLY,
    role: 'member',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        journeyId: journeyIdField,
        ...pagingFields,
      })
      .strict(),
    covers: ['listJourneySteps'],
  },
  {
    name: 'alerts_list',
    title: 'List journey alerts',
    description:
      'Lists journey alert stops for a workspace over 24h, 7d or 30d: where real-traffic agents started a workflow job and stopped before finishing it (kind job), or stopped on a failed request outside known jobs (kind outside). Returns alert numbers, state, muted flag, tab counts, stopped journey counts vs the previous period, and replay status. Inspect one stop with alerts_get_stop.',
    annotations: READ_ONLY,
    role: 'member',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        period: z
          .enum(JOURNEY_ALERT_PERIODS)
          .optional()
          .describe('24h, 7d or 30d, ending now. Defaults to 7d.'),
        tab: z
          .enum(ALERT_TABS)
          .optional()
          .describe('open (default), resolved or muted.'),
        kind: z
          .enum(ALERT_KINDS)
          .optional()
          .describe('Filter to job stops or outside-known-jobs stops.'),
        q: listSearchSchema.optional().describe('Search visible alert text.'),
      })
      .strict(),
    covers: ['listJourneyAlerts'],
  },
  {
    name: 'alerts_get_stop',
    title: 'Get journey alert stop',
    description:
      'Returns full details for one journey alert stop: alert number, state, muted flag, stopped journey count, agents affected, finished agents (for job stops), outside request breakdown (for outside stops), error answers, the most recent stopped journey with its last steps, and judged replay explanation when available. List the underlying journeys with alerts_list_stop_journeys.',
    annotations: READ_ONLY,
    role: 'member',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        stopId: stopIdField,
        period: z
          .enum(JOURNEY_ALERT_PERIODS)
          .optional()
          .describe('24h, 7d or 30d, ending now. Defaults to 7d.'),
      })
      .strict(),
    covers: ['getJourneyAlertStop'],
  },
  {
    name: 'alerts_list_stop_journeys',
    title: 'List journeys for alert stop',
    description:
      'Returns one cursor-paged slice of real-traffic journeys that stopped at a specific alert stop in the chosen period, newest first. Inspect any returned journeyId with journeys_get and journeys_get_steps.',
    annotations: READ_ONLY,
    role: 'member',
    chat: false,
    input: z
      .object({
        workspaceId: workspaceField,
        stopId: stopIdField,
        period: z
          .enum(JOURNEY_ALERT_PERIODS)
          .optional()
          .describe('24h, 7d or 30d, ending now. Defaults to 7d.'),
        ...pagingFields,
      })
      .strict(),
    covers: ['listJourneyAlertStopJourneys'],
  },
];
