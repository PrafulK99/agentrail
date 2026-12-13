import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  searchTextSchema,
} from '../auth-tenancy/common.js';
import type { SimulationRunStatus } from './executions.js';
import { repositoryUrlSchema } from './repository.js';

/**
 * The runs summary: a workspace's simulation runs counted, and what they
 * spent, computed when asked. Counts and totals come from here rather than
 * from paging through the run list.
 */

/** What the counts can be split by, one at a time. */
export const SIMULATION_SUMMARY_GROUPS = ['agent', 'agent_model'] as const;

/** The periods the counts can be given per. */
export const SIMULATION_ANALYTICS_INTERVALS = ['day', 'week', 'month'] as const;

export const simulationRunSummaryQuerySchema = z
  .object({
    /** Runs created at or after this time (UTC). */
    from: canonicalDateTimeSchema.optional(),
    /** Runs created before this time (UTC). */
    to: canonicalDateTimeSchema.optional(),
    groupBy: z.enum(SIMULATION_SUMMARY_GROUPS).optional(),
    /** Each day, week or month in UTC, every period from the first to the last. */
    interval: z.enum(SIMULATION_ANALYTICS_INTERVALS).optional(),
    agentModelId: canonicalUuidSchema.optional(),
    /** Runs whose prompt was in this topic when they launched. */
    topicId: canonicalUuidSchema.optional(),
    /** Runs whose prompt had this tag when they launched. */
    tagId: canonicalUuidSchema.optional(),
    /** As the run list's: a repository URL, or `none` for an empty project. */
    repository: z.union([z.literal('none'), repositoryUrlSchema]).optional(),
    /** As the run list's: text the run's prompt contains, in any case. */
    q: searchTextSchema.optional(),
  })
  .strict()
  .refine(
    (query) => query.groupBy === undefined || query.interval === undefined,
    { message: 'Choose groupBy or interval, not both.' },
  )
  .meta({ id: 'SimulationRunSummaryQuery' });

export type SimulationRunSummaryQuery = z.infer<
  typeof simulationRunSummaryQuerySchema
>;

const countSchema = z.number().int().min(0);

/** A decimal string: money and token sums, which can pass a JavaScript number's precision. */
const decimalSchema = z.string().regex(/^\d+(\.\d+)?$/u);

const summaryCountsFields = {
  runs: countSchema,
  /** How many runs have each status, in the run list's words. */
  statuses: z
    .object({
      waiting: countSchema,
      running: countSchema,
      finished: countSchema,
      failed: countSchema,
      timed_out: countSchema,
      couldnt_start: countSchema,
      interrupted: countSchema,
      cancelled: countSchema,
    } satisfies Record<SimulationRunStatus, typeof countSchema>)
    .strict(),
  /** Over every attempt of the runs. */
  spend: z
    .object({
      /** US dollars over the pricedRuns. */
      usd: decimalSchema,
      /** Runs whose every call had a price: the runs usd covers. */
      pricedRuns: countSchema,
      /** Runs with a call that had no price: left out of usd, never counted as zero. */
      unpricedRuns: countSchema,
      tokensIn: decimalSchema,
      tokensOut: decimalSchema,
      cacheReadTokens: decimalSchema,
      cacheWriteTokens: decimalSchema,
    })
    .strict(),
};

export const simulationRunSummaryCountsSchema = z
  .object(summaryCountsFields)
  .strict()
  .meta({ id: 'SimulationRunSummaryCounts' });

export type SimulationRunSummaryCounts = z.infer<
  typeof simulationRunSummaryCountsSchema
>;

export const simulationRunSummaryResponseSchema = z
  .object({
    ...summaryCountsFields,
    /** Present when groupBy was given: each group with its counts. */
    groups: z
      .array(
        z
          .object({
            /** The agent's or agent model's id. */
            key: z.string(),
            /** The agent's name, or "agent · model". */
            label: z.string(),
            ...summaryCountsFields,
          })
          .strict(),
      )
      .optional(),
    /** Present when interval was given: every period, zero counts included. */
    periods: z
      .array(
        z
          .object({
            /** The period's start (UTC). */
            period: canonicalDateTimeSchema,
            ...summaryCountsFields,
          })
          .strict(),
      )
      .optional(),
  })
  .strict()
  .meta({ id: 'SimulationRunSummaryResponse' });

export type SimulationRunSummaryResponse = z.infer<
  typeof simulationRunSummaryResponseSchema
>;
