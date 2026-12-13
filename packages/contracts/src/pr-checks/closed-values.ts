import { z } from 'zod';

/**
 * PR checks' closed value sets, one per PostgreSQL enum
 * (agentrail/packages/db/migrations/202611161720_pr_checks.ts). Parity with the
 * generated unions is proven by agentrail/apps/api/test/contracts-database-enum-parity.test.ts.
 */

/** Where a check is: looking for the two builds, testing them, or ended. */
export const PR_CHECK_STATES = ['finding_builds', 'testing', 'ended'] as const;
export const prCheckStateSchema = z.enum(PR_CHECK_STATES);
export type PrCheckState = z.infer<typeof prCheckStateSchema>;

/** GitHub's check run conclusions that a check ends with. */
export const PR_CHECK_CONCLUSIONS = [
  'success',
  'failure',
  'neutral',
  'skipped',
] as const;
export const prCheckConclusionSchema = z.enum(PR_CHECK_CONCLUSIONS);
export type PrCheckConclusion = z.infer<typeof prCheckConclusionSchema>;

/**
 * Why a check ended neutral or skipped without a tested result.
 * `nothing_changed`, `no_check_file` and `not_tested_on_push` end a check
 * that tests skipped; every other one neutral. A push check always ends
 * skipped, whatever its reason (HLD 3.3).
 */
export const PR_CHECK_REASONS = [
  'unmatched',
  'no_base_build',
  'no_pr_build',
  'preview_needs_sign_in',
  'nothing_changed',
  'no_check_file',
  'invalid_check_file',
  'not_tested_on_push',
  'superseded',
  'pr_closed',
  'could_not_finish',
] as const;
export const prCheckReasonSchema = z.enum(PR_CHECK_REASONS);
export type PrCheckReason = z.infer<typeof prCheckReasonSchema>;

/** The reasons a check that tests ends skipped; every other one is neutral. */
export const PR_CHECK_SKIPPED_REASONS: readonly PrCheckReason[] = [
  'nothing_changed',
  'no_check_file',
  'not_tested_on_push',
];

/** Why a check file's entry did not resolve (HLD 3.2). */
export const PR_CHECK_ENTRY_PROBLEMS = [
  'unknown_workflow',
  'ambiguous_workflow',
  'needs_attention',
  'no_named_scenario',
  'unknown_agent',
] as const;
export const prCheckEntryProblemSchema = z.enum(PR_CHECK_ENTRY_PROBLEMS);
export type PrCheckEntryProblem = z.infer<typeof prCheckEntryProblemSchema>;
