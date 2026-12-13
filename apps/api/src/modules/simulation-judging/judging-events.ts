import { z } from 'zod';

import { JUDGED_KINDS } from './catalogue.js';

/**
 * The events that start judging, and the one it sends for the gates. Strict,
 * versioned, and checked with `safeParse` by every function that reads them,
 * as onboarding's are.
 */

/**
 * One run to judge. Ids: `judge-<runId>-<executionId>` for its first judgment
 * after an attempt ends it, a backfill's own per run, and
 * `rejudge-<runId>-<passId>` when the backstop asks again what that pass
 * failed on our side.
 */
export const RUN_JUDGING_REQUESTED = 'simulation/run.judging-requested';

/** One workspace's history to judge again, from `support:judging` or auto-backfill. */
export const JUDGING_BACKFILL_REQUESTED =
  'simulation/judging.backfill-requested';

/** Optional on-demand trigger for the automatic background judging backfill sweeper. */
export const JUDGING_AUTO_BACKFILL_REQUESTED =
  'simulation/judging.auto-backfill-requested';

/** A gate run's judgment is written; the gates wait on it. */
export const RUN_JUDGED = 'simulation-judging/run.judged';

/**
 * Why a run is judged: its first judgment once it ended, or again by an
 * operator's backfill or by the daily backstop after a failure on our side.
 * An event field only; the pass does not store it.
 */
export const JUDGING_TRIGGERS = ['run_ended', 'judged_again'] as const;
export type JudgingTrigger = (typeof JUDGING_TRIGGERS)[number];

export const runJudgingRequestedSchema = z
  .object({
    schemaVersion: z.literal(1),
    orgId: z.uuid(),
    workspaceId: z.uuid(),
    runId: z.uuid(),
    trigger: z.enum(JUDGING_TRIGGERS),
    /** The kinds to judge; absent, every kind the run has. */
    kinds: z.array(z.enum(JUDGED_KINDS)).min(1).optional(),
    /**
     * The vault version to judge against, set only by a `vault` backfill;
     * absent, the version the run stamped.
     */
    vaultVersionId: z.uuid().optional(),
  })
  .strict();

export type RunJudgingRequested = z.infer<typeof runJudgingRequestedSchema>;

/**
 * `versions`: answers on an earlier version of their question or fact.
 * `failed`: questions whose current answer is judging failed.
 * `vault`: runs judged against another vault version than the workspace's
 * latest, judged again against the one the operator's plan read.
 */
export const JUDGING_BACKFILL_REASONS = [
  'versions',
  'failed',
  'vault',
  'conclusions',
  'billing_cleanup',
  'phases',
] as const;
export type JudgingBackfillReason = (typeof JUDGING_BACKFILL_REASONS)[number];

const backfillScope = {
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
};

// Each pass uses two durable steps, plus a list step per page.
export const PHASE_BACKFILL_MAX_PASSES = 400;

export const judgingBackfillRequestedSchema = z.discriminatedUnion('reason', [
  z.strictObject({ ...backfillScope, reason: z.literal('conclusions') }),
  z.strictObject({
    ...backfillScope,
    reason: z.literal('phases'),
    maxPasses: z.int().positive().max(PHASE_BACKFILL_MAX_PASSES),
  }),
  z.strictObject({
    ...backfillScope,
    reason: z.literal('billing_cleanup'),
    incident: z
      .strictObject({
        from: z.iso.datetime({ offset: true }),
        to: z.iso.datetime({ offset: true }),
      })
      .refine(
        ({ from, to }) => new Date(from) < new Date(to),
        'Incident start must precede its end',
      )
      .optional(),
  }),
  z
    .object({
      ...backfillScope,
      reason: z.enum(['versions', 'failed']),
      kinds: z.array(z.enum(JUDGED_KINDS)).min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...backfillScope,
      reason: z.literal('vault'),
      /** The latest vault version the operator's plan read. */
      vaultVersionId: z.uuid(),
    })
    .strict(),
]);

export type JudgingBackfillRequested = z.infer<
  typeof judgingBackfillRequestedSchema
>;

export const runJudgedSchema = z
  .object({
    orgId: z.uuid(),
    workspaceId: z.uuid(),
    runId: z.uuid(),
    passId: z.uuid(),
    /**
     * The test a test run belongs to, so the test's result is worked out
     * without reading the run again; null for every other run.
     */
    testId: z.uuid().nullable(),
  })
  .strict();

export type RunJudged = z.infer<typeof runJudgedSchema>;
