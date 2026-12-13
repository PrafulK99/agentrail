import { z } from 'zod';

import { GITHUB_PULL_REQUEST_ACTIONS } from '../../ports/integration-vendor.js';

/**
 * The events PR checks starts and runs on. Integrations' GitHub receiver sends the
 * `github/…` ones under an id made from GitHub's delivery id, so a
 * redelivery starts nothing new. Every one carries `prKey`, the string each
 * PR checks function's concurrency is keyed on. That key limits executing
 * steps, not whole runs, so two runs of one PR can interleave between
 * steps: the row locks and conditional updates decide.
 */

/**
 * A pull request into the default branch that is not a draft or a fork was
 * opened, reopened, pushed to or marked ready; Re-run was pressed on an
 * Agentrail check run; or the pull request closed.
 */
export const PR_CHANGED = 'github/pr.changed';
/** A deployment status or a completed workflow run for a commit. */
export const PR_BUILD_SIGNAL = 'github/pr.build-signal';
/** Look for a check's builds now: after it opens, or on a build signal. */
export const PR_CHECK_LOOK = 'pr-check/look';
/**
 * One of the check's tests ended: add its entry's base runs or report the
 * check, keyed on the PR (the engine's own event names no PR).
 */
export const PR_CHECK_REPORT = 'pr-check/report';
/** An open check was superseded: cancel its tests' queued runs. */
export const PR_CHECK_SUPERSEDED = 'pr-check/superseded';

const repositorySchema = z.strictObject({
  /** GitHub's repository id, stable across renames. */
  id: z.number().int(),
  owner: z.string().min(1),
  name: z.string().min(1),
  /** `owner/name`. */
  fullName: z.string().min(1),
  defaultBranch: z.string().min(1),
});

const pullRequestFields = {
  number: z.number().int(),
  headSha: z.string().min(1),
  baseRef: z.string().min(1),
};

const scopeFields = {
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  /** The GitHub installation's id: the connection's `external_id`. */
  installationId: z.string().min(1),
  /** `<installation>-<repository id>-<PR number>`: the per-PR concurrency key. */
  prKey: z.string().min(1),
  repository: repositorySchema,
};

export const prChangedDataSchema = z.discriminatedUnion('trigger', [
  z.strictObject({
    ...scopeFields,
    trigger: z.literal('pull_request'),
    /** `opened` and `ready_for_review` test; `synchronize` and `reopened` open a push check. */
    action: z.enum(GITHUB_PULL_REQUEST_ACTIONS),
    pullRequest: z.strictObject({ ...pullRequestFields, title: z.string() }),
  }),
  /**
   * GitHub's check run event carries no PR title, so a re-run has none: the
   * check whose check run was re-run (`checkRunId`) gives it.
   */
  z.strictObject({
    ...scopeFields,
    trigger: z.literal('rerun'),
    checkRunId: z.number().int(),
    pullRequest: z.strictObject(pullRequestFields),
  }),
  z.strictObject({
    ...scopeFields,
    trigger: z.literal('closed'),
    pullRequest: z.strictObject(pullRequestFields),
  }),
]);
export type PrChangedData = z.infer<typeof prChangedDataSchema>;

export const prBuildSignalDataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  installationId: z.string().min(1),
  /** `<installation>-<repository id>-<commit>`: no PR is named. */
  prKey: z.string().min(1),
  repositoryId: z.number().int(),
  sha: z.string().min(1),
});
export type PrBuildSignalData = z.infer<typeof prBuildSignalDataSchema>;

/** A check, named the way every later step reaches it. */
export const prCheckEventSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  prKey: z.string().min(1),
  checkId: z.uuid(),
});
export type PrCheckEvent = z.infer<typeof prCheckEventSchema>;

/** A check's test ended: the check, and the test. */
export const prCheckReportEventSchema = prCheckEventSchema.extend({
  testId: z.uuid(),
});
export type PrCheckReportEvent = z.infer<typeof prCheckReportEventSchema>;

export function prKeyOf(
  installationId: string,
  repositoryId: number,
  prNumber: number,
): string {
  return `${installationId}-${String(repositoryId)}-${String(prNumber)}`;
}
