import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
  paginatedResponseSchema,
  paginationQuerySchema,
} from '../auth-tenancy/common.js';
import { workspaceParamsSchema } from '../auth-tenancy/workspaces.js';
import { simulationTestSideSchema } from '../simulations/tests.js';
import {
  prCheckConclusionSchema,
  prCheckEntryProblemSchema,
  prCheckReasonSchema,
  prCheckStateSchema,
} from './closed-values.js';
import {
  prCheckBuildsSchema,
  prCheckChangedSchema,
  prCheckSurfacesSchema,
} from './documents.js';

/**
 * Read contracts for the PR checks page and its agent tools:
 * `GET /v1/workspaces/:workspaceId/pr-checks`, `…/pr-checks/:checkId` and
 * `…/pr-checks/check-file`.
 */

const commitShaSchema = z.string().regex(/^[0-9a-f]{40}$/);

/** Newest first; narrowed by how checks ended and by repository (`owner/name`). */
export const prCheckListQuerySchema = paginationQuerySchema
  .extend({
    conclusion: prCheckConclusionSchema.optional(),
    repository: z.string().min(1).optional(),
  })
  .strict()
  .meta({ id: 'PrCheckListQuery' });
export type PrCheckListQuery = z.infer<typeof prCheckListQuerySchema>;

export const prCheckParamsSchema = workspaceParamsSchema
  .extend({ checkId: canonicalUuidSchema })
  .strict();
export type PrCheckParams = z.infer<typeof prCheckParamsSchema>;

/** One row of the list: the PR, the commits checked, and how it ended. */
export const prCheckSummarySchema = z
  .object({
    id: canonicalUuidSchema,
    repository: z.string(),
    prNumber: z.number().int().positive(),
    prTitle: z.string(),
    headSha: commitShaSchema,
    baseRef: z.string(),
    baseSha: commitShaSchema,
    state: prCheckStateSchema,
    /** Null until the check ends. */
    conclusion: prCheckConclusionSchema.nullable(),
    /** Set only when it ended neutral or skipped without a compared result. */
    reason: prCheckReasonSchema.nullable(),
    /** When Agentrail checked the PR's head commit: the list's When column. */
    checkedAt: canonicalDateTimeSchema,
  })
  .strict()
  .meta({ id: 'PrCheckSummary' });
export type PrCheckSummary = z.infer<typeof prCheckSummarySchema>;

/**
 * What an entry of the check file came to (HLD 3.5): `testing` until it
 * settles; `passed` when every counted run on the PR build did the job;
 * `new_in_this_pr` when a counted PR-build run did not and every counted
 * base run did; `already_failing` when a counted base run did not either;
 * `not_tested` with no counted PR-build run; `not_tested_on_base` with no
 * counted base run; `unresolved` when the entry named no workflow, scenario
 * or agent the workspace has.
 */
export const PR_CHECK_ENTRY_RESULTS = [
  'testing',
  'passed',
  'new_in_this_pr',
  'already_failing',
  'not_tested',
  'not_tested_on_base',
  'unresolved',
] as const;
export const prCheckEntryResultSchema = z.enum(PR_CHECK_ENTRY_RESULTS);
export type PrCheckEntryResult = z.infer<typeof prCheckEntryResultSchema>;

const sideCountsSchema = z.strictObject({
  /** Runs that reached their build and ended on the agent's side. */
  counted: z.number().int().nonnegative(),
  /** Of those, the ones that did the job. */
  done: z.number().int().nonnegative(),
});

/** One run of an entry: its side, whether it counted and did the job, steps and tokens. */
export const prCheckEntryRunSchema = z
  .strictObject({
    id: canonicalUuidSchema,
    /** `b` the PR build, `a` the base build. */
    side: simulationTestSideSchema,
    counted: z.boolean(),
    done: z.boolean(),
    steps: z.number().int().nonnegative().nullable(),
    tokens: z.number().int().nonnegative().nullable(),
  })
  .meta({ id: 'PrCheckEntryRun' });
export type PrCheckEntryRun = z.infer<typeof prCheckEntryRunSchema>;

/** One entry of the check file, as the signed-in page shows it. */
export const prCheckEntryDetailSchema = z
  .strictObject({
    /** The file's values. */
    workflow: z.string(),
    agent: z.string(),
    runs: z.number().int().positive(),
    /** The workflow's title; null when the entry named none the workspace has. */
    job: z.string().nullable(),
    /** The harness, "Claude Code"; null when unresolved. */
    harness: z.string().nullable(),
    /** The model id, "claude-sonnet-5-5"; null when unresolved. */
    model: z.string().nullable(),
    problem: prCheckEntryProblemSchema.nullable(),
    result: prCheckEntryResultSchema,
    /** Counts on the PR build; null before its test started. */
    pr: sideCountsSchema.nullable(),
    /** Counts on the base build; null when no base run was added. */
    base: sideCountsSchema.nullable(),
    testRuns: z.array(prCheckEntryRunSchema),
  })
  .meta({ id: 'PrCheckEntryDetail' });
export type PrCheckEntryDetail = z.infer<typeof prCheckEntryDetailSchema>;

/**
 * One check: every surface it matched, the two builds, what the PR changes,
 * and each entry of its check file. Each document is null until the step
 * that finds it has run; `entries` is empty for a push check and a check
 * that found no valid file.
 */
export const prCheckDetailSchema = prCheckSummarySchema
  .extend({
    surfaces: prCheckSurfacesSchema.nullable(),
    builds: prCheckBuildsSchema.nullable(),
    changed: prCheckChangedSchema.nullable(),
    entries: z.array(prCheckEntryDetailSchema),
  })
  .strict()
  .meta({ id: 'PrCheckDetail' });
export type PrCheckDetail = z.infer<typeof prCheckDetailSchema>;

/** The drafted check file for a connected repository (HLD 3.8). */
export const prCheckFileQuerySchema = z
  .strictObject({ repository: z.string().min(1) })
  .meta({ id: 'PrCheckFileQuery' });
export type PrCheckFileQuery = z.infer<typeof prCheckFileQuerySchema>;

export const prCheckFileDraftSchema = z
  .strictObject({
    /** `owner/name`. */
    repository: z.string(),
    /** The file's YAML text, ready to copy. */
    text: z.string(),
  })
  .meta({ id: 'PrCheckFileDraft' });
export type PrCheckFileDraft = z.infer<typeof prCheckFileDraftSchema>;

export const prCheckListResponseSchema = paginatedResponseSchema(
  prCheckSummarySchema,
  'PrCheckListResponse',
);
export type PrCheckListResponse = z.infer<typeof prCheckListResponseSchema>;
