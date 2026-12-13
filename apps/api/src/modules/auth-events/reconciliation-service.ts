import { randomUUID } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';

import type { IdentityMirror } from '../../ports/external-auth.js';
import { toAuthEvent, type AuthEventService } from './service.js';
import { authEventReceivedSchema } from './schema.js';
import {
  advanceCheckpointPage,
  authEventCheckpointExists,
  claimExpiredOrFreeCheckpoint,
  closeCheckpointWindow,
  findOwnedCheckpoint,
  openCheckpointWindow,
  rebaseCheckpointCursor,
  releaseCheckpointLease,
  renewCheckpointPageLease,
  type CheckpointFence,
} from './repository.js';

const RECONCILIATION_EVENT_TYPES = [
  'user.created',
  'user.updated',
  'user.deleted',
  'organization.created',
  'organization.updated',
  'organization.deleted',
  'organization_membership.created',
  'organization_membership.updated',
  'organization_membership.deleted',
  'invitation.created',
  'invitation.resent',
  'invitation.accepted',
  'invitation.revoked',
  'session.created',
  'session.revoked',
  'agent.registration.created',
  'agent.registration.claim.attempt.created',
  'agent.registration.claim.completed',
  'agent.registration.credential.issued',
  'agent.registration.refreshed',
  'agent.registration.organization.switched',
] as const;

const RECONCILIATION_PAGE_SIZE = 100;
const MAX_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;
const OVERLAP_MS = 5 * 60 * 1_000;
const SAFETY_LAG_MS = 60_000;
const LEASE_MS = 120_000;
const CURSOR_REBASE_AGE_MS = 89 * 24 * 60 * 60 * 1_000;

export class AuthEventCheckpointConfigurationError extends Error {
  override readonly name = 'AuthEventCheckpointConfigurationError';
}

export interface AuthEventReconciliationService {
  createRunToken(): string;
  claimRun(input: {
    runToken: string;
    now: Date;
  }): Promise<
    | { outcome: 'claimed' }
    | { outcome: 'not_claimed' }
    | { outcome: 'no_window' }
  >;
  reconcileOnePage(input: { runToken: string; now: Date }): Promise<
    | {
        outcome: 'advanced' | 'closed';
        projectedCount: number;
        /**
         * Events the provider returned that do not satisfy the internal
         * contract. They are skipped rather than projected, and counted so a
         * provider drift is visible instead of silent.
         */
        rejectedCount: number;
        version: string;
      }
    | {
        outcome: 'lease_lost' | 'no_window';
        projectedCount: 0;
        rejectedCount: 0;
      }
  >;
  releaseRun(input: {
    runToken: string;
    now: Date;
  }): Promise<{ released: boolean }>;
}

function leaseExpiry(now: Date): Date {
  return new Date(now.getTime() + LEASE_MS);
}

function requireActiveFence(
  fence: CheckpointFence,
): asserts fence is CheckpointFence & {
  windowStart: Date;
  windowEnd: Date;
} {
  if (fence.windowStart === null || fence.windowEnd === null) {
    throw new AuthEventCheckpointConfigurationError(
      'Auth-event checkpoint active window is incomplete',
    );
  }
}

export function createAuthEventReconciliationService(input: {
  database: DatabaseRuntime['db'];
  externalAuth: Pick<IdentityMirror, 'listEvents'>;
  authEventService: Pick<AuthEventService, 'projectEvent'>;
}): AuthEventReconciliationService {
  async function openWindowIfNeeded(runToken: string, now: Date) {
    const owned = await findOwnedCheckpoint(input.database, {
      leaseToken: runToken,
    });
    if (!owned) return null;
    if (owned.windowStart !== null || owned.windowEnd !== null) {
      if (owned.windowStart === null || owned.windowEnd === null) {
        throw new AuthEventCheckpointConfigurationError(
          'Auth-event checkpoint persisted an incomplete window',
        );
      }
      return owned;
    }
    const windowStart = new Date(
      Math.max(
        owned.baselineAt.getTime(),
        owned.closedThroughAt.getTime() - OVERLAP_MS,
      ),
    );
    const windowEnd = new Date(
      Math.min(
        windowStart.getTime() + MAX_WINDOW_MS,
        now.getTime() - SAFETY_LAG_MS,
      ),
    );
    if (windowEnd <= windowStart) return owned;
    return openCheckpointWindow(input.database, {
      leaseToken: runToken,
      expectedVersion: owned.version,
      windowStart,
      windowEnd,
      now,
      leaseExpiresAt: leaseExpiry(now),
    });
  }

  return {
    createRunToken: randomUUID,

    async claimRun({ runToken, now }) {
      const claimed = await claimExpiredOrFreeCheckpoint(input.database, {
        now,
        leaseToken: runToken,
        leaseExpiresAt: leaseExpiry(now),
      });
      if (!claimed) {
        if (!(await authEventCheckpointExists(input.database))) {
          throw new AuthEventCheckpointConfigurationError(
            'Auth-event checkpoint baseline is not seeded',
          );
        }
        return { outcome: 'not_claimed' };
      }
      const opened = await openWindowIfNeeded(runToken, now);
      if (!opened) return { outcome: 'not_claimed' };
      if (opened.windowStart === null || opened.windowEnd === null) {
        return { outcome: 'no_window' };
      }
      return { outcome: 'claimed' };
    },

    async reconcileOnePage({ runToken, now }) {
      let fence = await openWindowIfNeeded(runToken, now);
      if (!fence)
        return { outcome: 'lease_lost', projectedCount: 0, rejectedCount: 0 };
      if (fence.windowStart === null || fence.windowEnd === null) {
        return { outcome: 'no_window', projectedCount: 0, rejectedCount: 0 };
      }
      requireActiveFence(fence);

      if (
        fence.cursor !== null &&
        now.getTime() - (fence.cursorIssuedAt ?? fence.windowStart).getTime() >=
          CURSOR_REBASE_AGE_MS
      ) {
        const rebased = await rebaseCheckpointCursor(input.database, {
          fence,
          now,
          leaseExpiresAt: leaseExpiry(now),
        });
        if (!rebased)
          return { outcome: 'lease_lost', projectedCount: 0, rejectedCount: 0 };
        fence = rebased;
        requireActiveFence(fence);
      }

      const renewed = await renewCheckpointPageLease(input.database, {
        fence,
        now,
        leaseExpiresAt: leaseExpiry(now),
      });
      if (!renewed)
        return { outcome: 'lease_lost', projectedCount: 0, rejectedCount: 0 };
      requireActiveFence(renewed);

      const page = await input.externalAuth.listEvents({
        eventTypes: [...RECONCILIATION_EVENT_TYPES],
        rangeStart: renewed.windowStart,
        rangeEnd: renewed.windowEnd,
        ...(renewed.cursor === null ? {} : { after: renewed.cursor }),
        limit: RECONCILIATION_PAGE_SIZE,
      });
      // The webhook path validates before projecting; this one must too.
      // `toAuthEvent` derives `resourceType` from the resource's shape and
      // `eventType` from the provider's event name, and the port models those
      // as independent fields, so a provider inconsistency produces a pairing
      // the schema forbids. Projecting it unchecked files the event as
      // `reconciliation_scheduled` and the drift is never seen.
      //
      // A rejected event is skipped, not thrown on: one malformed record must
      // not stall the window behind it forever. It is counted so the run
      // reports it.
      let rejectedCount = 0;
      for (const event of page.events) {
        const candidate = authEventReceivedSchema.safeParse(
          toAuthEvent(event, 'events_api'),
        );
        if (!candidate.success) {
          rejectedCount++;
          continue;
        }
        await input.authEventService.projectEvent(candidate.data);
      }

      const finishedAt = now;
      if (page.after === null) {
        const closed = await closeCheckpointWindow(input.database, {
          fence: renewed,
          now: finishedAt,
          leaseExpiresAt: leaseExpiry(finishedAt),
        });
        return closed
          ? {
              outcome: 'closed',
              projectedCount: page.events.length - rejectedCount,
              rejectedCount,
              version: closed.version,
            }
          : { outcome: 'lease_lost', projectedCount: 0, rejectedCount: 0 };
      }
      const advanced = await advanceCheckpointPage(input.database, {
        fence: renewed,
        nextCursor: page.after,
        now: finishedAt,
        leaseExpiresAt: leaseExpiry(finishedAt),
      });
      return advanced
        ? {
            outcome: 'advanced',
            projectedCount: page.events.length - rejectedCount,
            rejectedCount,
            version: advanced.version,
          }
        : { outcome: 'lease_lost', projectedCount: 0, rejectedCount: 0 };
    },

    async releaseRun({ runToken, now }) {
      const owned = await findOwnedCheckpoint(input.database, {
        leaseToken: runToken,
      });
      if (!owned) return { released: false };
      return {
        released: await releaseCheckpointLease(input.database, {
          fence: owned,
          now,
        }),
      };
    },
  };
}
