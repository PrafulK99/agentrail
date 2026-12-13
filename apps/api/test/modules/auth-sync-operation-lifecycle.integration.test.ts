import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  AuthSyncLeaseLostError,
  IdempotencyKeyReusedError,
  ResourceOperationInProgressError,
  authSyncOperationLifecycle,
} from '../../src/modules/auth-sync-operations/operation-lifecycle.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';

const NOW = new Date('2026-08-15T01:00:00.000Z');
const LEASE_EXPIRES_AT = new Date('2026-08-15T01:01:00.000Z');

function organizationSetupInput(input: {
  orgId: string;
  userId: string;
  idempotencyKey: string;
  requestHash?: Buffer;
  leaseToken?: string;
}) {
  return {
    orgId: input.orgId,
    action: 'organization_setup' as const,
    resourceType: 'organization' as const,
    resourceId: input.orgId,
    attribution: {
      caller: { type: 'user' as const, userId: input.userId },
      authorityUserId: input.userId,
      authenticationMode: 'direct_user' as const,
    },
    idempotencyKey: input.idempotencyKey,
    requestHash: input.requestHash ?? Buffer.alloc(32, 1),
    leaseToken: input.leaseToken ?? randomUUID(),
    leaseExpiresAt: LEASE_EXPIRES_AT,
    now: NOW,
  };
}

describe('auth sync operation store', () => {
  it('returns the original operation for an equal actor-scoped replay and rejects changed input', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const input = organizationSetupInput({
        orgId: graph.organization.id,
        userId: graph.user.id,
        idempotencyKey: 'create-primary-org',
      });

      const [original, replay] = await Promise.all([
        authSyncOperationLifecycle.reserveOperation(runtime.db, input),
        authSyncOperationLifecycle.reserveOperation(runtime.db, input),
      ]);

      expect(replay.id).toBe(original.id);
      await expect(
        authSyncOperationLifecycle.reserveOperation(runtime.db, {
          ...input,
          requestHash: Buffer.alloc(32, 2),
        }),
      ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
      const rows = await runtime.db
        .selectFrom('auth_sync_operations')
        .select('id')
        .execute();
      expect(rows).toEqual([{ id: original.id }]);
    });
  }, 120_000);

  it('scopes idempotency to the actor while fencing a resource to one nonterminal intent', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const first = await insertActiveOrganizationGraph(runtime.db);
      const second = await insertActiveOrganizationGraph(runtime.db);

      const firstOperation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        organizationSetupInput({
          orgId: first.organization.id,
          userId: first.user.id,
          idempotencyKey: 'shared-browser-key',
        }),
      );
      const secondOperation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        organizationSetupInput({
          orgId: second.organization.id,
          userId: second.user.id,
          idempotencyKey: 'shared-browser-key',
        }),
      );

      expect(secondOperation.id).not.toBe(firstOperation.id);
      await expect(
        authSyncOperationLifecycle.reserveOperation(
          runtime.db,
          organizationSetupInput({
            orgId: first.organization.id,
            userId: first.user.id,
            idempotencyKey: 'different-command-key',
          }),
        ),
      ).rejects.toBeInstanceOf(ResourceOperationInProgressError);
    });
  }, 120_000);

  it('renews a lease only for its current owner', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const leaseToken = randomUUID();
      const operation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        organizationSetupInput({
          orgId: graph.organization.id,
          userId: graph.user.id,
          idempotencyKey: 'lease-cas',
          leaseToken,
        }),
      );
      const renewedUntil = new Date('2026-08-15T01:02:00.000Z');

      await expect(
        authSyncOperationLifecycle.renewLease(runtime.db, {
          operationId: operation.id,
          leaseToken: randomUUID(),
          leaseExpiresAt: renewedUntil,
          now: new Date('2026-08-15T01:00:30.000Z'),
        }),
      ).rejects.toBeInstanceOf(AuthSyncLeaseLostError);
      await authSyncOperationLifecycle.renewLease(runtime.db, {
        operationId: operation.id,
        leaseToken,
        leaseExpiresAt: renewedUntil,
        now: new Date('2026-08-15T01:00:30.000Z'),
      });

      const persisted = await runtime.db
        .selectFrom('auth_sync_operations')
        .select(['lease_token', 'lease_expires_at'])
        .where('id', '=', operation.id)
        .executeTakeFirstOrThrow();
      expect(persisted).toEqual({
        lease_token: leaseToken,
        lease_expires_at: renewedUntil,
      });
    });
  }, 120_000);
});
