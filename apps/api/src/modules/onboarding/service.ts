import type {
  OnboardingAdvanceRequest,
  OnboardingResponse,
} from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  DatabaseRuntime,
  OnboardingStep,
} from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
  OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import {
  auditWriter,
  type AuditAttribution,
  type AuditWriter,
} from '../../audit/audit-writer.js';
import {
  ConflictError,
  InvariantViolationError,
  SetupProviderUnavailableError,
  recordNotFound,
} from '../../errors/index.js';
import type { ProviderFailureCode } from '../../ports/provider-failure.js';
import { GENERATION_REQUESTED } from '../workflows/generation-events.js';
import {
  advanceOnboardingStep,
  clearOnboardingFailure,
  dismissOnboardingNotice,
  dismissSignUpAsk,
  findOnboarding,
  findPlanTier,
  insertOnboarding,
  lockOnboarding,
  recordOnboardingFailure,
  type OnboardingRow,
} from './repository.js';
import {
  RESEARCH_REQUESTED,
  type AutomaticStep,
  type OnboardingStagePublisher,
} from './stage-events.js';

const ONBOARDING_RESOURCE = 'onboarding';
const ONBOARDING_STARTED = 'onboarding.started';
const ONBOARDING_STAGE_STORED = 'onboarding.stage_stored';
const ONBOARDING_NOTICE_DISMISSED = 'onboarding.notice_dismissed';
const ONBOARDING_FINISHED_WITHOUT_PROVIDER =
  'onboarding.finished_without_provider';
const ONBOARDING_FINISHED_ON_FREE_PLAN = 'onboarding.finished_on_free_plan';
const ONBOARDING_SIGN_UP_ASK_DISMISSED = 'onboarding.sign_up_ask_dismissed';

export interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** What the advance transaction decided, acted on once it has committed. */
interface AdvanceDecision {
  readonly scope: Scope;
  readonly row: OnboardingRow | undefined;
  /** The automatic stage to hand to the runner. */
  readonly dispatch: AutomaticStep | null;
}

/** The one view of a row; the notice's rule lives here. */
function viewOf(row: OnboardingRow): OnboardingResponse {
  return {
    step: row.step,
    failed: row.failure_code !== null,
    readyNotice: row.step === 'done' && row.notice_dismissed_at === null,
  };
}

function isAutomatic(step: OnboardingStep): step is AutomaticStep {
  return step === 'researching' || step === 'generating';
}

export interface OnboardingService {
  read(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<{ kind: 'absent' } | { kind: 'state'; state: OnboardingResponse }>;
  advance(
    context: OrganizationAdminContext,
    workspaceId: string,
    request: OnboardingAdvanceRequest,
  ): Promise<OnboardingResponse>;
  /**
   * Closes the ready-to-review notice for the whole workspace. Any member may
   * (product doc §10).
   */
  dismissReadyNotice(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<{ kind: 'absent' } | { kind: 'state'; state: OnboardingResponse }>;
  /**
   * Closes the sign-up ask for the whole workspace until getting in is
   * refused again. Admins only: only an Admin can act on it.
   */
  dismissSignUpAsk(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<{ kind: 'absent' } | { kind: 'dismissed' }>;
  /** A failed generation, recorded on its step. */
  recordStageFailure(
    scope: Scope,
    step: Extract<AutomaticStep, 'generating'>,
    code: ProviderFailureCode,
  ): Promise<void>;
}

/**
 * The first Brand Vault version ends the researching step. Called inside the transaction
 * that inserts the version row, so by the time `version.published` is sent
 * the row is on generating. A row on any other step, or none, is left as it
 * is: a workspace that finished Setup before the Brand Vault, or a later
 * version, changes nothing here.
 */
export async function endResearching(
  tx: DatabaseExecutor,
  scope: Scope,
  options: { readonly audits?: AuditWriter; readonly now?: Date } = {},
): Promise<void> {
  const { audits = auditWriter, now = new Date() } = options;
  const row = await lockOnboarding(tx, scope);
  if (row?.step !== 'researching') return;
  const advanced = await advanceOnboardingStep(tx, {
    ...scope,
    expectedStep: 'researching',
    nextStep: 'generating',
    changedBy: null,
    now,
  });
  if (!advanced) return;
  await audits.append(tx, {
    orgId: scope.orgId,
    attribution: {
      caller: { type: 'system', ref: 'onboarding' },
      authorityUserId: null,
      authenticationMode: 'system',
    },
    action: ONBOARDING_STAGE_STORED,
    resourceType: ONBOARDING_RESOURCE,
    resourceId: advanced.id,
    metadata: { workspaceId: scope.workspaceId, step: 'researching' },
    correlationId: null,
  });
}

/**
 * A finished generation ends the generating step. Called inside generation's
 * `onboarding` step, after its workflows and scenarios are stored, whatever
 * started it. Gates still running do not hold Setup, and a failure an earlier
 * generation recorded is cleared by the advance: a generation has now
 * finished. The expected-step predicate makes a replay, or a row on any other
 * step, change nothing.
 */
export async function endGenerating(
  tx: DatabaseExecutor,
  scope: Scope,
  options: { readonly audits?: AuditWriter; readonly now?: Date } = {},
): Promise<{ kind: 'ended' } | { kind: 'unchanged' }> {
  const { audits = auditWriter, now = new Date() } = options;
  const advanced = await advanceOnboardingStep(tx, {
    ...scope,
    expectedStep: 'generating',
    nextStep: 'done',
    changedBy: null,
    now,
  });
  if (!advanced) return { kind: 'unchanged' };
  await audits.append(tx, {
    orgId: scope.orgId,
    attribution: {
      caller: { type: 'system', ref: 'onboarding' },
      authorityUserId: null,
      authenticationMode: 'system',
    },
    action: ONBOARDING_STAGE_STORED,
    resourceType: ONBOARDING_RESOURCE,
    resourceId: advanced.id,
    metadata: { workspaceId: scope.workspaceId, step: 'generating' },
    correlationId: null,
  });
  return { kind: 'ended' };
}

export function createOnboardingService(input: {
  database: DatabaseRuntime['db'];
  publisher?: OnboardingStagePublisher;
  accessContext?: AccessContextService;
  audits?: AuditWriter;
  now?: () => Date;
}): OnboardingService {
  const {
    database,
    publisher,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

  // Older deployments could start an automatic stage without a consumer.
  // Recheck under the row lock so a concurrent completion keeps its notice.
  async function lockProgress(tx: DatabaseExecutor, scope: Scope) {
    const row = await lockOnboarding(tx, scope);
    if (publisher || !row || !isAutomatic(row.step)) return row;
    const changedAt = now();
    const finished = await advanceOnboardingStep(tx, {
      ...scope,
      expectedStep: row.step,
      nextStep: 'done',
      changedBy: null,
      now: changedAt,
      noticeDismissedAt: changedAt,
    });
    if (!finished)
      throw new InvariantViolationError(
        'Locked onboarding stage could not be completed',
      );
    await audits.append(tx, {
      orgId: scope.orgId,
      attribution: {
        caller: { type: 'system', ref: 'onboarding' },
        authorityUserId: null,
        authenticationMode: 'system',
      },
      action: ONBOARDING_FINISHED_WITHOUT_PROVIDER,
      resourceType: ONBOARDING_RESOURCE,
      resourceId: finished.id,
      metadata: { workspaceId: scope.workspaceId, step: row.step },
      correlationId: null,
    });
    return finished;
  }

  /**
   * The event send is a network call, so it happens after the transaction has
   * committed. Onboarding records no research failure: a send that fails
   * reaches the caller, and the Brand Vault page's re-run is the retry; its
   * first version ends the researching step.
   */
  async function dispatch(
    scope: Scope,
    row: OnboardingRow,
    step: AutomaticStep,
  ): Promise<OnboardingResponse> {
    if (!publisher) throw new SetupProviderUnavailableError();
    try {
      await publisher.publish({
        name:
          step === 'researching' ? RESEARCH_REQUESTED : GENERATION_REQUESTED,
        data: { schemaVersion: 1, ...scope },
      });
    } catch (error) {
      // A generation retry cleared the failure before this send. Put it
      // back, so the page still offers the retry instead of showing work
      // nothing picked up.
      if (step === 'generating')
        await recordOnboardingFailure(database, {
          ...scope,
          expectedStep: 'generating',
          failureCode: 'generation_unavailable',
          now: now(),
        });
      throw new SetupProviderUnavailableError({ cause: error });
    }
    return viewOf(row);
  }

  /**
   * Finishes Setup for a Free organization whose automatic stage failed, so
   * the failure notice goes and the product stays open. A failed research
   * drafted nothing, so its ready-to-review notice starts closed. A row
   * another advance already moved is answered as it stands.
   */
  async function finishFailedStageOnFreePlan(
    tx: DatabaseExecutor,
    input: {
      scope: Scope;
      admin: { userId: string; attribution: AuditAttribution };
      failed: OnboardingRow;
      now: Date;
    },
  ): Promise<OnboardingRow> {
    const { scope, admin, failed, now: changedAt } = input;
    const finished = await advanceOnboardingStep(tx, {
      ...scope,
      expectedStep: failed.step,
      nextStep: 'done',
      changedBy: admin.userId,
      now: changedAt,
    });
    if (!finished) return failed;
    await audits.append(tx, {
      orgId: scope.orgId,
      attribution: admin.attribution,
      action: ONBOARDING_FINISHED_ON_FREE_PLAN,
      resourceType: ONBOARDING_RESOURCE,
      resourceId: finished.id,
      metadata: { workspaceId: scope.workspaceId, failedStep: failed.step },
      correlationId: null,
    });
    if (failed.step !== 'researching') return finished;
    return (
      (await dismissOnboardingNotice(tx, { ...scope, now: changedAt })) ??
      finished
    );
  }

  return {
    async read(context, workspaceId) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const scope = {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
      };
      let row = await findOnboarding(database, scope);
      if (!publisher && row && isAutomatic(row.step)) {
        row = await database
          .transaction()
          .execute((tx) => lockProgress(tx, scope));
      }
      return row ? { kind: 'state', state: viewOf(row) } : { kind: 'absent' };
    },

    async advance(context, workspaceId, request) {
      const changedAt = now();
      const decide = async (tx: DatabaseExecutor): Promise<AdvanceDecision> => {
        // Access is re-resolved inside the transaction: a membership revoked
        // after the route guard ran must not still carry write authority.
        const freshOrganization =
          await accessContext.requireOrganizationForMutation(
            tx,
            context.principal,
            context.orgId,
          );
        const admin = accessContext.requireAdmin(freshOrganization);
        const workspace = await accessContext.shareLiveWorkspace(tx, {
          orgId: admin.orgId,
          workspaceId,
        });
        if (!workspace) {
          throw recordNotFound('workspace');
        }
        const scope = { orgId: admin.orgId, workspaceId: workspace.id };
        const existing = await lockProgress(tx, scope);
        // A provider and a plan permitting automatic stages are both required.
        // A concurrent plan change takes effect on the next advance.
        const automatic =
          publisher !== undefined &&
          (await findPlanTier(tx, scope.orgId)) !== 'free';

        if (!existing) {
          // With nothing drafted, start done and leave the review notice closed.
          const created = await insertOnboarding(tx, {
            ...scope,
            step: automatic ? 'researching' : 'done',
            startedBy: admin.userId,
            now: changedAt,
            ...(automatic ? {} : { noticeDismissedAt: changedAt }),
          });
          // `do nothing` returns no row when a concurrent start won. That
          // start already dispatched its own stage.
          if (!created) {
            return {
              scope,
              row: await lockProgress(tx, scope),
              dispatch: null,
            };
          }
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: admin.attribution,
            action: ONBOARDING_STARTED,
            resourceType: ONBOARDING_RESOURCE,
            resourceId: created.id,
            metadata: { workspaceId: scope.workspaceId },
            correlationId: null,
          });
          return {
            scope,
            row: created,
            dispatch: automatic ? ('researching' as const) : null,
          };
        }

        // The caller names the step it believes it is on. Disagreeing means it
        // is looking at a stale screen, and the current state answers that
        // better than an error does.
        if (
          !publisher ||
          (request.step !== undefined && request.step !== existing.step)
        ) {
          return { scope, row: existing, dispatch: null };
        }

        // A failed automatic stage is retried in place: the step is a
        // high-water mark, so clearing the failure and dispatching again
        // resumes exactly where it stopped.
        if (isAutomatic(existing.step) && existing.failure_code !== null) {
          // A Free organization gets no retry, since the retry is another
          // automatic stage. Its Try again finishes Setup instead.
          if (!automatic) {
            return {
              scope,
              row: await finishFailedStageOnFreePlan(tx, {
                scope,
                admin,
                failed: existing,
                now: changedAt,
              }),
              dispatch: null,
            };
          }
          const cleared = await clearOnboardingFailure(tx, {
            ...scope,
            expectedStep: existing.step,
            now: changedAt,
          });
          return {
            scope,
            row: cleared ?? existing,
            dispatch: existing.step,
          };
        }

        return { scope, row: existing, dispatch: null };
      };
      const decided = await database.transaction().execute(decide);

      // `do nothing` returns no row whether the concurrent start committed or
      // rolled back, and a rollback leaves nothing to read. Nothing was
      // created, and asking again works.
      if (!decided.row) {
        throw new ConflictError(
          'Setup was started for this workspace at the same moment elsewhere. Try again.',
        );
      }
      return decided.dispatch
        ? dispatch(decided.scope, decided.row, decided.dispatch)
        : viewOf(decided.row);
    },

    async dismissReadyNotice(context, workspaceId) {
      const dismissedAt = now();
      return database.transaction().execute(async (tx) => {
        // Re-resolved inside the transaction, as advance does: a membership
        // revoked after the route guard ran must not still dismiss. Any
        // member may, so there is no requireAdmin.
        const member = await accessContext.requireOrganizationForMutation(
          tx,
          context.principal,
          context.orgId,
        );
        const workspace = await accessContext.shareLiveWorkspace(tx, {
          orgId: member.orgId,
          workspaceId,
        });
        if (!workspace) throw recordNotFound('workspace');
        const scope = { orgId: member.orgId, workspaceId: workspace.id };
        const row = await lockProgress(tx, scope);
        if (!row) return { kind: 'absent' } as const;
        const dismissed = await dismissOnboardingNotice(tx, {
          ...scope,
          now: dismissedAt,
        });
        // Already dismissed, or not done yet: the current view answers a
        // stale screen better than an error, as advance answers a stale step.
        if (!dismissed) return { kind: 'state', state: viewOf(row) } as const;
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: member.attribution,
          action: ONBOARDING_NOTICE_DISMISSED,
          resourceType: ONBOARDING_RESOURCE,
          resourceId: dismissed.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return { kind: 'state', state: viewOf(dismissed) } as const;
      });
    },

    async dismissSignUpAsk(context, workspaceId) {
      const dismissedAt = now();
      return database.transaction().execute(async (tx) => {
        // Re-resolved inside the transaction, as advance does: an Admin
        // demoted after the route guard ran must not still dismiss.
        const admin = accessContext.requireAdmin(
          await accessContext.requireOrganizationForMutation(
            tx,
            context.principal,
            context.orgId,
          ),
        );
        const workspace = await accessContext.shareLiveWorkspace(tx, {
          orgId: admin.orgId,
          workspaceId,
        });
        if (!workspace) throw recordNotFound('workspace');
        const dismissed = await dismissSignUpAsk(tx, {
          orgId: admin.orgId,
          workspaceId: workspace.id,
          now: dismissedAt,
        });
        if (!dismissed) return { kind: 'absent' } as const;
        await audits.append(tx, {
          orgId: admin.orgId,
          attribution: admin.attribution,
          action: ONBOARDING_SIGN_UP_ASK_DISMISSED,
          resourceType: ONBOARDING_RESOURCE,
          resourceId: dismissed.id,
          metadata: { workspaceId: workspace.id },
          correlationId: null,
        });
        return { kind: 'dismissed' } as const;
      });
    },

    async recordStageFailure(scope, step, code) {
      await recordOnboardingFailure(database, {
        ...scope,
        expectedStep: step,
        failureCode: code,
        now: now(),
      });
    },
  };
}
