import { SDK_SETUP_BRANCH_PREFIX } from '../../../domain/sdk-setup-branch.js';

/**
 * The branches a plan's Cloud attempts push: `agentrail/sdk-setup-<plan>` first, then `-2`, `-3`
 * for each new branch a person's push or a closed pull request calls for.
 * `<plan>` is the last eight hex digits of the plan's id, which in a UUIDv7
 * are random, where the first are its creation time: two plans that touch
 * one repository get different branches. A branch someone else made under
 * the same name is told apart by its head, which Agentrail never recorded,
 * and is skipped. Pure.
 */

export function shortPlanId(planId: string): string {
  return planId.replaceAll('-', '').slice(-8);
}

/** The plan's `n`th branch: 1 has no suffix. */
export function setupBranchName(planId: string, n: number): string {
  const base = `${SDK_SETUP_BRANCH_PREFIX}${shortPlanId(planId)}`;
  return n === 1 ? base : `${base}-${String(n)}`;
}

/** Which of the plan's branches `branch` is, or null when it is none of them. */
export function setupBranchNumber(
  planId: string,
  branch: string,
): number | null {
  const base = setupBranchName(planId, 1);
  if (branch === base) return 1;
  const suffix = branch.startsWith(`${base}-`)
    ? branch.slice(base.length + 1)
    : '';
  return /^[1-9][0-9]{0,5}$/u.test(suffix) && suffix !== '1'
    ? Number(suffix)
    : null;
}

/**
 * The branches to try, in order, for a new head: the attempt's own
 * from an earlier try; then, while the repository's latest pull request is
 * open on one of the plan's branches, that branch, which moves only if its
 * head is Agentrail's; then new branches, from the first when the repository
 * has no pull request yet, else from past the highest suffix used, since a
 * person's push or a closed pull request calls for a new branch. A
 * branch someone else holds is passed over when it is tried.
 */
export function branchCandidates(input: {
  readonly planId: string;
  readonly own: string | null;
  readonly hasPullRequest: boolean;
  /** The latest pull request's branch, while it is open. */
  readonly openHeadRef: string | null;
  /** Every branch the repository's attempts recorded. */
  readonly used: readonly string[];
  readonly tries: number;
}): string[] {
  const ours = (branch: string | null): branch is string =>
    branch !== null && setupBranchNumber(input.planId, branch) !== null;
  const highest = Math.max(
    0,
    ...input.used.map((branch) => setupBranchNumber(input.planId, branch) ?? 0),
  );
  const first = input.hasPullRequest ? highest + 1 : 1;
  const candidates = [input.own, input.openHeadRef].filter(ours);
  for (let n = first; n < first + input.tries; n += 1)
    candidates.push(setupBranchName(input.planId, n));
  return [...new Set(candidates)];
}
