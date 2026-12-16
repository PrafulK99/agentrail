import { databaseHooks } from '../../ports/database-hooks.js';
import type { OrganizationPlanTier } from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  Onboarding,
  OnboardingStep,
  Selectable,
} from '@agentrail/db';

export type OnboardingRow = Selectable<Onboarding>;

/** The organization's plan, which decides whether Setup runs its automatic stages. */
export async function findPlanTier(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<OrganizationPlanTier> {
  return databaseHooks(executor)?.findPlanTier(executor, orgId) ?? 'custom';
}

export function findOnboarding(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string },
): Promise<OnboardingRow | undefined> {
  return executor
    .selectFrom('onboarding')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .executeTakeFirst();
}

export function lockOnboarding(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string },
): Promise<OnboardingRow | undefined> {
  return executor
    .selectFrom('onboarding')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * `do nothing` on conflict is what makes two administrators starting at once
 * resolve to one row: the loser gets nothing back and reads the winner's row
 * instead of failing.
 */
export function insertOnboarding(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    step: OnboardingStep;
    startedBy: string;
    now: Date;
    /** Set when the row starts done with nothing drafted to review. */
    noticeDismissedAt?: Date;
  },
): Promise<OnboardingRow | undefined> {
  return executor
    .insertInto('onboarding')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      step: input.step,
      failure_code: null,
      started_by: input.startedBy,
      step_changed_at: input.now,
      step_changed_by: input.startedBy,
      notice_dismissed_at: input.noticeDismissedAt ?? null,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'workspace_id']).doNothing(),
    )
    .returningAll()
    .executeTakeFirst();
}

/**
 * The expected step in the predicate is the whole concurrency control. The row
 * count decides the winner of two simultaneous continues, and a stage replayed
 * by the runner finds its marker already moved and writes nothing.
 *
 * The failure code is cleared by the same statement: a step that advanced did
 * not fail, and leaving a stale code behind would make the flow report a
 * failure it had already recovered from.
 */
export function advanceOnboardingStep(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    expectedStep: OnboardingStep;
    nextStep: OnboardingStep;
    changedBy: string | null;
    noticeDismissedAt?: Date;
    now: Date;
  },
): Promise<OnboardingRow | undefined> {
  return executor
    .updateTable('onboarding')
    .set({
      step: input.nextStep,
      failure_code: null,
      step_changed_at: input.now,
      step_changed_by: input.changedBy,
      ...(input.noticeDismissedAt && {
        notice_dismissed_at: input.noticeDismissedAt,
      }),
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('step', '=', input.expectedStep)
    .returningAll()
    .executeTakeFirst();
}

/**
 * The ready-to-review notice's dismissal. Guarded by both predicates: only a
 * done row, and only once, so a second close from a stale screen changes
 * nothing and the row count says whether this call won.
 */
export function dismissOnboardingNotice(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; now: Date },
): Promise<OnboardingRow | undefined> {
  return executor
    .updateTable('onboarding')
    .set({ notice_dismissed_at: input.now, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('step', '=', 'done')
    .where('notice_dismissed_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

/**
 * The sign-up ask's dismissal. Unlike the ready notice it is set on every
 * call: the ask shows again after a refusal newer than the newest dismissal, so a second close must move the time.
 */
export function dismissSignUpAsk(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; now: Date },
): Promise<OnboardingRow | undefined> {
  return executor
    .updateTable('onboarding')
    .set({ sign_up_ask_dismissed_at: input.now, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .returningAll()
    .executeTakeFirst();
}

/** Clears the failure so a retried stage stops reporting the previous one. */
export function clearOnboardingFailure(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    expectedStep: OnboardingStep;
    now: Date;
  },
): Promise<OnboardingRow | undefined> {
  return executor
    .updateTable('onboarding')
    .set({ failure_code: null, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('step', '=', input.expectedStep)
    .returningAll()
    .executeTakeFirst();
}

/**
 * Guarded by the step so a failure from a stage the flow has already left
 * cannot mark the current one as failed.
 */
export async function recordOnboardingFailure(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    expectedStep: OnboardingStep;
    failureCode: string;
    now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('onboarding')
    .set({ failure_code: input.failureCode, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('step', '=', input.expectedStep)
    .execute();
}
