import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { InngestTestEngine } from '@inngest/test';
import type { AuthSyncAction, AuthSyncResource } from '@agentrail/contracts';
import { sql, type DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it } from 'vitest';

import { authSyncOperationLifecycle } from '../../../../src/modules/auth-sync-operations/operation-lifecycle.js';
import { createAuthSyncOperationRecoveryFunction } from '../../../../src/inngest/functions/auth-tenancy/operation-recovery.js';
import { createAuthTenantFunctions } from '../../../../src/inngest/functions/index.js';
import { createAuthSyncOperationRecoveryService } from '../../../../src/modules/auth-sync-operations/recovery-service.js';
import type { AuthSyncOperationRecoveryService } from '../../../../src/modules/auth-sync-operations/recovery-service.js';
import type { AuthSyncRecoverySummary } from '../../../../src/modules/auth-sync-operations/recovery-context.js';
import { createLogger } from '../../../../src/observability/logger.js';
import {
  createNoopTelemetry,
  type Telemetry,
} from '../../../../src/observability/reporter.js';
import { ExternalAuthAdapterError } from '../../../../src/ports/external-auth-error.js';
import type { InvitationNotification } from '../../../../src/ports/invitation-notifier.js';
import {
  invitationBuilder,
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';
import { createExternalAuthStub } from '../../../support/external-auth.js';

const NOW = new Date('2026-08-16T12:00:00.000Z');
const EXPIRED = new Date('2026-08-16T11:59:00.000Z');

describe('auth-sync operation recovery', () => {
  it('serializes a PostgreSQL recovery failure as a retryable safe durable-step error', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const sentinel = 'recovery-sentinel@example.com';
      await sql
        .raw(
          "alter table users add constraint users_recovery_sentinel_check check (status <> 'disabled')",
        )
        .execute(runtime.db);
      const operationId = randomUUID();
      const recoveryService = {
        claimDueOperations: () => Promise.resolve([operationId]),
        recover: async () => {
          await userBuilder({ email: sentinel, status: 'disabled' }).insert(
            runtime.db,
          );
          return { operationId, outcome: 'succeeded' as const };
        },
      } as unknown as AuthSyncOperationRecoveryService;
      const fn = createAuthSyncOperationRecoveryFunction(
        new Inngest({ id: 'argus-recovery-database-error', isDev: true }),
        recoveryService,
        createNoopTelemetry(),
      );

      const result = await new InngestTestEngine({ function: fn }).execute({
        events: [
          {
            id: 'recovery-database-error-cron',
            name: 'inngest/scheduled.timer',
            data: { cron: '0 6 * * *' },
            ts: NOW.getTime(),
          },
        ],
      });
      const serialized = JSON.stringify(result.error);
      expect(fn.opts.retries).toBe(4);
      expect(serialized).toContain('DatabaseQueryError');
      expect(serialized).not.toContain(sentinel);
      // The database's own error, not one wrapped to stop Inngest retrying.
      expect(result.error).toMatchObject({ name: 'DatabaseQueryError' });
    });
  }, 60_000);

  it('composes recovery as the third auth-tenant function without replacing projector or reconciliation', () => {
    const functions = createAuthTenantFunctions({
      inngest: new Inngest({
        id: 'argus-auth-function-composition',
        isDev: true,
      }),
      database: {} as DatabaseRuntime['db'],
      externalAuth: createExternalAuthStub(),
      mirror: {
        identityMirror: createExternalAuthStub(),
        authEventService: {
          projectEvent: () => Promise.resolve({ result: 'duplicate' }),
        },
      },
      telemetry: createNoopTelemetry(),
      now: () => NOW,
    });

    expect(
      functions.map(
        (fn) => (fn as unknown as { opts: { id: string } }).opts.id,
      ),
    ).toEqual([
      'auth-event-projector',
      'auth-events-reconciliation',
      'auth-sync-operation-recovery',
    ]);
  });

  it('reuses the lease owner captured by the claim step when a later durable execution has a different run id', async () => {
    const claimedRunKey = 'claim-execution-run';
    const operationId = randomUUID();
    const recoveredRunKeys: string[] = [];
    const recovery = createAuthSyncOperationRecoveryFunction(
      new Inngest({ id: 'argus-recovery-durable-owner', isDev: true }),
      {
        claimDueOperations: () => {
          throw new Error('the persisted claim step must not execute again');
        },
        recover: (recoveredOperationId, runKey) => {
          expect(recoveredOperationId).toBe(operationId);
          recoveredRunKeys.push(runKey);
          return Promise.resolve({
            operationId: recoveredOperationId,
            outcome: 'succeeded' as const,
          });
        },
        emailRecoveredInvitation: () => {
          throw new Error('this recovery named no invitation email');
        },
        askGettingIn: () => {
          throw new Error('this recovery named no workspace to get in to');
        },
      },
      createNoopTelemetry(),
    );
    const result = await new InngestTestEngine({ function: recovery }).execute({
      events: [
        {
          id: 'durable-owner-recovery-cron',
          name: 'inngest/scheduled.timer',
          data: { cron: '0 6 * * *' },
          ts: NOW.getTime(),
        },
      ],
      steps: [
        {
          id: 'claim-due-operations',
          handler: () => ({
            operationIds: [operationId],
            ownerRunKey: claimedRunKey,
          }),
        },
      ],
      transformCtx: (ctx) => ({ ...ctx, runId: 'later-step-execution-run' }),
    });

    expect(result.error).toBeUndefined();
    expect(result.result).toEqual({
      claimed: 1,
      outcomes: [{ operationId, outcome: 'succeeded' }],
    });
    expect(recoveredRunKeys).toEqual([claimedRunKey]);
  });

  // Fails if someone sends the email inside the recovery step again: a retry
  // after a failed send replays that finished step and emails nobody.
  it("retries a recovered invitation's email in its own step, without recovering again", async () => {
    const operationId = randomUUID();
    const invitationEmail = {
      orgId: randomUUID(),
      invitationId: randomUUID(),
      recipientEmail: 'retried@example.com',
      acceptanceUrl: 'https://example.test/accept-retried',
    };
    const emailed: unknown[] = [];
    const recovery = createAuthSyncOperationRecoveryFunction(
      new Inngest({ id: 'argus-recovery-invitation-email', isDev: true }),
      {
        claimDueOperations: () => {
          throw new Error('the persisted claim step must not execute again');
        },
        recover: () => {
          throw new Error('the finished recovery step must not execute again');
        },
        emailRecoveredInvitation: (email) => {
          emailed.push(email);
          return Promise.resolve();
        },
        askGettingIn: () => {
          throw new Error('this recovery named no workspace to get in to');
        },
      },
      createNoopTelemetry(),
    );
    const result = await new InngestTestEngine({ function: recovery }).execute({
      events: [
        {
          id: 'invitation-email-recovery-cron',
          name: 'inngest/scheduled.timer',
          data: { cron: '0 6 * * *' },
          ts: NOW.getTime(),
        },
      ],
      steps: [
        {
          id: 'claim-due-operations',
          handler: () => ({
            operationIds: [operationId],
            ownerRunKey: 'invitation-email-claim-run',
          }),
        },
        {
          id: `recover:${operationId}`,
          handler: () => ({
            operationId,
            outcome: 'succeeded',
            invitationEmail,
          }),
        },
      ],
    });

    expect(result.error).toBeUndefined();
    expect(emailed).toEqual([invitationEmail]);
    // The link carries the invitation's token; the run's output does not.
    expect(result.result).toEqual({
      claimed: 1,
      outcomes: [{ operationId, outcome: 'succeeded' }],
    });
  });

  it('skips live leases and fences a stale owner after an expired lease is reclaimed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder().insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
      }).insert(runtime.db);
      const staleOwner = randomUUID();
      const liveOwner = randomUUID();
      const stale = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: organization.id,
          action: 'organization_rename',
          resourceType: 'organization',
          resourceId: organization.id,
          attribution: {
            caller: { type: 'user', userId: user.id },
            authorityUserId: user.id,
            authenticationMode: 'direct_user',
          },
          idempotencyKey: 'stale-recovery-owner',
          requestHash: Buffer.alloc(32, 1),
          leaseToken: staleOwner,
          leaseExpiresAt: EXPIRED,
          now: new Date('2026-08-16T11:58:00.000Z'),
        },
      );
      await runtime.db
        .updateTable('auth_sync_operations')
        .set({ status: 'in_progress', attempt_count: 1 })
        .where('id', '=', stale.id)
        .executeTakeFirstOrThrow();
      const otherUser = await userBuilder().insert(runtime.db);
      const otherOrganization = await organizationBuilder({
        createdBy: otherUser.id,
      }).insert(runtime.db);
      const live = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: otherOrganization.id,
          action: 'organization_rename',
          resourceType: 'organization',
          resourceId: otherOrganization.id,
          attribution: {
            caller: { type: 'user', userId: otherUser.id },
            authorityUserId: otherUser.id,
            authenticationMode: 'direct_user',
          },
          idempotencyKey: 'live-recovery-owner',
          requestHash: Buffer.alloc(32, 2),
          leaseToken: liveOwner,
          leaseExpiresAt: new Date('2026-08-16T12:01:00.000Z'),
          now: new Date('2026-08-16T11:58:01.000Z'),
        },
      );
      const freshOwner = randomUUID();

      const claimed = await runtime.db.transaction().execute((tx) =>
        authSyncOperationLifecycle.claimDueOperations(tx, {
          now: NOW,
          limit: 50,
          ownerToken: freshOwner,
          leaseExpiresAt: new Date('2026-08-16T12:02:00.000Z'),
        }),
      );

      expect(claimed.map((operation) => operation.id)).toEqual([stale.id]);
      expect(claimed[0]?.leaseToken).toBe(freshOwner);
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, live.id),
      ).toMatchObject({ leaseToken: liveOwner });
      await expect(
        authSyncOperationLifecycle.markSucceeded(runtime.db, {
          operationId: stale.id,
          leaseToken: staleOwner,
          changedBy: null,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: 'AUTH_SYNC_LEASE_LOST' });
      await expect(
        authSyncOperationLifecycle.markSucceeded(runtime.db, {
          operationId: stale.id,
          leaseToken: freshOwner,
          changedBy: null,
          now: NOW,
        }),
      ).resolves.toMatchObject({ status: 'succeeded' });
    });
  }, 120_000);

  it('persists poison and rate-limit outcomes, reads ambiguous invitations before any write, and still converges a later sibling', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-recovery-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-recovery-org',
      }).insert(runtime.db);

      const poison = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'poison@example.com',
        createdAt: new Date('2026-08-16T11:50:00.000Z'),
        status: 'pending',
        attemptCount: 0,
      });
      const limited = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'limited@example.com',
        createdAt: new Date('2026-08-16T11:50:01.000Z'),
        status: 'in_progress',
        attemptCount: 1,
      });
      const ambiguous = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'ambiguous@example.com',
        createdAt: new Date('2026-08-16T11:50:02.000Z'),
        status: 'in_progress',
        attemptCount: 1,
      });
      const converged = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'converged@example.com',
        createdAt: new Date('2026-08-16T11:50:03.000Z'),
        status: 'in_progress',
        attemptCount: 1,
      });
      const capped = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'capped-backoff@example.com',
        createdAt: new Date('2026-08-16T11:50:04.000Z'),
        status: 'in_progress',
        attemptCount: 10,
      });
      const reads: string[] = [];
      let writes = 0;
      const externalAuth = createExternalAuthStub({
        listInvitations: ({ email }) => {
          reads.push(email ?? 'missing-email');
          if (email === 'poison@example.com') {
            return Promise.reject(
              new ExternalAuthAdapterError('contract_mismatch'),
            );
          }
          if (email === 'limited@example.com') {
            return Promise.reject(
              new ExternalAuthAdapterError('rate_limited', 180_000),
            );
          }
          if (email === 'ambiguous@example.com') {
            return Promise.resolve([
              externalInvitation('first-ambiguous', email),
              externalInvitation('second-ambiguous', email),
            ]);
          }
          if (email === 'capped-backoff@example.com') {
            return Promise.reject(
              new ExternalAuthAdapterError('retryable_server'),
            );
          }
          return Promise.resolve([
            externalInvitation('external-converged', email!),
          ]);
        },
        createInvitation: () => {
          writes += 1;
          throw new Error('ambiguous recovery must read before writing');
        },
      });
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth,
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000099',
        jitter: () => 1,
      });
      const fn = createAuthSyncOperationRecoveryFunction(
        new Inngest({ id: 'argus-auth-sync-recovery-test', isDev: true }),
        service,
        createNoopTelemetry(),
      );

      expect(fn.opts.id).toBe('auth-sync-operation-recovery');
      expect(fn.opts.retries).toBe(4);
      const execution = await new InngestTestEngine({ function: fn }).execute({
        events: [
          {
            id: 'recovery-cron-valid',
            name: 'inngest/scheduled.timer',
            data: { cron: '0 6 * * *' },
            ts: NOW.getTime(),
          },
        ],
      });
      expect(execution.error).toBeUndefined();
      expect(execution.result).toEqual({
        claimed: 5,
        outcomes: [
          { operationId: poison.operationId, outcome: 'failed' },
          { operationId: limited.operationId, outcome: 'rescheduled' },
          { operationId: ambiguous.operationId, outcome: 'operator_required' },
          { operationId: converged.operationId, outcome: 'succeeded' },
          { operationId: capped.operationId, outcome: 'rescheduled' },
        ],
      });
      expect(reads).toEqual([
        'poison@example.com',
        'limited@example.com',
        'ambiguous@example.com',
        'converged@example.com',
        'capped-backoff@example.com',
      ]);
      expect(writes).toBe(0);

      const rows = await runtime.db
        .selectFrom('auth_sync_operations')
        .select([
          'id',
          'status',
          'last_error_code',
          'next_attempt_at',
          'lease_token',
        ])
        .where('id', 'in', [
          poison.operationId,
          limited.operationId,
          ambiguous.operationId,
          converged.operationId,
          capped.operationId,
        ])
        .orderBy('created_at', 'asc')
        .execute();
      expect(rows).toEqual([
        {
          id: poison.operationId,
          status: 'failed',
          last_error_code: 'EXTERNAL_AUTH_CONTRACT_MISMATCH',
          next_attempt_at: null,
          lease_token: null,
        },
        {
          id: limited.operationId,
          status: 'outcome_unknown',
          last_error_code: 'EXTERNAL_AUTH_RATE_LIMITED',
          next_attempt_at: new Date('2026-08-16T12:03:00.000Z'),
          lease_token: null,
        },
        {
          id: ambiguous.operationId,
          status: 'in_progress',
          last_error_code: null,
          next_attempt_at: new Date('2026-08-16T12:00:30.000Z'),
          lease_token: null,
        },
        {
          id: converged.operationId,
          status: 'succeeded',
          last_error_code: null,
          next_attempt_at: null,
          lease_token: null,
        },
        {
          id: capped.operationId,
          status: 'outcome_unknown',
          last_error_code: 'EXTERNAL_AUTH_RETRYABLE_SERVER',
          next_attempt_at: new Date('2026-08-16T12:30:00.000Z'),
          lease_token: null,
        },
      ]);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['external_auth_id', 'status'])
          .where('id', '=', converged.invitationId)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        external_auth_id: 'external-converged',
        status: 'pending',
      });
    });
  }, 120_000);

  it('stores the canonical 14-day expiry when a recovered provider invitation has tolerated timestamp drift', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-recovery-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-recovery-org',
      }).insert(runtime.db);
      const recovered = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'expiry-drift@example.com',
        createdAt: new Date('2026-08-16T11:50:00.000Z'),
        status: 'in_progress',
        attemptCount: 1,
      });
      const issuedAt = new Date('2026-08-16T11:50:00.000Z');
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () =>
            Promise.resolve([
              {
                ...externalInvitation(
                  'external-expiry-drift',
                  'expiry-drift@example.com',
                ),
                issuedAt,
                // WorkOS can round its derived expiry differently while still
                // remaining inside the approved one-second provider tolerance.
                expiresAt: new Date('2026-08-30T11:50:00.047Z'),
              },
            ]),
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000091',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('expiry-drift-run')).toEqual([
        recovered.operationId,
      ]);
      await expect(
        service.recover(recovered.operationId, 'expiry-drift-run'),
      ).resolves.toEqual({
        operationId: recovered.operationId,
        outcome: 'succeeded',
      });
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['status', 'status_changed_at', 'expires_at'])
          .where('id', '=', recovered.invitationId)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        status: 'pending',
        status_changed_at: issuedAt,
        expires_at: new Date('2026-08-30T11:50:00.000Z'),
      });
    });
  }, 120_000);

  // Fails if someone drops the email from either way recovery finishes an
  // issue: with WorkOS's own invitation email off, nothing else sends it.
  it.each([
    { finished: 'from the invitation WorkOS already held', held: true },
    { finished: 'by creating the invitation itself', held: false },
  ])(
    'emails the recipient of an invitation recovery finishes $finished',
    async ({ held }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const user = await userBuilder({
          externalAuthId: 'external-recovery-inviter',
        }).insert(runtime.db);
        const organization = await organizationBuilder({
          createdBy: user.id,
          externalAuthId: 'external-recovery-org',
        }).insert(runtime.db);
        const recovered = await insertIssuingInvitationOperation(runtime.db, {
          orgId: organization.id,
          userId: user.id,
          email: 'recovered-email@example.com',
          createdAt: new Date('2026-08-16T11:50:00.000Z'),
          status: held ? 'in_progress' : 'pending',
          attemptCount: held ? 1 : 0,
        });
        const invitation = externalInvitation(
          'external-recovered-email',
          'recovered-email@example.com',
        );
        const acceptanceUrl = 'https://example.test/accept-recovered';
        const emailed: InvitationNotification[] = [];
        const service = createAuthSyncOperationRecoveryService({
          database: runtime.db,
          externalAuth: createExternalAuthStub({
            listInvitations: () => Promise.resolve(held ? [invitation] : []),
            // A list leaves the link out; reading the invitation by its ID
            // answers it.
            getInvitation: (externalInvitationId) =>
              Promise.resolve({
                ...invitation,
                externalAuthId: externalInvitationId,
                acceptanceUrl,
              }),
            createInvitation: () =>
              Promise.resolve({ ...invitation, acceptanceUrl }),
          }),
          invitationNotifier: {
            notify: (notification) => {
              emailed.push(notification);
              return Promise.resolve('delivered');
            },
          },
          now: () => NOW,
          createOwnerToken: () => '00000000-0000-7000-8000-000000000095',
          jitter: () => 0,
        });

        expect(await service.claimDueOperations('recovered-email-run')).toEqual(
          [recovered.operationId],
        );
        const summary = await service.recover(
          recovered.operationId,
          'recovered-email-run',
        );
        expect(summary).toMatchObject({
          operationId: recovered.operationId,
          outcome: 'succeeded',
          invitationEmail: {
            orgId: organization.id,
            recipientEmail: 'recovered-email@example.com',
            acceptanceUrl,
          },
        });
        expect(emailed).toEqual([]);
        await service.emailRecoveredInvitation(invitationEmailOf(summary));
        expect(emailed).toEqual([
          {
            recipientEmail: 'recovered-email@example.com',
            acceptanceUrl,
            organizationName: organization.name,
            inviterEmail: user.email,
          },
        ]);
      });
    },
    120_000,
  );

  it('does not let an expired invitation writer mark its outcome unknown', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-expired-writer-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-expired-writer-org',
      }).insert(runtime.db);
      const operation = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'expired-writer@example.com',
        createdAt: EXPIRED,
        status: 'pending',
        attemptCount: 0,
      });
      let currentTime = NOW;
      const ownerToken = '00000000-0000-7000-8000-000000000077';
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => Promise.resolve([]),
          createInvitation: () => {
            currentTime = new Date(NOW.getTime() + 3 * 60_000);
            return Promise.reject(
              new ExternalAuthAdapterError('transport_outcome_unknown'),
            );
          },
        }),
        now: () => currentTime,
        createOwnerToken: () => ownerToken,
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('expired-writer-run')).toEqual([
        operation.operationId,
      ]);

      await expect(
        service.recover(operation.operationId, 'expired-writer-run'),
      ).resolves.toEqual({
        operationId: operation.operationId,
        outcome: 'lease_lost',
      });
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          operation.operationId,
        ),
      ).toMatchObject({
        status: 'in_progress',
        leaseToken: ownerToken,
        leaseExpiresAt: new Date('2026-08-16T12:02:00.000Z'),
      });
    });
  }, 120_000);

  it('persists a first-write permanent invitation error and continues its claimed sibling', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-recovery-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-recovery-org',
      }).insert(runtime.db);
      const poison = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'first-write-poison@example.com',
        createdAt: new Date('2026-08-16T11:50:00.000Z'),
        status: 'pending',
        attemptCount: 0,
      });
      const sibling = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'first-write-sibling@example.com',
        createdAt: new Date('2026-08-16T11:50:01.000Z'),
        status: 'in_progress',
        attemptCount: 1,
      });
      const writes: string[] = [];
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: ({ email }) =>
            Promise.resolve(
              email === 'first-write-sibling@example.com'
                ? [
                    {
                      ...externalInvitation(
                        'external-first-write-sibling',
                        email,
                      ),
                      issuedAt: new Date('2026-08-16T11:50:02.000Z'),
                      expiresAt: new Date('2026-08-30T11:50:02.000Z'),
                    },
                  ]
                : [],
            ),
          createInvitation: ({ email }) => {
            writes.push(email);
            return Promise.reject(
              new ExternalAuthAdapterError('contract_mismatch'),
            );
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000078',
        jitter: () => 0,
      });
      const fn = createAuthSyncOperationRecoveryFunction(
        new Inngest({ id: 'argus-first-write-poison-test', isDev: true }),
        service,
        createNoopTelemetry(),
      );

      const execution = await new InngestTestEngine({ function: fn }).execute({
        events: [
          {
            id: 'first-write-poison-cron',
            name: 'inngest/scheduled.timer',
            data: { cron: '0 6 * * *' },
            ts: NOW.getTime(),
          },
        ],
      });

      expect(execution.error).toBeUndefined();
      expect(execution.result).toEqual({
        claimed: 2,
        outcomes: [
          { operationId: poison.operationId, outcome: 'failed' },
          { operationId: sibling.operationId, outcome: 'succeeded' },
        ],
      });
      expect(writes).toEqual(['first-write-poison@example.com']);
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          poison.operationId,
        ),
      ).toMatchObject({
        status: 'failed',
        attemptCount: 1,
        lastErrorCode: 'EXTERNAL_AUTH_CONTRACT_MISMATCH',
      });
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          sibling.operationId,
        ),
      ).toMatchObject({ status: 'succeeded' });
    });
  }, 120_000);

  it('rereads an expired organization mutation before updating the existing provider object', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder().insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-rename-recovery-org',
        name: 'Recovered Name',
      }).insert(runtime.db);
      const expiredOwner = randomUUID();
      const operation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: organization.id,
          action: 'organization_rename',
          resourceType: 'organization',
          resourceId: organization.id,
          attribution: {
            caller: { type: 'agent', ref: 'agent:rename-recovery' },
            authorityUserId: user.id,
            authenticationMode: 'claimed_agent',
          },
          idempotencyKey: 'recover-organization-rename',
          requestHash: Buffer.alloc(32, 9),
          leaseToken: expiredOwner,
          leaseExpiresAt: EXPIRED,
          now: new Date('2026-08-16T11:58:00.000Z'),
        },
      );
      await runtime.db
        .updateTable('auth_sync_operations')
        .set({ status: 'in_progress', attempt_count: 1 })
        .where('id', '=', operation.id)
        .executeTakeFirstOrThrow();
      const calls: string[] = [];
      const externalAuth = createExternalAuthStub({
        getOrganizationByExternalId: (externalId) => {
          calls.push(`read:${externalId}`);
          return Promise.resolve({
            externalAuthId: organization.external_auth_id!,
            externalId: organization.id,
            name: 'Old Name',
            updatedAt: new Date('2026-08-16T11:30:00.000Z'),
          });
        },
        updateOrganization: ({ externalAuthId, name }) => {
          calls.push(`write:${externalAuthId}:${name}`);
          return Promise.resolve({
            externalAuthId,
            externalId: organization.id,
            name,
            updatedAt: NOW,
          });
        },
      });
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth,
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000098',
        jitter: () => 0,
      });

      const ids = await service.claimDueOperations('rename-run');
      expect(ids).toEqual([operation.id]);
      await expect(
        service.recover(operation.id, 'rename-run'),
      ).resolves.toEqual({
        operationId: operation.id,
        outcome: 'succeeded',
      });
      expect(calls).toEqual([
        `read:${organization.id}`,
        `write:${organization.external_auth_id}:Recovered Name`,
      ]);
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, operation.id),
      ).toMatchObject({ status: 'succeeded', attemptCount: 2 });
      await expect(
        runtime.db
          .selectFrom('audit_events')
          .select([
            'actor_type',
            'actor_ref',
            'authority_user_id',
            'authentication_mode',
          ])
          .where('action', '=', 'organization.rename_recovered')
          .where('resource_id', '=', organization.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({
        actor_type: 'agent',
        actor_ref: 'agent:rename-recovery',
        authority_user_id: user.id,
        authentication_mode: 'claimed_agent',
      });
    });
  }, 120_000);

  it('finalizes a pending organization rename without a provider write when the provider is already converged', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder().insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-converged-rename-org',
        name: 'Already Converged',
      }).insert(runtime.db);
      const operation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: organization.id,
          action: 'organization_rename',
          resourceType: 'organization',
          resourceId: organization.id,
          attribution: {
            caller: { type: 'user', userId: user.id },
            authorityUserId: user.id,
            authenticationMode: 'direct_user',
          },
          idempotencyKey: 'recover-converged-organization-rename',
          requestHash: Buffer.alloc(32, 10),
          leaseToken: randomUUID(),
          leaseExpiresAt: EXPIRED,
          now: new Date('2026-08-16T11:58:00.000Z'),
        },
      );
      let writes = 0;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getOrganizationByExternalId: () =>
            Promise.resolve({
              externalAuthId: organization.external_auth_id!,
              externalId: organization.id,
              name: organization.name,
              updatedAt: NOW,
            }),
          updateOrganization: () => {
            writes += 1;
            throw new Error('an already-converged rename must not write');
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000099',
      });

      expect(await service.claimDueOperations('converged-rename-run')).toEqual([
        operation.id,
      ]);
      await expect(
        service.recover(operation.id, 'converged-rename-run'),
      ).resolves.toEqual({ operationId: operation.id, outcome: 'succeeded' });
      expect(writes).toBe(0);
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, operation.id),
      ).toMatchObject({
        status: 'succeeded',
        attemptCount: 0,
        leaseToken: null,
      });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'correlation_id'])
          .where('correlation_id', '=', operation.id)
          .execute(),
      ).toEqual([
        {
          action: 'organization.rename_recovered',
          correlation_id: operation.id,
        },
      ]);
    });
  }, 120_000);

  it('does not finalize a recovered rename after the organization lifecycle changes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder().insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-rename-state-race-org',
        name: 'Already Converged',
      }).insert(runtime.db);
      const operation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: organization.id,
          action: 'organization_rename',
          resourceType: 'organization',
          resourceId: organization.id,
          attribution: {
            caller: { type: 'user', userId: user.id },
            authorityUserId: user.id,
            authenticationMode: 'direct_user',
          },
          idempotencyKey: 'recover-organization-rename-state-race',
          requestHash: Buffer.alloc(32, 19),
          leaseToken: randomUUID(),
          leaseExpiresAt: EXPIRED,
          now: EXPIRED,
        },
      );
      await runtime.db
        .updateTable('auth_sync_operations')
        .set({ status: 'in_progress', attempt_count: 1 })
        .where('id', '=', operation.id)
        .executeTakeFirstOrThrow();
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getOrganizationByExternalId: async () => {
            await runtime.db
              .updateTable('organizations')
              .set({
                status: 'disabled',
                status_changed_at: NOW,
                updated_at: NOW,
              })
              .where('id', '=', organization.id)
              .executeTakeFirstOrThrow();
            return {
              externalAuthId: organization.external_auth_id!,
              externalId: organization.id,
              name: organization.name,
              updatedAt: NOW,
            };
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000079',
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('rename-state-race-run')).toEqual(
        [operation.id],
      );

      await expect(
        service.recover(operation.id, 'rename-state-race-run'),
      ).resolves.toEqual({ operationId: operation.id, outcome: 'lease_lost' });
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, operation.id),
      ).toMatchObject({ status: 'in_progress' });
    });
  }, 120_000);

  it('does not terminally fail recovery after its exact resource lifecycle changes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-failure-lock-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-failure-lock-org',
      }).insert(runtime.db);
      const operation = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'failure-lock@example.com',
        createdAt: EXPIRED,
        status: 'pending',
        attemptCount: 0,
      });
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: async () => {
            await runtime.db
              .updateTable('organization_invitations')
              .set({
                status: 'failed',
                status_changed_at: NOW,
                updated_at: NOW,
              })
              .where('id', '=', operation.invitationId)
              .executeTakeFirstOrThrow();
            throw new ExternalAuthAdapterError('contract_mismatch');
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000080',
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('failure-lock-run')).toEqual([
        operation.operationId,
      ]);

      await expect(
        service.recover(operation.operationId, 'failure-lock-run'),
      ).resolves.toEqual({
        operationId: operation.operationId,
        outcome: 'lease_lost',
      });
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          operation.operationId,
        ),
      ).toMatchObject({ status: 'pending' });
    });
  }, 120_000);

  it('retains every generic failure fence when the action-specific local intent drifts', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const scenarios: Array<{ action: AuthSyncAction; operationId: string }> =
        [];
      const add = (action: AuthSyncAction, operationId: string) => {
        scenarios.push({ action, operationId });
      };

      for (const action of [
        'organization_setup' as const,
        'organization_rename' as const,
      ]) {
        const user = await userBuilder().insert(runtime.db);
        const organization = await organizationBuilder({
          createdBy: user.id,
          status: action === 'organization_setup' ? 'active' : 'disabled',
        }).insert(runtime.db);
        const operation = await reserveRecoveryDriftOperation(runtime.db, {
          orgId: organization.id,
          action,
          resourceType: 'organization',
          resourceId: organization.id,
          userId: user.id,
        });
        add(action, operation.id);
      }

      const membershipDrifts = [
        {
          action: 'membership_activate' as const,
          role: 'member' as const,
          status: 'inactive' as const,
        },
        {
          action: 'membership_promote' as const,
          role: 'admin' as const,
          status: 'active' as const,
        },
        {
          action: 'membership_demote' as const,
          role: 'admin' as const,
          status: 'active' as const,
        },
        {
          action: 'membership_deactivate' as const,
          role: 'member' as const,
          status: 'active' as const,
        },
      ];
      for (const scenario of membershipDrifts) {
        const user = await userBuilder().insert(runtime.db);
        const organization = await organizationBuilder({
          createdBy: user.id,
        }).insert(runtime.db);
        const membership = await membershipBuilder({
          orgId: organization.id,
          userId: user.id,
          role: scenario.role,
          status: scenario.status,
        }).insert(runtime.db);
        const operation = await reserveRecoveryDriftOperation(runtime.db, {
          orgId: organization.id,
          action: scenario.action,
          resourceType: 'membership',
          resourceId: membership.id,
          userId: user.id,
        });
        add(scenario.action, operation.id);
      }

      const invitationUser = await userBuilder().insert(runtime.db);
      const invitationOrganization = await organizationBuilder({
        createdBy: invitationUser.id,
      }).insert(runtime.db);
      const issue = await insertIssuingInvitationOperation(runtime.db, {
        orgId: invitationOrganization.id,
        userId: invitationUser.id,
        email: 'failure-drift-issue@example.com',
        createdAt: EXPIRED,
        status: 'pending',
        attemptCount: 0,
      });
      await runtime.db
        .updateTable('organization_invitations')
        .set({ status: 'failed', status_changed_at: NOW, updated_at: NOW })
        .where('id', '=', issue.invitationId)
        .executeTakeFirstOrThrow();
      add('invitation_issue', issue.operationId);

      for (const scenario of [
        { action: 'invitation_accept' as const, status: 'revoked' as const },
        { action: 'invitation_decline' as const, status: 'pending' as const },
        { action: 'invitation_revoke' as const, status: 'pending' as const },
      ]) {
        const invitation = await invitationBuilder({
          orgId: invitationOrganization.id,
          invitedBy: invitationUser.id,
          email: `failure-drift-${scenario.action}@example.com`,
          statusChangedAt: EXPIRED,
        }).insert(runtime.db);
        await runtime.db
          .updateTable('organization_invitations')
          .set({
            status: scenario.status,
            status_changed_at: scenario.status === 'pending' ? EXPIRED : NOW,
            updated_at: NOW,
          })
          .where('id', '=', invitation.id)
          .executeTakeFirstOrThrow();
        const operation = await reserveRecoveryDriftOperation(runtime.db, {
          orgId: invitationOrganization.id,
          action: scenario.action,
          resourceType: 'invitation',
          resourceId: invitation.id,
          userId: invitationUser.id,
        });
        add(scenario.action, operation.id);
      }

      const predecessor = await invitationBuilder({
        orgId: invitationOrganization.id,
        invitedBy: invitationUser.id,
        email: 'failure-drift-invitation-resend@example.com',
        statusChangedAt: EXPIRED,
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_invitations')
        .set({
          status: 'revoked',
          status_changed_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .where('id', '=', predecessor.id)
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('organization_invitations')
        .values({
          external_auth_id: null,
          org_id: invitationOrganization.id,
          email: predecessor.email,
          role: predecessor.role,
          status: 'failed',
          invited_by: invitationUser.id,
          expires_at: null,
          supersedes_invitation_id: predecessor.id,
          status_changed_at: NOW,
          status_changed_by: invitationUser.id,
          created_at: EXPIRED,
          updated_at: NOW,
        })
        .executeTakeFirstOrThrow();
      const resend = await reserveRecoveryDriftOperation(runtime.db, {
        orgId: invitationOrganization.id,
        action: 'invitation_resend',
        resourceType: 'invitation',
        resourceId: predecessor.id,
        userId: invitationUser.id,
      });
      add('invitation_resend', resend.id);

      const activeUser = await userBuilder({ status: 'active' }).insert(
        runtime.db,
      );
      const userDisable = await reserveRecoveryDriftOperation(runtime.db, {
        orgId: null,
        action: 'user_disable',
        resourceType: 'user',
        resourceId: activeUser.id,
        supportRef: 'support-failure-drift',
      });
      add('user_disable', userDisable.id);

      let providerCalls = 0;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listMemberships: () => {
            providerCalls += 1;
            return Promise.reject(
              new ExternalAuthAdapterError('contract_mismatch'),
            );
          },
          listInvitations: () => {
            providerCalls += 1;
            return Promise.reject(
              new ExternalAuthAdapterError('contract_mismatch'),
            );
          },
          getOrganizationByExternalId: () => {
            providerCalls += 1;
            return Promise.reject(
              new ExternalAuthAdapterError('contract_mismatch'),
            );
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000081',
        jitter: () => 0,
      });
      expect(
        await service.claimDueOperations('failure-drift-matrix-run'),
      ).toHaveLength(scenarios.length);

      const outcomes = [];
      for (const scenario of scenarios) {
        outcomes.push({
          action: scenario.action,
          result: await service.recover(
            scenario.operationId,
            'failure-drift-matrix-run',
          ),
        });
      }
      expect(outcomes).toEqual(
        scenarios.map((scenario) => ({
          action: scenario.action,
          result: {
            operationId: scenario.operationId,
            outcome: 'lease_lost',
          },
        })),
      );
      const persisted = [];
      for (const scenario of scenarios) {
        persisted.push({
          action: scenario.action,
          status: (
            await authSyncOperationLifecycle.findById(
              runtime.db,
              scenario.operationId,
            )
          )?.status,
        });
      }
      expect(persisted).toEqual(
        scenarios.map(({ action }) => ({ action, status: 'pending' })),
      );
      expect(providerCalls).toBe(3);
    });
  }, 120_000);

  it('recovers membership grant and restriction actions only after exact bound membership reads', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const creator = await userBuilder().insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: creator.id,
        externalAuthId: 'external-membership-recovery-org',
      }).insert(runtime.db);
      const scenarios = [
        {
          action: 'membership_activate' as const,
          localRole: 'member' as const,
          localStatus: 'active' as const,
          externalRole: 'member',
          externalStatus: 'active' as const,
          expectedRole: 'member',
          expectedStatus: 'active' as const,
        },
        {
          action: 'membership_promote' as const,
          localRole: 'member' as const,
          localStatus: 'active' as const,
          externalRole: 'member',
          externalStatus: 'active' as const,
          expectedRole: 'admin',
          expectedStatus: 'active' as const,
        },
        {
          action: 'membership_demote' as const,
          localRole: 'member' as const,
          localStatus: 'active' as const,
          externalRole: 'admin',
          externalStatus: 'active' as const,
          expectedRole: 'member',
          expectedStatus: 'active' as const,
        },
        {
          action: 'membership_deactivate' as const,
          localRole: 'member' as const,
          localStatus: 'inactive' as const,
          externalRole: 'member',
          externalStatus: 'active' as const,
          expectedRole: 'member',
          expectedStatus: 'inactive' as const,
        },
      ];
      const records: Array<{
        scenario: (typeof scenarios)[number];
        user: { id: string; external_auth_id: string };
        membership: {
          id: string;
          external_auth_id: string;
          role: string;
        };
        operation: { id: string };
      }> = [];
      const providerState = new Map<
        string,
        { role: string; status: 'active' | 'inactive' | 'pending' }
      >();
      for (const [index, scenario] of scenarios.entries()) {
        const user = await userBuilder({
          externalAuthId: `external-membership-user-${index}`,
        }).insert(runtime.db);
        const membership = await membershipBuilder({
          orgId: organization.id,
          userId: user.id,
          externalAuthId: `external-membership-${index}`,
          role: scenario.localRole,
          status: scenario.localStatus,
        }).insert(runtime.db);
        providerState.set(membership.external_auth_id, {
          role: scenario.externalRole,
          status: scenario.externalStatus,
        });
        const operation = await insertExpiredOperation(runtime.db, {
          orgId: organization.id,
          userId: creator.id,
          action: scenario.action,
          resourceType: 'membership',
          resourceId: membership.id,
          idempotencyKey: `recover-${scenario.action}`,
        });
        records.push({ scenario, user, membership, operation });
      }
      const calls: string[] = [];
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listMemberships: ({ externalUserId }) => {
            const record = records.find(
              ({ user }) => user.external_auth_id === externalUserId,
            )!;
            const state = providerState.get(
              record.membership.external_auth_id,
            )!;
            calls.push(`read:${record.membership.external_auth_id}`);
            return Promise.resolve([
              {
                externalAuthId: record.membership.external_auth_id,
                externalOrgId: organization.external_auth_id!,
                externalUserId: record.user.external_auth_id,
                role: state.role,
                status: state.status,
                updatedAt: NOW,
              },
            ]);
          },
          updateMembership: ({ externalMembershipId, role }) => {
            calls.push(`write:${externalMembershipId}:${role}`);
            const record = records.find(
              ({ membership }) =>
                membership.external_auth_id === externalMembershipId,
            )!;
            providerState.set(externalMembershipId, {
              role,
              status: 'active',
            });
            return Promise.resolve({
              externalAuthId: externalMembershipId,
              externalOrgId: organization.external_auth_id!,
              externalUserId: record.user.external_auth_id,
              role,
              status: 'active' as const,
              updatedAt: NOW,
            });
          },
          deactivateMembership: (externalMembershipId) => {
            calls.push(`write:${externalMembershipId}:inactive`);
            const record = records.find(
              ({ membership }) =>
                membership.external_auth_id === externalMembershipId,
            )!;
            providerState.set(externalMembershipId, {
              role: record.membership.role,
              status: 'inactive',
            });
            return Promise.resolve({
              externalAuthId: externalMembershipId,
              externalOrgId: organization.external_auth_id!,
              externalUserId: record.user.external_auth_id,
              role: record.membership.role,
              status: 'inactive' as const,
              updatedAt: NOW,
            });
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000092',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('membership-run')).toHaveLength(
        4,
      );
      for (const record of records) {
        await expect(
          service.recover(record.operation.id, 'membership-run'),
        ).resolves.toEqual({
          operationId: record.operation.id,
          outcome: 'succeeded',
        });
      }
      expect(calls).toEqual([
        'read:external-membership-0',
        'read:external-membership-1',
        'write:external-membership-1:admin',
        'read:external-membership-2',
        'write:external-membership-2:member',
        'read:external-membership-3',
        'write:external-membership-3:inactive',
      ]);
      for (const record of records) {
        expect(
          await runtime.db
            .selectFrom('organization_memberships')
            .select(['role', 'status'])
            .where('id', '=', record.membership.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({
          role: record.scenario.expectedRole,
          status: record.scenario.expectedStatus,
        });
        expect(
          await authSyncOperationLifecycle.findById(
            runtime.db,
            record.operation.id,
          ),
        ).toMatchObject({
          status: 'succeeded',
          attemptCount:
            record.scenario.action === 'membership_activate' ? 1 : 2,
        });
      }
    });
  }, 120_000);

  it('recovers a final-admin restriction while retaining the disabled organization local admin anchor', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-final-admin-recovery-user',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-final-admin-recovery-org',
        status: 'disabled',
      }).insert(runtime.db);
      const membership = await membershipBuilder({
        orgId: organization.id,
        userId: user.id,
        externalAuthId: 'external-final-admin-recovery-membership',
        role: 'admin',
        status: 'active',
      }).insert(runtime.db);
      const operation = await insertExpiredOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        action: 'membership_deactivate',
        resourceType: 'membership',
        resourceId: membership.id,
        idempotencyKey: 'recover-final-admin-restriction',
      });
      let deactivateCalls = 0;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listMemberships: () =>
            Promise.resolve([
              {
                externalAuthId: membership.external_auth_id,
                externalOrgId: organization.external_auth_id!,
                externalUserId: user.external_auth_id,
                role: 'admin',
                status: 'active' as const,
                updatedAt: NOW,
              },
            ]),
          deactivateMembership: () => {
            deactivateCalls += 1;
            return Promise.resolve({
              externalAuthId: membership.external_auth_id,
              externalOrgId: organization.external_auth_id!,
              externalUserId: user.external_auth_id,
              role: 'admin',
              status: 'inactive' as const,
              updatedAt: NOW,
            });
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000085',
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('final-admin-run')).toEqual([
        operation.id,
      ]);

      await expect(
        service.recover(operation.id, 'final-admin-run'),
      ).resolves.toEqual({ operationId: operation.id, outcome: 'succeeded' });
      expect(deactivateCalls).toBe(1);
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select(['role', 'status'])
          .where('id', '=', membership.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ role: 'admin', status: 'active' });
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('status')
          .where('id', '=', organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'disabled' });
    });
  }, 120_000);

  // Fails if someone revokes whatever WorkOS holds that is not revoked: it
  // revokes only a pending invitation, so an accepted one was refused every
  // day as a failed write (dev), and an expired one needs none.
  it.each([
    {
      held: 'pending' as const,
      writes: true,
      outcome: 'succeeded',
    },
    { held: 'expired' as const, writes: false, outcome: 'succeeded' },
    { held: 'accepted' as const, writes: false, outcome: 'operator_required' },
  ])(
    'recovers restrictive invitation actions held $held in WorkOS by rereading their exact bound provider invitations',
    async ({ held, writes, outcome }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const user = await userBuilder({
          externalAuthId: 'external-invitation-restriction-user',
        }).insert(runtime.db);
        const organization = await organizationBuilder({
          createdBy: user.id,
          externalAuthId: 'external-invitation-restriction-org',
        }).insert(runtime.db);
        const records: Array<{
          action: 'invitation_decline' | 'invitation_revoke';
          invitation: {
            id: string;
            external_auth_id: string | null;
            email: string;
            role: string;
            expires_at: Date | null;
          };
          operation: { id: string };
        }> = [];
        for (const action of [
          'invitation_decline' as const,
          'invitation_revoke' as const,
        ]) {
          const invitation = await invitationBuilder({
            orgId: organization.id,
            invitedBy: user.id,
            email: `${action}@example.com`,
            externalAuthId: `external-${action}`,
            statusChangedAt: EXPIRED,
          }).insert(runtime.db);
          await runtime.db
            .updateTable('organization_invitations')
            .set({
              status: action === 'invitation_decline' ? 'declined' : 'revoked',
              updated_at: EXPIRED,
            })
            .where('id', '=', invitation.id)
            .execute();
          const operation = await runtime.db
            .insertInto('auth_sync_operations')
            .values({
              org_id: organization.id,
              action,
              resource_type: 'invitation',
              resource_id: invitation.id,
              initiator_type: 'user',
              initiator_user_id: user.id,
              initiator_ref: null,
              authority_user_id: user.id,
              idempotency_key: `recover-${action}`,
              request_hash: Buffer.alloc(32, 6),
              status: 'in_progress',
              attempt_count: 1,
              next_attempt_at: EXPIRED,
              lease_token: randomUUID(),
              lease_expires_at: EXPIRED,
              status_changed_at: EXPIRED,
              status_changed_by: user.id,
              created_at: EXPIRED,
              updated_at: EXPIRED,
            })
            .returningAll()
            .executeTakeFirstOrThrow();
          records.push({ action, invitation, operation });
        }
        const calls: string[] = [];
        const service = createAuthSyncOperationRecoveryService({
          database: runtime.db,
          externalAuth: createExternalAuthStub({
            listInvitations: ({ email }) => {
              const record = records.find(
                ({ invitation }) => invitation.email === email,
              )!;
              calls.push(`read:${record.invitation.external_auth_id}`);
              return Promise.resolve([
                {
                  externalAuthId: record.invitation.external_auth_id!,
                  externalOrgId: organization.external_auth_id,
                  email: record.invitation.email,
                  role: record.invitation.role,
                  status: held,
                  issuedAt: EXPIRED,
                  expiresAt: record.invitation.expires_at!,
                  inviterExternalUserId: user.external_auth_id,
                  acceptedExternalUserId: null,
                  updatedAt: NOW,
                },
              ]);
            },
            revokeInvitation: (externalInvitationId) => {
              calls.push(`write:${externalInvitationId}:revoked`);
              const record = records.find(
                ({ invitation }) =>
                  invitation.external_auth_id === externalInvitationId,
              )!;
              return Promise.resolve({
                externalAuthId: externalInvitationId,
                externalOrgId: organization.external_auth_id,
                email: record.invitation.email,
                role: record.invitation.role,
                status: 'revoked' as const,
                issuedAt: EXPIRED,
                expiresAt: record.invitation.expires_at!,
                inviterExternalUserId: user.external_auth_id,
                acceptedExternalUserId: null,
                updatedAt: NOW,
              });
            },
          }),
          now: () => NOW,
          createOwnerToken: () => '00000000-0000-7000-8000-000000000091',
          jitter: () => 0,
        });
        expect(
          await service.claimDueOperations('invitation-restrict-run'),
        ).toHaveLength(2);
        for (const record of records) {
          await expect(
            service.recover(record.operation.id, 'invitation-restrict-run'),
          ).resolves.toMatchObject({
            operationId: record.operation.id,
            outcome,
          });
        }
        expect(calls).toEqual(
          writes
            ? [
                'read:external-invitation_decline',
                'write:external-invitation_decline:revoked',
                'read:external-invitation_revoke',
                'write:external-invitation_revoke:revoked',
              ]
            : [
                'read:external-invitation_decline',
                'read:external-invitation_revoke',
              ],
        );
      });
    },
    120_000,
  );

  it('retries safe never-sent organization setup only after read evidence and writes each missing resource once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-safe-setup-creator',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        name: 'Safe Retry Setup',
        status: 'pending_setup',
      }).insert(runtime.db);
      const workspace = await workspaceBuilder({
        orgId: organization.id,
        createdBy: user.id,
      }).insert(runtime.db);
      const asked: unknown[] = [];
      const operation = await insertTransportBeforeSendOperation(runtime.db, {
        orgId: organization.id,
        action: 'organization_setup',
        resourceType: 'organization',
        resourceId: organization.id,
        userId: user.id,
      });
      const calls: string[] = [];
      let externalOrganization: {
        externalAuthId: string;
        externalId: string;
        name: string;
        updatedAt: Date;
      } | null = null;
      let externalMembership: {
        externalAuthId: string;
        externalOrgId: string;
        externalUserId: string;
        role: 'admin';
        status: 'active';
        updatedAt: Date;
      } | null = null;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getOrganizationByExternalId: () => {
            calls.push('read:organization');
            return Promise.resolve(externalOrganization);
          },
          createOrganization: ({ externalId, name }) => {
            calls.push('write:organization');
            externalOrganization = {
              externalAuthId: 'external-safe-setup-org',
              externalId,
              name,
              updatedAt: NOW,
            };
            return Promise.resolve(externalOrganization);
          },
          listMemberships: () => {
            calls.push('read:membership');
            return Promise.resolve(
              externalMembership ? [externalMembership] : [],
            );
          },
          createMembership: ({ externalOrgId, externalUserId }) => {
            calls.push('write:membership');
            externalMembership = {
              externalAuthId: 'external-safe-setup-membership',
              externalOrgId,
              externalUserId,
              role: 'admin',
              status: 'active',
              updatedAt: NOW,
            };
            return Promise.resolve(externalMembership);
          },
        }),
        gettingIn: {
          publish: (event) => {
            asked.push(event);
            return Promise.resolve();
          },
        },
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000092',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('safe-setup-run')).toEqual([
        operation.id,
      ]);
      const scope = { orgId: organization.id, workspaceId: workspace.id };
      // Fails if someone sends the ask inside recovery again, where a failed
      // send is retried by a recovery that finds the setup done.
      await expect(
        service.recover(operation.id, 'safe-setup-run'),
      ).resolves.toEqual({
        operationId: operation.id,
        outcome: 'succeeded',
        gettingIn: { kind: 'ask', scope },
      });
      expect(asked).toEqual([]);
      expect(calls).toEqual([
        'read:organization',
        'write:organization',
        'read:membership',
        'write:membership',
      ]);
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, operation.id),
      ).toMatchObject({ status: 'succeeded' });
      await service.askGettingIn(scope);
      // Fails if someone drops getting in's ask from setup recovery, or sends
      // it with an id other than the create request's.
      expect(asked).toEqual([
        {
          name: 'brand-vault/getting-in.requested',
          id: `brand-vault-getting-in:website:${workspace.id}`,
          data: {
            schemaVersion: 1,
            orgId: organization.id,
            workspaceId: workspace.id,
            reason: 'website_saved',
            canSignUp: true,
          },
        },
      ]);
    });
  }, 120_000);

  // Fails if someone asks for getting in inside the recovery step again: a
  // retry after a failed send replays that finished step and asks for nothing.
  it('asks for getting in after a setup recovery in its own step, without recovering again', async () => {
    const operationId = randomUUID();
    const scope = { orgId: randomUUID(), workspaceId: randomUUID() };
    const asked: unknown[] = [];
    const recovery = createAuthSyncOperationRecoveryFunction(
      new Inngest({ id: 'argus-recovery-getting-in', isDev: true }),
      {
        claimDueOperations: () => {
          throw new Error('the persisted claim step must not execute again');
        },
        recover: () => {
          throw new Error('the finished recovery step must not execute again');
        },
        emailRecoveredInvitation: () => {
          throw new Error('this recovery named no invitation email');
        },
        askGettingIn: (asking) => {
          asked.push(asking);
          return Promise.resolve();
        },
      },
      createNoopTelemetry(),
    );
    const result = await new InngestTestEngine({ function: recovery }).execute({
      events: [
        {
          id: 'getting-in-recovery-cron',
          name: 'inngest/scheduled.timer',
          data: { cron: '0 6 * * *' },
          ts: NOW.getTime(),
        },
      ],
      steps: [
        {
          id: 'claim-due-operations',
          handler: () => ({
            operationIds: [operationId],
            ownerRunKey: 'getting-in-claim-run',
          }),
        },
        {
          id: `recover:${operationId}`,
          handler: () => ({
            operationId,
            outcome: 'succeeded',
            gettingIn: { kind: 'ask', scope },
          }),
        },
      ],
    });

    expect(result.error).toBeUndefined();
    expect(asked).toEqual([scope]);
    expect(result.result).toEqual({
      claimed: 1,
      outcomes: [{ operationId, outcome: 'succeeded' }],
    });
  });

  // Fails if someone skips a deleted workspace silently again, or asks for
  // getting in for it.
  it('logs and reports a recovered setup whose workspace was deleted, and asks for no getting in', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-deleted-workspace-creator',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        name: 'Deleted Workspace Setup',
        status: 'pending_setup',
      }).insert(runtime.db);
      await workspaceBuilder({
        orgId: organization.id,
        createdBy: user.id,
        deletedAt: EXPIRED,
        deletedBy: user.id,
      }).insert(runtime.db);
      const operation = await insertTransportBeforeSendOperation(runtime.db, {
        orgId: organization.id,
        action: 'organization_setup',
        resourceType: 'organization',
        resourceId: organization.id,
        userId: user.id,
      });
      const asked: unknown[] = [];
      const records: Record<string, unknown>[] = [];
      const logger = createLogger(
        { appEnv: 'dev' },
        new Writable({
          write(chunk, _encoding, callback) {
            records.push(JSON.parse((chunk as Buffer).toString()) as never);
            callback();
          },
        }),
      );
      const reported: unknown[] = [];
      const telemetry: Telemetry = {
        captureException: (error) => {
          reported.push(error);
        },
        startCheckIn: () => 'check-in',
        checkIn: () => undefined,
        flush: () => Promise.resolve(true),
      };
      const fn = createAuthSyncOperationRecoveryFunction(
        new Inngest({ id: 'argus-recovery-deleted-workspace', logger }),
        createAuthSyncOperationRecoveryService({
          database: runtime.db,
          externalAuth: createExternalAuthStub({
            getOrganizationByExternalId: () => Promise.resolve(null),
            createOrganization: ({ externalId, name }) =>
              Promise.resolve({
                externalAuthId: 'external-deleted-workspace-org',
                externalId,
                name,
                updatedAt: NOW,
              }),
            listMemberships: () => Promise.resolve([]),
            createMembership: ({ externalOrgId, externalUserId }) =>
              Promise.resolve({
                externalAuthId: 'external-deleted-workspace-membership',
                externalOrgId,
                externalUserId,
                role: 'admin',
                status: 'active',
                updatedAt: NOW,
              }),
          }),
          gettingIn: {
            publish: (event) => {
              asked.push(event);
              return Promise.resolve();
            },
          },
          now: () => NOW,
          createOwnerToken: () => '00000000-0000-7000-8000-000000000093',
          jitter: () => 0,
        }),
        telemetry,
      );

      const execution = await new InngestTestEngine({ function: fn }).execute({
        events: [
          {
            id: 'deleted-workspace-recovery-cron',
            name: 'inngest/scheduled.timer',
            data: { cron: '0 6 * * *' },
            ts: NOW.getTime(),
          },
        ],
      });

      expect(execution.error).toBeUndefined();
      expect(execution.result).toEqual({
        claimed: 1,
        outcomes: [{ operationId: operation.id, outcome: 'succeeded' }],
      });
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, operation.id),
      ).toMatchObject({ status: 'succeeded' });
      expect(asked).toEqual([]);
      expect(
        records
          .filter((record) => record.level === 50)
          .map((record) => ({
            msg: record.msg,
            operationId: record.operationId,
            type: (record.err as { type: string }).type,
          })),
      ).toEqual([
        {
          msg: 'Recovered organization setup has no workspace to get in to',
          operationId: operation.id,
          type: 'RecoveredSetupWorkspaceDeletedError',
        },
      ]);
      expect(reported).toEqual([
        expect.objectContaining({
          name: 'RecoveredSetupWorkspaceDeletedError',
        }),
      ]);
    });
  }, 120_000);

  it('keeps a repeatedly never-sent invitation issue recoverable and creates once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-safe-issue-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-safe-issue-org',
      }).insert(runtime.db);
      const inserted = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'safe-issue@example.com',
        createdAt: EXPIRED,
        status: 'in_progress',
        attemptCount: 1,
        lastErrorCode: 'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND',
      });
      const calls: string[] = [];
      let currentTime = NOW;
      let createAttempts = 0;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => {
            calls.push('read:invitation');
            return Promise.resolve([]);
          },
          createInvitation: (input) => {
            createAttempts += 1;
            calls.push('attempt:invitation');
            if (createAttempts === 1) {
              return Promise.reject(
                new ExternalAuthAdapterError('transport_before_send'),
              );
            }
            calls.push('write:invitation');
            return Promise.resolve({
              externalAuthId: 'external-safe-issued-invitation',
              externalOrgId: input.externalOrgId,
              email: input.email,
              role: input.role,
              status: 'pending' as const,
              issuedAt: EXPIRED,
              expiresAt: new Date(
                EXPIRED.getTime() + 14 * 24 * 60 * 60 * 1_000,
              ),
              inviterExternalUserId: input.inviterExternalUserId ?? null,
              acceptedExternalUserId: null,
              updatedAt: NOW,
              acceptanceUrl: 'https://example.com/accept-safe-issue',
            });
          },
        }),
        now: () => currentTime,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000093',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('safe-issue-run')).toEqual([
        inserted.operationId,
      ]);
      await expect(
        service.recover(inserted.operationId, 'safe-issue-run'),
      ).resolves.toEqual({
        operationId: inserted.operationId,
        outcome: 'rescheduled',
      });
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          inserted.operationId,
        ),
      ).toMatchObject({
        status: 'in_progress',
        attemptCount: 2,
        lastErrorCode: 'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND',
      });

      currentTime = new Date(NOW.getTime() + 5 * 60_000);
      expect(await service.claimDueOperations('safe-issue-run')).toEqual([
        inserted.operationId,
      ]);
      await expect(
        service.recover(inserted.operationId, 'safe-issue-run'),
      ).resolves.toEqual({
        operationId: inserted.operationId,
        outcome: 'succeeded',
      });
      expect(calls).toEqual([
        'read:invitation',
        'attempt:invitation',
        'read:invitation',
        'attempt:invitation',
        'write:invitation',
      ]);
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          inserted.operationId,
        ),
      ).toMatchObject({ status: 'succeeded' });
    });
  }, 120_000);

  it('consumes confirmed-never-sent evidence before retrying a provider write', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-consumed-evidence-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-consumed-evidence-org',
      }).insert(runtime.db);
      const inserted = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'consumed-evidence@example.com',
        createdAt: EXPIRED,
        status: 'in_progress',
        attemptCount: 1,
        lastErrorCode: 'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND',
      });
      const calls: string[] = [];
      let currentTime = NOW;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => {
            calls.push('read:invitation');
            return Promise.resolve([]);
          },
          createInvitation: async () => {
            calls.push('attempt:invitation');
            expect(
              await authSyncOperationLifecycle.findById(
                runtime.db,
                inserted.operationId,
              ),
            ).toMatchObject({
              status: 'in_progress',
              attemptCount: 2,
              lastErrorCode: null,
            });
            throw new Error('simulated worker crash after retry started');
          },
        }),
        now: () => currentTime,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000094',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('consume-evidence-run')).toEqual([
        inserted.operationId,
      ]);
      await expect(
        service.recover(inserted.operationId, 'consume-evidence-run'),
      ).rejects.toThrow('simulated worker crash after retry started');
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          inserted.operationId,
        ),
      ).toMatchObject({
        status: 'in_progress',
        attemptCount: 2,
        lastErrorCode: null,
      });

      currentTime = new Date(NOW.getTime() + 5 * 60_000);
      expect(await service.claimDueOperations('consume-evidence-run')).toEqual([
        inserted.operationId,
      ]);
      await expect(
        service.recover(inserted.operationId, 'consume-evidence-run'),
      ).resolves.toMatchObject({
        operationId: inserted.operationId,
        outcome: 'operator_required',
        error: { name: 'RecoveryNeedsOperatorError' },
      });
      expect(calls).toEqual([
        'read:invitation',
        'attempt:invitation',
        'read:invitation',
      ]);
    });
  }, 120_000);

  it('recovers organization setup from exact existing organization and creator-admin evidence without duplicate creates', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-setup-creator',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        name: 'Recovered Setup',
        status: 'pending_setup',
      }).insert(runtime.db);
      const operation = await runtime.db
        .insertInto('auth_sync_operations')
        .values({
          org_id: organization.id,
          action: 'organization_setup',
          resource_type: 'organization',
          resource_id: organization.id,
          initiator_type: 'user',
          initiator_user_id: user.id,
          initiator_ref: null,
          authority_user_id: user.id,
          idempotency_key: 'recover-organization-setup',
          request_hash: Buffer.alloc(32, 5),
          status: 'in_progress',
          attempt_count: 1,
          next_attempt_at: EXPIRED,
          lease_token: randomUUID(),
          lease_expires_at: EXPIRED,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const calls: string[] = [];
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getOrganizationByExternalId: (externalId) => {
            calls.push(`read-org:${externalId}`);
            return Promise.resolve({
              externalAuthId: 'external-recovered-setup-org',
              externalId: organization.id,
              name: organization.name,
              updatedAt: NOW,
            });
          },
          listMemberships: ({ externalOrgId, externalUserId }) => {
            calls.push(`read-membership:${externalOrgId}:${externalUserId}`);
            return Promise.resolve([
              {
                externalAuthId: 'external-recovered-creator-membership',
                externalOrgId,
                externalUserId: externalUserId!,
                role: 'admin',
                status: 'active' as const,
                updatedAt: NOW,
              },
            ]);
          },
          createOrganization: () => {
            throw new Error('reclaimed setup cannot blindly create');
          },
          createMembership: () => {
            throw new Error('reclaimed setup cannot blindly create');
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000090',
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('setup-run')).toEqual([
        operation.id,
      ]);
      await expect(service.recover(operation.id, 'setup-run')).resolves.toEqual(
        {
          operationId: operation.id,
          outcome: 'succeeded',
        },
      );
      expect(calls).toEqual([
        `read-org:${organization.id}`,
        `read-membership:external-recovered-setup-org:${user.external_auth_id}`,
      ]);
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select(['external_auth_id', 'status'])
          .where('id', '=', organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        external_auth_id: 'external-recovered-setup-org',
        status: 'active',
      });
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select(['external_auth_id', 'role', 'status'])
          .where('org_id', '=', organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        external_auth_id: 'external-recovered-creator-membership',
        role: 'admin',
        status: 'active',
      });
    });
  }, 120_000);

  it('keeps setup nonterminal for provider-name drift or an active organization missing its local creator-admin membership', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-setup-drift-creator',
      }).insert(runtime.db);
      const pending = await organizationBuilder({
        createdBy: user.id,
        name: 'Pending Local Name',
        status: 'pending_setup',
      }).insert(runtime.db);
      const activeUser = await userBuilder({
        externalAuthId: 'external-active-missing-membership-creator',
      }).insert(runtime.db);
      const active = await organizationBuilder({
        createdBy: activeUser.id,
        name: 'Active Local Name',
        externalAuthId: 'external-active-missing-membership-org',
      }).insert(runtime.db);
      const operations = [];
      for (const [organization, creator, key] of [
        [pending, user, 'recover-setup-name-drift'],
        [active, activeUser, 'recover-setup-missing-local-membership'],
      ] as const) {
        operations.push(
          await runtime.db
            .insertInto('auth_sync_operations')
            .values({
              org_id: organization.id,
              action: 'organization_setup',
              resource_type: 'organization',
              resource_id: organization.id,
              initiator_type: 'user',
              initiator_user_id: creator.id,
              initiator_ref: null,
              authority_user_id: creator.id,
              idempotency_key: key,
              request_hash: Buffer.alloc(32, 6),
              status: 'in_progress',
              attempt_count: 1,
              next_attempt_at: EXPIRED,
              lease_token: randomUUID(),
              lease_expires_at: EXPIRED,
              status_changed_at: EXPIRED,
              status_changed_by: creator.id,
              created_at: EXPIRED,
              updated_at: EXPIRED,
            })
            .returningAll()
            .executeTakeFirstOrThrow(),
        );
      }
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getOrganizationByExternalId: (externalId) =>
            Promise.resolve({
              externalAuthId:
                externalId === pending.id
                  ? 'external-pending-name-drift-org'
                  : active.external_auth_id!,
              externalId,
              name:
                externalId === pending.id
                  ? 'Different Provider Name'
                  : active.name,
              updatedAt: NOW,
            }),
          listMemberships: ({ externalOrgId, externalUserId }) =>
            Promise.resolve([
              {
                externalAuthId: `external-membership-${externalOrgId}`,
                externalOrgId,
                externalUserId: externalUserId!,
                role: 'admin' as const,
                status: 'active' as const,
                updatedAt: NOW,
              },
            ]),
          createOrganization: () => {
            throw new Error('ambiguous setup must not create organization');
          },
          createMembership: () => {
            throw new Error('ambiguous setup must not create membership');
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000084',
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('setup-drift-run')).toEqual(
        operations.map(({ id }) => id),
      );
      // WorkOS's other name is a refusal; the missing local membership, drift.
      const errorNames = [
        'RecoveryNeedsOperatorError',
        'RecoveryEvidenceDriftError',
      ];
      for (const [index, operation] of operations.entries()) {
        await expect(
          service.recover(operation.id, 'setup-drift-run'),
        ).resolves.toMatchObject({
          operationId: operation.id,
          outcome: 'operator_required',
          error: { name: errorNames[index] },
        });
        expect(
          await authSyncOperationLifecycle.findById(runtime.db, operation.id),
        ).toMatchObject({ status: 'in_progress', leaseToken: null });
      }
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .where('org_id', '=', active.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '0' });
    });
  }, 120_000);

  it('stops composite recovery before its next provider call when another owner reclaims the lease between stages', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-stage-race-creator',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        name: 'Stage Race',
        status: 'pending_setup',
      }).insert(runtime.db);
      const operation = await runtime.db
        .insertInto('auth_sync_operations')
        .values({
          org_id: organization.id,
          action: 'organization_setup',
          resource_type: 'organization',
          resource_id: organization.id,
          initiator_type: 'user',
          initiator_user_id: user.id,
          initiator_ref: null,
          authority_user_id: user.id,
          idempotency_key: 'recover-stage-race',
          request_hash: Buffer.alloc(32, 1),
          status: 'in_progress',
          attempt_count: 1,
          next_attempt_at: EXPIRED,
          lease_token: randomUUID(),
          lease_expires_at: EXPIRED,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      let currentTime = NOW;
      const calls: string[] = [];
      const freshOwner = '00000000-0000-7000-8000-000000000086';
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getOrganizationByExternalId: async () => {
            calls.push('read-organization');
            currentTime = new Date(NOW.getTime() + 3 * 60_000);
            const reclaimed = await runtime.db.transaction().execute((tx) =>
              authSyncOperationLifecycle.claimDueOperations(tx, {
                now: currentTime,
                limit: 50,
                ownerToken: freshOwner,
                leaseExpiresAt: new Date(currentTime.getTime() + 2 * 60_000),
              }),
            );
            expect(reclaimed.map(({ id }) => id)).toEqual([operation.id]);
            return {
              externalAuthId: 'external-stage-race-org',
              externalId: organization.id,
              name: organization.name,
              updatedAt: currentTime,
            };
          },
          listMemberships: () => {
            calls.push('read-membership');
            return Promise.resolve([]);
          },
        }),
        now: () => currentTime,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000085',
      });
      expect(await service.claimDueOperations('stage-race-run')).toEqual([
        operation.id,
      ]);

      await expect(
        service.recover(operation.id, 'stage-race-run'),
      ).resolves.toEqual({ operationId: operation.id, outcome: 'lease_lost' });
      expect(calls).toEqual(['read-organization']);
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, operation.id),
      ).toMatchObject({ leaseToken: freshOwner, status: 'in_progress' });
    });
  }, 120_000);

  it('retries a safe never-sent invitation acceptance after pending provider evidence and accepts once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const inviter = await userBuilder({
        externalAuthId: 'external-safe-accept-inviter',
      }).insert(runtime.db);
      const invitee = await userBuilder({
        externalAuthId: 'external-safe-accept-invitee',
        email: 'safe-accept@example.com',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: inviter.id,
        externalAuthId: 'external-safe-accept-org',
      }).insert(runtime.db);
      const invitation = await invitationBuilder({
        orgId: organization.id,
        invitedBy: inviter.id,
        email: invitee.email,
        externalAuthId: 'external-safe-accept-invitation',
        statusChangedAt: EXPIRED,
      }).insert(runtime.db);
      const operation = await insertTransportBeforeSendOperation(runtime.db, {
        orgId: organization.id,
        action: 'invitation_accept',
        resourceType: 'invitation',
        resourceId: invitation.id,
        userId: invitee.id,
      });
      const calls: string[] = [];
      let accepted = false;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => {
            calls.push('read:invitation');
            return Promise.resolve([
              {
                externalAuthId: invitation.external_auth_id!,
                externalOrgId: organization.external_auth_id,
                email: invitation.email,
                role: invitation.role,
                status: accepted ? ('accepted' as const) : ('pending' as const),
                issuedAt: EXPIRED,
                expiresAt: invitation.expires_at!,
                inviterExternalUserId: inviter.external_auth_id,
                acceptedExternalUserId: accepted
                  ? invitee.external_auth_id
                  : null,
                updatedAt: NOW,
              },
            ]);
          },
          acceptInvitation: () => {
            calls.push('write:accept');
            accepted = true;
            return Promise.resolve({
              externalAuthId: invitation.external_auth_id!,
              externalOrgId: organization.external_auth_id,
              email: invitation.email,
              role: invitation.role,
              status: 'accepted' as const,
              issuedAt: EXPIRED,
              expiresAt: invitation.expires_at!,
              inviterExternalUserId: inviter.external_auth_id,
              acceptedExternalUserId: invitee.external_auth_id,
              updatedAt: NOW,
            });
          },
          listMemberships: () => {
            calls.push('read:membership');
            return Promise.resolve([
              {
                externalAuthId: 'external-safe-accept-membership',
                externalOrgId: organization.external_auth_id!,
                externalUserId: invitee.external_auth_id,
                role: invitation.role,
                status: 'active' as const,
                updatedAt: NOW,
              },
            ]);
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000094',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('safe-accept-run')).toEqual([
        operation.id,
      ]);
      await expect(
        service.recover(operation.id, 'safe-accept-run'),
      ).resolves.toEqual({ operationId: operation.id, outcome: 'succeeded' });
      expect(calls).toEqual([
        'read:invitation',
        'write:accept',
        'read:membership',
      ]);
    });
  }, 120_000);

  it.each([
    {
      label: 'impersonated user',
      initiatorType: 'support' as const,
      initiatorRef: 'staff@example.com',
      authenticationMode: 'impersonated_user' as const,
    },
    {
      label: 'claimed agent',
      initiatorType: 'agent' as const,
      initiatorRef: 'agent_reg_delegated_acceptance',
      authenticationMode: 'claimed_agent' as const,
    },
  ])(
    'recovers an ambiguous $label invitation acceptance through its durable authority',
    async ({ initiatorType, initiatorRef, authenticationMode }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const externalAuthOrgId = `external-${initiatorType}-acceptance-org`;
        const externalAuthInvitationId = `external-${initiatorType}-accepted-invitation`;
        const invitationExpiresAt = new Date(
          EXPIRED.getTime() + 14 * 24 * 60 * 60 * 1_000,
        );
        const inviter = await userBuilder().insert(runtime.db);
        const invitee = await userBuilder({
          externalAuthId: `external-${initiatorType}-acceptance-authority`,
          email: `${initiatorType}-acceptance@example.com`,
        }).insert(runtime.db);
        const organization = await organizationBuilder({
          createdBy: inviter.id,
          externalAuthId: externalAuthOrgId,
        }).insert(runtime.db);
        const invitation = await invitationBuilder({
          orgId: organization.id,
          invitedBy: inviter.id,
          email: invitee.email,
          externalAuthId: externalAuthInvitationId,
          statusChangedAt: EXPIRED,
        }).insert(runtime.db);
        const operation = await runtime.db
          .insertInto('auth_sync_operations')
          .values({
            org_id: organization.id,
            action: 'invitation_accept',
            resource_type: 'invitation',
            resource_id: invitation.id,
            initiator_type: initiatorType,
            initiator_user_id: null,
            initiator_ref: initiatorRef,
            authority_user_id: invitee.id,
            idempotency_key: `recover-${initiatorType}-acceptance`,
            request_hash: Buffer.alloc(32, 42),
            status: 'outcome_unknown',
            attempt_count: 1,
            last_error_code: 'EXTERNAL_AUTH_OUTCOME_UNKNOWN',
            next_attempt_at: EXPIRED,
            lease_token: null,
            lease_expires_at: null,
            status_changed_at: EXPIRED,
            status_changed_by: invitee.id,
            created_at: EXPIRED,
            updated_at: EXPIRED,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        const ownerToken = randomUUID();
        const service = createAuthSyncOperationRecoveryService({
          database: runtime.db,
          externalAuth: createExternalAuthStub({
            listInvitations: () =>
              Promise.resolve([
                {
                  externalAuthId: externalAuthInvitationId,
                  externalOrgId: organization.external_auth_id,
                  email: invitation.email,
                  role: invitation.role,
                  status: 'accepted' as const,
                  issuedAt: EXPIRED,
                  expiresAt: invitationExpiresAt,
                  inviterExternalUserId: inviter.external_auth_id,
                  acceptedExternalUserId: invitee.external_auth_id,
                  updatedAt: NOW,
                },
              ]),
            listMemberships: () =>
              Promise.resolve([
                {
                  externalAuthId: `external-${initiatorType}-membership`,
                  externalOrgId: externalAuthOrgId,
                  externalUserId: invitee.external_auth_id,
                  role: invitation.role,
                  status: 'active' as const,
                  updatedAt: NOW,
                },
              ]),
          }),
          now: () => NOW,
          createOwnerToken: () => ownerToken,
          jitter: () => 0,
        });

        expect(
          await service.claimDueOperations(`${initiatorType}-run`),
        ).toEqual([operation.id]);
        await expect(
          service.recover(operation.id, `${initiatorType}-run`),
        ).resolves.toEqual({ operationId: operation.id, outcome: 'succeeded' });
        await expect(
          authSyncOperationLifecycle.findById(runtime.db, operation.id),
        ).resolves.toMatchObject({ status: 'succeeded' });
        await expect(
          runtime.db
            .selectFrom('organization_invitations')
            .select('status')
            .where('id', '=', invitation.id)
            .executeTakeFirstOrThrow(),
        ).resolves.toEqual({ status: 'accepted' });
        await expect(
          runtime.db
            .selectFrom('organization_memberships')
            .select(['external_auth_id', 'user_id', 'role', 'status'])
            .where('org_id', '=', organization.id)
            .where('user_id', '=', invitee.id)
            .executeTakeFirstOrThrow(),
        ).resolves.toEqual({
          external_auth_id: `external-${initiatorType}-membership`,
          user_id: invitee.id,
          role: invitation.role,
          status: 'active',
        });
        await expect(
          runtime.db
            .selectFrom('audit_events')
            .select([
              'actor_type',
              'actor_ref',
              'authority_user_id',
              'authentication_mode',
            ])
            .where('action', '=', 'invitation.accept_recovered')
            .where('correlation_id', '=', operation.id)
            .executeTakeFirstOrThrow(),
        ).resolves.toEqual({
          actor_type: initiatorType,
          actor_ref: initiatorRef,
          authority_user_id: invitee.id,
          authentication_mode: authenticationMode,
        });
      });
    },
    120_000,
  );

  it('retries a safe never-sent resend successor only after provider reads and creates once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-safe-resend-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-safe-resend-org',
      }).insert(runtime.db);
      const predecessor = await invitationBuilder({
        orgId: organization.id,
        invitedBy: user.id,
        email: 'safe-resend@example.com',
        externalAuthId: 'external-safe-resend-predecessor',
        statusChangedAt: EXPIRED,
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_invitations')
        .set({ status: 'revoked', updated_at: EXPIRED })
        .where('id', '=', predecessor.id)
        .executeTakeFirstOrThrow();
      const successor = await runtime.db
        .insertInto('organization_invitations')
        .values({
          external_auth_id: null,
          org_id: organization.id,
          email: predecessor.email,
          role: predecessor.role,
          status: 'issuing',
          invited_by: user.id,
          expires_at: null,
          supersedes_invitation_id: predecessor.id,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const operation = await insertTransportBeforeSendOperation(runtime.db, {
        orgId: organization.id,
        action: 'invitation_resend',
        resourceType: 'invitation',
        resourceId: predecessor.id,
        userId: user.id,
      });
      const calls: string[] = [];
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => {
            calls.push('read:invitations');
            return Promise.resolve([
              {
                externalAuthId: predecessor.external_auth_id!,
                externalOrgId: organization.external_auth_id,
                email: predecessor.email,
                role: predecessor.role,
                status: 'revoked' as const,
                issuedAt: EXPIRED,
                expiresAt: predecessor.expires_at!,
                inviterExternalUserId: user.external_auth_id,
                acceptedExternalUserId: null,
                updatedAt: NOW,
              },
            ]);
          },
          createInvitation: (input) => {
            calls.push('write:successor');
            return Promise.resolve({
              externalAuthId: 'external-safe-resend-successor',
              externalOrgId: input.externalOrgId,
              email: input.email,
              role: input.role,
              status: 'pending' as const,
              issuedAt: EXPIRED,
              expiresAt: new Date(
                EXPIRED.getTime() + 14 * 24 * 60 * 60 * 1_000,
              ),
              inviterExternalUserId: input.inviterExternalUserId ?? null,
              acceptedExternalUserId: null,
              updatedAt: NOW,
              acceptanceUrl: 'https://example.com/accept-safe-resend',
            });
          },
          revokeInvitation: () => {
            throw new Error('confirmed predecessor cannot be revoked twice');
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000095',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('safe-resend-run')).toEqual([
        operation.id,
      ]);
      await expect(
        service.recover(operation.id, 'safe-resend-run'),
      ).resolves.toEqual({ operationId: operation.id, outcome: 'succeeded' });
      expect(calls).toEqual(['read:invitations', 'write:successor']);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['external_auth_id', 'status'])
          .where('id', '=', successor.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        external_auth_id: 'external-safe-resend-successor',
        status: 'pending',
      });
    });
  }, 120_000);

  it('recovers resend by proving predecessor revocation and binding exactly one linked successor candidate', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-resend-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-resend-org',
      }).insert(runtime.db);
      const predecessor = await invitationBuilder({
        orgId: organization.id,
        invitedBy: user.id,
        email: 'resend@example.com',
        externalAuthId: 'external-resend-predecessor',
        statusChangedAt: EXPIRED,
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_invitations')
        .set({ status: 'revoked', updated_at: EXPIRED })
        .where('id', '=', predecessor.id)
        .execute();
      const successor = await runtime.db
        .insertInto('organization_invitations')
        .values({
          external_auth_id: null,
          org_id: organization.id,
          email: predecessor.email,
          role: predecessor.role,
          status: 'issuing',
          invited_by: user.id,
          expires_at: null,
          supersedes_invitation_id: predecessor.id,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const operation = await runtime.db
        .insertInto('auth_sync_operations')
        .values({
          org_id: organization.id,
          action: 'invitation_resend',
          resource_type: 'invitation',
          resource_id: predecessor.id,
          initiator_type: 'user',
          initiator_user_id: user.id,
          initiator_ref: null,
          authority_user_id: user.id,
          idempotency_key: 'recover-invitation-resend',
          request_hash: Buffer.alloc(32, 3),
          status: 'in_progress',
          attempt_count: 1,
          next_attempt_at: EXPIRED,
          lease_token: randomUUID(),
          lease_expires_at: EXPIRED,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      let writes = 0;
      const emailed: InvitationNotification[] = [];
      const candidate = {
        externalAuthId: 'external-resend-successor',
        externalOrgId: organization.external_auth_id,
        email: successor.email,
        role: successor.role,
        status: 'pending' as const,
        issuedAt: EXPIRED,
        expiresAt: new Date(EXPIRED.getTime() + 14 * 24 * 60 * 60 * 1_000),
        inviterExternalUserId: user.external_auth_id,
        acceptedExternalUserId: null,
        updatedAt: NOW,
      };
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () =>
            Promise.resolve([
              {
                ...candidate,
                externalAuthId: predecessor.external_auth_id!,
                status: 'revoked' as const,
              },
              candidate,
            ]),
          revokeInvitation: () => {
            writes += 1;
            throw new Error('confirmed predecessor cannot be revoked twice');
          },
          createInvitation: () => {
            writes += 1;
            throw new Error('reclaimed resend cannot create another successor');
          },
          getInvitation: (externalInvitationId) =>
            Promise.resolve({
              ...candidate,
              externalAuthId: externalInvitationId,
              acceptanceUrl: 'https://example.test/accept-resent',
            }),
        }),
        invitationNotifier: {
          notify: (notification) => {
            emailed.push(notification);
            return Promise.resolve('delivered');
          },
        },
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000088',
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('resend-run')).toEqual([
        operation.id,
      ]);
      const summary = await service.recover(operation.id, 'resend-run');
      expect(summary).toMatchObject({
        operationId: operation.id,
        outcome: 'succeeded',
        invitationEmail: {
          orgId: organization.id,
          invitationId: successor.id,
          recipientEmail: 'resend@example.com',
          acceptanceUrl: 'https://example.test/accept-resent',
        },
      });
      await service.emailRecoveredInvitation(invitationEmailOf(summary));
      expect(writes).toBe(0);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['external_auth_id', 'status'])
          .where('id', '=', successor.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        external_auth_id: candidate.externalAuthId,
        status: 'pending',
      });
      // The resend that never finished emailed nobody; recovery does, with
      // the new invitation's link.
      expect(emailed).toEqual([
        {
          recipientEmail: 'resend@example.com',
          acceptanceUrl: 'https://example.test/accept-resent',
          organizationName: organization.name,
          inviterEmail: user.email,
        },
      ]);
    });
  }, 120_000);

  it('rejects a first-write resend result whose provider expiry is outside policy', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-resend-expiry-inviter',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-resend-expiry-org',
      }).insert(runtime.db);
      const predecessor = await invitationBuilder({
        orgId: organization.id,
        invitedBy: user.id,
        email: 'resend-expiry@example.com',
        externalAuthId: 'external-resend-expiry-predecessor',
        statusChangedAt: EXPIRED,
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_invitations')
        .set({ status: 'revoked', updated_at: EXPIRED })
        .where('id', '=', predecessor.id)
        .execute();
      const successor = await runtime.db
        .insertInto('organization_invitations')
        .values({
          external_auth_id: null,
          org_id: organization.id,
          email: predecessor.email,
          role: predecessor.role,
          status: 'issuing',
          invited_by: user.id,
          expires_at: null,
          supersedes_invitation_id: predecessor.id,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const operation = await runtime.db
        .insertInto('auth_sync_operations')
        .values({
          org_id: organization.id,
          action: 'invitation_resend',
          resource_type: 'invitation',
          resource_id: predecessor.id,
          initiator_type: 'user',
          initiator_user_id: user.id,
          initiator_ref: null,
          authority_user_id: user.id,
          idempotency_key: 'recover-resend-expiry-contract',
          request_hash: Buffer.alloc(32, 7),
          status: 'pending',
          attempt_count: 0,
          next_attempt_at: EXPIRED,
          lease_token: randomUUID(),
          lease_expires_at: EXPIRED,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const issuedAt = EXPIRED;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () =>
            Promise.resolve([
              {
                externalAuthId: predecessor.external_auth_id!,
                externalOrgId: organization.external_auth_id,
                email: predecessor.email,
                role: predecessor.role,
                status: 'revoked' as const,
                issuedAt,
                expiresAt: predecessor.expires_at!,
                inviterExternalUserId: user.external_auth_id,
                acceptedExternalUserId: null,
                updatedAt: NOW,
              },
            ]),
          createInvitation: () =>
            Promise.resolve({
              externalAuthId: 'external-resend-expiry-successor',
              externalOrgId: organization.external_auth_id,
              email: successor.email,
              role: successor.role,
              status: 'pending' as const,
              issuedAt,
              expiresAt: new Date(
                issuedAt.getTime() + 14 * 24 * 60 * 60 * 1_000 + 2_000,
              ),
              inviterExternalUserId: user.external_auth_id,
              acceptedExternalUserId: null,
              acceptanceUrl: 'https://auth.example.test/invitations/accept',
              updatedAt: NOW,
            }),
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000092',
        jitter: () => 0,
      });

      expect(await service.claimDueOperations('resend-expiry-run')).toEqual([
        operation.id,
      ]);
      await expect(
        service.recover(operation.id, 'resend-expiry-run'),
      ).resolves.toEqual({ operationId: operation.id, outcome: 'failed' });
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['external_auth_id', 'status'])
          .where('id', '=', successor.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ external_auth_id: null, status: 'issuing' });
      expect(
        await authSyncOperationLifecycle.findById(runtime.db, operation.id),
      ).toMatchObject({
        status: 'failed',
        lastErrorCode: 'EXTERNAL_AUTH_CONTRACT_MISMATCH',
      });
    });
  }, 120_000);

  it('keeps outcome-unknown work nonterminal when generic local evidence is incompatible', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-outcome-unknown-user',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        status: 'pending_setup',
      }).insert(runtime.db);
      const ambiguous = await insertIssuingInvitationOperation(runtime.db, {
        orgId: organization.id,
        userId: user.id,
        email: 'outcome-unknown@example.com',
        createdAt: EXPIRED,
        status: 'outcome_unknown',
        attemptCount: 1,
      });
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => {
            throw new Error(
              'incompatible local evidence must not call provider',
            );
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000086',
        jitter: () => 0,
      });
      expect(await service.claimDueOperations('outcome-unknown-run')).toEqual([
        ambiguous.operationId,
      ]);

      await expect(
        service.recover(ambiguous.operationId, 'outcome-unknown-run'),
      ).resolves.toMatchObject({
        operationId: ambiguous.operationId,
        outcome: 'operator_required',
        error: { name: 'RecoveryNeedsOperatorError' },
      });
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          ambiguous.operationId,
        ),
      ).toMatchObject({ status: 'outcome_unknown', lastErrorCode: null });
    });
  }, 120_000);
  // Fails if someone stops logging or reporting an operation recovery cannot
  // finish (it waits for a person, and nothing else reaches Sentry), or
  // reports a WorkOS failure the next run retries.
  it.each([
    {
      path: 'WorkOS holds two matching invitations',
      status: 'in_progress' as const,
      listInvitations: (email: string) =>
        Promise.resolve([
          externalInvitation('first-match', email),
          externalInvitation('second-match', email),
        ]),
      outcome: 'operator_required',
      failure: {
        name: 'RecoveryNeedsOperatorError',
        message:
          'Recovering an invitation failed: WorkOS holds 2 matching invitations, not one',
      },
    },
    {
      path: 'WorkOS refuses a change an earlier attempt may have made',
      status: 'in_progress' as const,
      listInvitations: () =>
        Promise.reject(new ExternalAuthAdapterError('invalid_request')),
      outcome: 'operator_required',
      failure: {
        name: 'RecoveryNeedsOperatorError',
        message:
          'Recovering a WorkOS change failed: WorkOS refused it, and an earlier attempt may already have reached WorkOS',
      },
    },
    {
      path: 'an outcome-unknown change can no longer go ahead',
      status: 'outcome_unknown' as const,
      listInvitations: () =>
        Promise.reject(
          new Error('a change that cannot go ahead reads nothing'),
        ),
      outcome: 'operator_required',
      failure: {
        name: 'RecoveryNeedsOperatorError',
        message:
          'Recovering a WorkOS change failed: it cannot go ahead (RECOVERY_RESOURCE_MISSING), and an earlier attempt may already have reached WorkOS',
      },
    },
    {
      path: 'WorkOS fails in a way the next run retries',
      status: 'in_progress' as const,
      listInvitations: () =>
        Promise.reject(new ExternalAuthAdapterError('retryable_server')),
      outcome: 'rescheduled',
      failure: null,
    },
  ])(
    'logs at error and reports when $path, only when no retry settles it',
    async ({ status, listInvitations, outcome, failure }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const user = await userBuilder({
          externalAuthId: 'external-recovery-inviter',
        }).insert(runtime.db);
        const organization = await organizationBuilder({
          createdBy: user.id,
          externalAuthId: 'external-recovery-org',
          // An organization still being set up leaves the invitation nothing
          // to recover into.
          ...(status === 'outcome_unknown'
            ? { status: 'pending_setup' as const }
            : {}),
        }).insert(runtime.db);
        const { operationId } = await insertIssuingInvitationOperation(
          runtime.db,
          {
            orgId: organization.id,
            userId: user.id,
            email: 'needs-operator@example.com',
            // When the invitations WorkOS lists were issued.
            createdAt: new Date('2026-08-16T11:50:00.000Z'),
            status,
            attemptCount: 1,
          },
        );
        const records: Record<string, unknown>[] = [];
        const logger = createLogger(
          { appEnv: 'dev' },
          new Writable({
            write(chunk, _encoding, callback) {
              records.push(JSON.parse((chunk as Buffer).toString()) as never);
              callback();
            },
          }),
        );
        const reported: unknown[] = [];
        const telemetry: Telemetry = {
          captureException: (error) => {
            reported.push(error);
          },
          startCheckIn: () => 'check-in',
          checkIn: () => undefined,
          flush: () => Promise.resolve(true),
        };
        const fn = createAuthSyncOperationRecoveryFunction(
          new Inngest({ id: 'argus-recovery-reporting-test', logger }),
          createAuthSyncOperationRecoveryService({
            database: runtime.db,
            externalAuth: createExternalAuthStub({
              listInvitations: ({ email }) => listInvitations(email!),
            }),
            now: () => NOW,
            createOwnerToken: () => '00000000-0000-7000-8000-000000000097',
            jitter: () => 0,
          }),
          telemetry,
        );

        const execution = await new InngestTestEngine({ function: fn }).execute(
          {
            events: [
              {
                id: 'recovery-reporting-cron',
                name: 'inngest/scheduled.timer',
                data: { cron: '0 6 * * *' },
                ts: NOW.getTime(),
              },
            ],
          },
        );

        expect(execution.error).toBeUndefined();
        expect(execution.result).toEqual({
          claimed: 1,
          outcomes: [{ operationId, outcome }],
        });
        const atError = records.filter((record) => record.level === 50);
        expect(
          atError.map((record) => ({
            msg: record.msg,
            operationId: record.operationId,
            err: {
              type: (record.err as { type: string }).type,
              message: (record.err as { message: string }).message,
            },
          })),
        ).toEqual(
          failure
            ? [
                {
                  msg: 'auth-sync operation needs an operator',
                  operationId,
                  err: { type: failure.name, message: failure.message },
                },
              ]
            : [],
        );
        expect(reported).toEqual(
          failure ? [expect.objectContaining(failure)] : [],
        );
      });
    },
    120_000,
  );

  // Fails if someone removes the `context.organizationStatus !== 'active'`
  // guard from `recoverInvitationIssue` or `recoverInvitationResend`: recovery
  // would still call WorkOS `listInvitations`/`createInvitation` for a
  // disabled organization.
  it('refuses invitation issue and resend recovery before calling WorkOS when the organization is disabled', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-disabled-inviter',
      }).insert(runtime.db);
      const org = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-disabled-org',
        status: 'disabled',
      }).insert(runtime.db);

      const { operationId: issueOperationId } =
        await insertIssuingInvitationOperation(runtime.db, {
          orgId: org.id,
          userId: user.id,
          email: 'disabled-issue@example.com',
          createdAt: EXPIRED,
          status: 'pending',
          attemptCount: 0,
        });

      const predecessor = await runtime.db
        .insertInto('organization_invitations')
        .values({
          org_id: org.id,
          email: 'disabled-resend@example.com',
          role: 'member',
          status: 'revoked',
          external_auth_id: 'external-predecessor-disabled',
          invited_by: user.id,
          expires_at: new Date('2026-08-30T11:50:00.000Z'),
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('organization_invitations')
        .values({
          org_id: org.id,
          email: 'disabled-resend@example.com',
          role: 'member',
          status: 'issuing',
          external_auth_id: null,
          supersedes_invitation_id: predecessor.id,
          invited_by: user.id,
          expires_at: null,
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .execute();
      const resendOperation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: org.id,
          action: 'invitation_resend',
          resourceType: 'invitation',
          resourceId: predecessor.id,
          attribution: {
            caller: { type: 'user', userId: user.id },
            authorityUserId: user.id,
            authenticationMode: 'direct_user',
          },
          idempotencyKey: `disabled-resend-${predecessor.id}`,
          requestHash: Buffer.alloc(32, 41),
          leaseToken: randomUUID(),
          leaseExpiresAt: EXPIRED,
          now: EXPIRED,
        },
      );

      let workosCalls = 0;
      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => {
            workosCalls += 1;
            return Promise.resolve([]);
          },
          createInvitation: () => {
            workosCalls += 1;
            return Promise.reject(new Error('must not call createInvitation'));
          },
        }),
        now: () => NOW,
        jitter: () => 0,
      });

      const runKey = 'disabled-org-invitation-recovery';
      const claimed = await service.claimDueOperations(runKey);
      expect(claimed).toContain(issueOperationId);
      expect(claimed).toContain(resendOperation.id);

      const issueOutcome = await service.recover(issueOperationId, runKey);
      const resendOutcome = await service.recover(resendOperation.id, runKey);

      expect(issueOutcome).toEqual({
        operationId: issueOperationId,
        outcome: 'lease_lost',
      });
      expect(resendOutcome).toEqual({
        operationId: resendOperation.id,
        outcome: 'lease_lost',
      });
      expect(workosCalls).toBe(0);
    });
  }, 120_000);

  // Fails if someone ignores the return value of `lockActiveOrganization` in
  // `recoverInvitationResend`: if the organization is disabled between the
  // WorkOS call and finalization, recovery would still mark the successor
  // invitation pending and the operation succeeded.
  it('aborts invitation resend finalization if the organization is disabled concurrently before locking', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-toctou-inviter',
      }).insert(runtime.db);
      const org = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-toctou-org',
        status: 'active',
      }).insert(runtime.db);
      const predecessor = await runtime.db
        .insertInto('organization_invitations')
        .values({
          org_id: org.id,
          email: 'toctou-resend@example.com',
          role: 'member',
          status: 'revoked',
          external_auth_id: 'external-predecessor-toctou',
          invited_by: user.id,
          expires_at: new Date('2026-08-30T11:40:00.000Z'),
          status_changed_at: EXPIRED,
          status_changed_by: user.id,
          created_at: EXPIRED,
          updated_at: EXPIRED,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const successor = await runtime.db
        .insertInto('organization_invitations')
        .values({
          org_id: org.id,
          email: 'toctou-resend@example.com',
          role: 'member',
          status: 'issuing',
          external_auth_id: null,
          supersedes_invitation_id: predecessor.id,
          invited_by: user.id,
          expires_at: null,
          status_changed_at: new Date('2026-08-16T11:50:00.000Z'),
          status_changed_by: user.id,
          created_at: new Date('2026-08-16T11:50:00.000Z'),
          updated_at: new Date('2026-08-16T11:50:00.000Z'),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const resendOperation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: org.id,
          action: 'invitation_resend',
          resourceType: 'invitation',
          resourceId: predecessor.id,
          attribution: {
            caller: { type: 'user', userId: user.id },
            authorityUserId: user.id,
            authenticationMode: 'direct_user',
          },
          idempotencyKey: `toctou-resend-${predecessor.id}`,
          requestHash: Buffer.alloc(32, 42),
          leaseToken: randomUUID(),
          leaseExpiresAt: EXPIRED,
          now: EXPIRED,
        },
      );

      const service = createAuthSyncOperationRecoveryService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () =>
            Promise.resolve([
              {
                externalAuthId: 'external-predecessor-toctou',
                externalOrgId: 'external-toctou-org',
                email: 'toctou-resend@example.com',
                role: 'member',
                status: 'revoked',
                issuedAt: new Date('2026-08-16T11:40:00.000Z'),
                expiresAt: new Date('2026-08-30T11:40:00.000Z'),
                inviterExternalUserId: 'external-toctou-inviter',
                acceptedExternalUserId: null,
                updatedAt: NOW,
              },
            ]),
          createInvitation: async () => {
            await runtime.db
              .updateTable('organizations')
              .set({ status: 'disabled' })
              .where('id', '=', org.id)
              .execute();
            return {
              externalAuthId: 'external-successor-toctou',
              externalOrgId: 'external-toctou-org',
              email: 'toctou-resend@example.com',
              role: 'member',
              status: 'pending',
              issuedAt: new Date('2026-08-16T11:50:00.000Z'),
              expiresAt: new Date('2026-08-30T11:50:00.000Z'),
              inviterExternalUserId: 'external-toctou-inviter',
              acceptedExternalUserId: null,
              acceptanceUrl: 'https://auth.example.com/accept/toctou',
              updatedAt: NOW,
            };
          },
        }),
        now: () => NOW,
        jitter: () => 0,
      });

      const runKey = 'toctou-resend-recovery';
      const claimed = await service.claimDueOperations(runKey);
      expect(claimed).toContain(resendOperation.id);

      const outcome = await service.recover(resendOperation.id, runKey);
      expect(outcome).toEqual({
        operationId: resendOperation.id,
        outcome: 'lease_lost',
      });

      const reloadedSuccessor = await runtime.db
        .selectFrom('organization_invitations')
        .select(['status', 'external_auth_id'])
        .where('id', '=', successor.id)
        .executeTakeFirstOrThrow();
      expect(reloadedSuccessor).toEqual({
        status: 'issuing',
        external_auth_id: null,
      });
    });
  }, 120_000);
});

/** The email a recovery named, which these tests then send through the service. */
function invitationEmailOf(summary: AuthSyncRecoverySummary) {
  if (!('invitationEmail' in summary))
    throw new Error('the recovery named no invitation email');
  return summary.invitationEmail;
}

function externalInvitation(externalAuthId: string, email: string) {
  return {
    externalAuthId,
    externalOrgId: 'external-recovery-org',
    email,
    role: 'member',
    status: 'pending' as const,
    issuedAt: new Date('2026-08-16T11:50:00.000Z'),
    expiresAt: new Date('2026-08-30T11:50:00.000Z'),
    inviterExternalUserId: 'external-recovery-inviter',
    acceptedExternalUserId: null,
    updatedAt: NOW,
  };
}

async function reserveRecoveryDriftOperation(
  database: DatabaseRuntime['db'],
  input: {
    orgId: string | null;
    action: AuthSyncAction;
    resourceType: AuthSyncResource;
    resourceId: string;
    userId?: string;
    supportRef?: string;
  },
) {
  const attribution = input.userId
    ? ({
        caller: { type: 'user', userId: input.userId },
        authorityUserId: input.userId,
        authenticationMode: 'direct_user',
      } as const)
    : ({
        caller: {
          type: 'support',
          ref: input.supportRef ?? 'support-recovery-drift',
        },
        authorityUserId: null,
        authenticationMode: 'system',
      } as const);
  return authSyncOperationLifecycle.reserveOperation(database, {
    orgId: input.orgId,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    attribution,
    idempotencyKey: `failure-drift-${input.action}-${input.resourceId}`,
    requestHash: Buffer.alloc(32, 27),
    leaseToken: randomUUID(),
    leaseExpiresAt: EXPIRED,
    now: EXPIRED,
  });
}

async function insertIssuingInvitationOperation(
  database: DatabaseRuntime['db'],
  input: {
    orgId: string;
    userId: string;
    email: string;
    createdAt: Date;
    status: 'pending' | 'in_progress' | 'outcome_unknown';
    attemptCount: number;
    lastErrorCode?: string;
  },
) {
  const invitation = await database
    .insertInto('organization_invitations')
    .values({
      org_id: input.orgId,
      external_auth_id: null,
      email: input.email,
      role: 'member',
      status: 'issuing',
      invited_by: input.userId,
      expires_at: null,
      status_changed_at: input.createdAt,
      status_changed_by: input.userId,
      created_at: input.createdAt,
      updated_at: input.createdAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const operation = await database
    .insertInto('auth_sync_operations')
    .values({
      org_id: input.orgId,
      action: 'invitation_issue',
      resource_type: 'invitation',
      resource_id: invitation.id,
      initiator_type: 'user',
      initiator_user_id: input.userId,
      initiator_ref: null,
      authority_user_id: input.userId,
      idempotency_key: `recover-${input.email}`,
      request_hash: Buffer.alloc(32, input.attemptCount + 3),
      status: input.status,
      attempt_count: input.attemptCount,
      last_error_code: input.lastErrorCode ?? null,
      next_attempt_at: input.createdAt,
      lease_token: input.status === 'in_progress' ? randomUUID() : null,
      lease_expires_at: input.status === 'in_progress' ? EXPIRED : null,
      status_changed_at: input.createdAt,
      status_changed_by: input.userId,
      created_at: input.createdAt,
      updated_at: input.createdAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { invitationId: invitation.id, operationId: operation.id };
}

async function insertTransportBeforeSendOperation(
  database: DatabaseRuntime['db'],
  input: {
    orgId: string;
    action:
      | 'organization_setup'
      | 'invitation_issue'
      | 'invitation_accept'
      | 'invitation_resend';
    resourceType: 'organization' | 'invitation';
    resourceId: string;
    userId: string;
  },
) {
  return database
    .insertInto('auth_sync_operations')
    .values({
      org_id: input.orgId,
      action: input.action,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
      initiator_type: 'user',
      initiator_user_id: input.userId,
      initiator_ref: null,
      authority_user_id: input.userId,
      idempotency_key: `transport-before-send-${input.action}-${input.resourceId}`,
      request_hash: Buffer.alloc(32, 31),
      status: 'in_progress',
      attempt_count: 1,
      last_error_code: 'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND',
      next_attempt_at: EXPIRED,
      lease_token: randomUUID(),
      lease_expires_at: EXPIRED,
      status_changed_at: EXPIRED,
      status_changed_by: input.userId,
      created_at: EXPIRED,
      updated_at: EXPIRED,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

async function insertExpiredOperation(
  database: DatabaseRuntime['db'],
  input: {
    orgId: string;
    userId: string;
    action:
      | 'membership_activate'
      | 'membership_promote'
      | 'membership_demote'
      | 'membership_deactivate';
    resourceType: 'membership';
    resourceId: string;
    idempotencyKey: string;
  },
) {
  return database
    .insertInto('auth_sync_operations')
    .values({
      org_id: input.orgId,
      action: input.action,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
      initiator_type: 'user',
      initiator_user_id: input.userId,
      initiator_ref: null,
      authority_user_id: input.userId,
      idempotency_key: input.idempotencyKey,
      request_hash: Buffer.alloc(32, 8),
      status: 'in_progress',
      attempt_count: 1,
      next_attempt_at: EXPIRED,
      lease_token: randomUUID(),
      lease_expires_at: EXPIRED,
      status_changed_at: EXPIRED,
      status_changed_by: input.userId,
      created_at: EXPIRED,
      updated_at: EXPIRED,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}
