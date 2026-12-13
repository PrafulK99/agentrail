import { InngestTestEngine } from '@inngest/test';
import { sql } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import {
  createAuthEventsReconciliation,
  createAuthEventsReconciliationFunction,
} from '../../../../src/inngest/functions/auth-tenancy/events-reconciliation.js';
import {
  createAuthEventReconciliationService,
  type AuthEventReconciliationService,
} from '../../../../src/modules/auth-events/reconciliation-service.js';
import { createInvitationExpiryService } from '../../../../src/modules/invitations/expiry-service.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import { ExternalAuthAdapterError } from '../../../../src/ports/external-auth-error.js';
import type { ListExternalAuthEvents } from '../../../../src/ports/external-auth.js';
import { createExternalAuthStub } from '../../../support/external-auth.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';
import {
  invitationBuilder,
  organizationBuilder,
  userBuilder,
} from '../../../support/auth-tenancy-builders.js';

describe('auth events reconciliation', () => {
  it('requests the complete approved session and agent lifecycle union from the Events API', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const baseline = new Date('2026-08-01T00:00:00.000Z');
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: baseline,
          closed_through_at: baseline,
          version: '0',
        })
        .execute();
      const calls: ListExternalAuthEvents[] = [];
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: {
          listEvents: (input) => {
            calls.push(input);
            return Promise.resolve({ events: [], after: null });
          },
        },
        authEventService: {
          projectEvent: () => Promise.resolve({ result: 'applied' }),
        },
      });
      const runToken = '00000000-0000-7000-8000-000000000063';
      const now = new Date('2026-08-16T00:01:00.000Z');
      await expect(service.claimRun({ runToken, now })).resolves.toEqual({
        outcome: 'claimed',
      });
      await expect(
        service.reconcileOnePage({ runToken, now }),
      ).resolves.toMatchObject({ outcome: 'closed' });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.eventTypes).toEqual([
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
      ]);
    });
  }, 60_000);

  it('serializes a PostgreSQL claim failure as a retryable safe durable-step error', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const sentinel = 'reconciliation-sentinel@example.com';
      await sql
        .raw(
          "alter table users add constraint users_reconciliation_sentinel_check check (status <> 'disabled')",
        )
        .execute(runtime.db);
      const reconciliationService = {
        createRunToken: () => '00000000-0000-7000-8000-000000000062',
        claimRun: async () => {
          await userBuilder({ email: sentinel, status: 'disabled' }).insert(
            runtime.db,
          );
          return { outcome: 'not_claimed' as const };
        },
        reconcileOnePage: () =>
          Promise.resolve({ outcome: 'no_window' as const }),
        releaseRun: () => Promise.resolve(),
      } as unknown as AuthEventReconciliationService;
      const fn = createAuthEventsReconciliationFunction(
        new Inngest({ id: 'argus-reconciliation-database-error', isDev: true }),
        {
          reconciliationService,
          invitationExpiryService: {
            expireBatch: () => Promise.resolve({ expiredCount: 0 }),
          },
        },
        createNoopTelemetry(),
      );

      const result = await new InngestTestEngine({ function: fn }).execute();
      const serialized = JSON.stringify(result.error);
      expect(fn.opts.retries).toBe(4);
      expect(serialized).toContain('DatabaseQueryError');
      expect(serialized).not.toContain(sentinel);
      // The database's own error, not one wrapped to stop Inngest retrying.
      expect(result.error).toMatchObject({ name: 'DatabaseQueryError' });
    });
  }, 60_000);

  it('retains its lease across a rate-limit retry that reuses the memoized claim', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: new Date('2026-08-01T00:00:00.000Z'),
          closed_through_at: new Date('2026-08-01T00:00:00.000Z'),
          version: '0',
        })
        .execute();
      let listAttempts = 0;
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listEvents: () => {
            listAttempts += 1;
            if (listAttempts === 1) {
              return Promise.reject(
                new ExternalAuthAdapterError('rate_limited', 1),
              );
            }
            return Promise.resolve({ events: [], after: null });
          },
        }),
        authEventService: {
          projectEvent: () => Promise.resolve({ result: 'duplicate' }),
        },
      });
      const runToken = '00000000-0000-7000-8000-000000000041';
      const fn = createAuthEventsReconciliationFunction(
        new Inngest({ id: 'argus-api-reconciliation-test', isDev: true }),
        {
          reconciliationService: { ...service, createRunToken: () => runToken },
          invitationExpiryService: createInvitationExpiryService({
            database: runtime.db,
          }),
          now: () => new Date('2026-08-16T00:01:00.000Z'),
          maxPages: 1,
        },
        createNoopTelemetry(),
      );
      const engine = new InngestTestEngine({ function: fn });

      const first = await engine.execute();
      expect(first.error).toMatchObject({ name: 'RetryAfterError' });
      expect(
        (
          await runtime.db
            .selectFrom('auth_sync_checkpoints')
            .select('lease_token')
            .where('stream_name', '=', 'auth_events')
            .executeTakeFirstOrThrow()
        ).lease_token,
      ).toBe(runToken);

      const second = await engine.execute({
        steps: [
          {
            id: 'claim-reconciliation',
            handler: () => ({ outcome: 'claimed' as const, runToken }),
          },
        ],
      });
      expect(second.error).toBeUndefined();
      expect(second.result).toEqual({ status: 'completed' });
      const checkpoint = await runtime.db
        .selectFrom('auth_sync_checkpoints')
        .select(['closed_through_at', 'lease_token'])
        .where('stream_name', '=', 'auth_events')
        .executeTakeFirstOrThrow();
      expect(checkpoint.closed_through_at.toISOString()).toBe(
        '2026-08-16T00:00:00.000Z',
      );
      expect(checkpoint.lease_token).toBeNull();
      expect(listAttempts).toBe(2);
    });
  }, 60_000);

  it.each([
    {
      kind: 'contract_mismatch' as const,
      error: 'AuthEventsReconciliationError',
    },
    // Rethrown unchanged, so Inngest retries the page on the memoized claim.
    { kind: 'retryable_server' as const, error: 'ExternalAuthAdapterError' },
  ])(
    'leaves a failed $kind run behind a bounded lease that is claimable after expiry',
    async ({ kind, error }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        await runtime.db
          .insertInto('auth_sync_checkpoints')
          .values({
            stream_name: 'auth_events',
            baseline_at: new Date('2026-08-01T00:00:00.000Z'),
            closed_through_at: new Date('2026-08-01T00:00:00.000Z'),
            version: '0',
          })
          .execute();
        const service = createAuthEventReconciliationService({
          database: runtime.db,
          externalAuth: createExternalAuthStub({
            listEvents: () =>
              Promise.reject(new ExternalAuthAdapterError(kind)),
          }),
          authEventService: {
            projectEvent: () => Promise.resolve({ result: 'duplicate' }),
          },
        });
        const failedRunToken = '00000000-0000-7000-8000-000000000042';
        const fn = createAuthEventsReconciliationFunction(
          new Inngest({
            id: 'argus-api-reconciliation-failure-test',
            isDev: true,
          }),
          {
            reconciliationService: {
              ...service,
              createRunToken: () => failedRunToken,
            },
            invitationExpiryService: createInvitationExpiryService({
              database: runtime.db,
            }),
            now: () => new Date('2026-08-16T00:01:00.000Z'),
            maxPages: 1,
          },
          createNoopTelemetry(),
        );

        const expectedErrors = vi
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        const failed = await new InngestTestEngine({ function: fn })
          .execute()
          .finally(() => expectedErrors.mockRestore());
        expect(failed.error).toMatchObject({ name: error });
        const persistedFailure = await runtime.db
          .selectFrom('auth_sync_checkpoints')
          .select(['lease_token', 'lease_expires_at', 'external_cursor'])
          .where('stream_name', '=', 'auth_events')
          .executeTakeFirstOrThrow();
        expect(persistedFailure).toEqual({
          lease_token: failedRunToken,
          lease_expires_at: new Date('2026-08-16T00:03:00.000Z'),
          external_cursor: null,
        });

        await expect(
          service.claimRun({
            runToken: '00000000-0000-7000-8000-000000000043',
            now: new Date('2026-08-16T00:03:01.000Z'),
          }),
        ).resolves.toEqual({ outcome: 'claimed' });
      });
    },
    60_000,
  );

  it('skips a provider event whose type contradicts its resource, and counts it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: new Date('2026-07-01T00:00:00.000Z'),
          closed_through_at: new Date('2026-07-01T00:00:00.000Z'),
          version: '0',
        })
        .execute();
      const user = await userBuilder({
        externalAuthId: 'external-user-reconciliation-drift',
      }).insert(runtime.db);

      // `toAuthEvent` reads `resourceType` off the resource's shape and
      // `eventType` off the provider's event name. The port models the two as
      // independent fields, so this pairing -- an organization event carrying a
      // user-shaped resource -- is representable and the discriminated schema
      // forbids it. The webhook path rejects it; before this change the
      // reconciliation path projected it and filed the drift as
      // `reconciliation_scheduled`.
      const contradictory = {
        externalEventId: 'event-reconciliation-drift',
        eventType: 'organization.updated' as const,
        createdAt: new Date('2026-08-16T00:00:00.000Z'),
        resource: {
          externalAuthId: user.external_auth_id,
          email: 'person@example.com',
          emailVerified: true,
          updatedAt: new Date('2026-08-16T00:00:00.000Z'),
        },
      };
      const wellFormed = {
        externalEventId: 'event-reconciliation-clean',
        eventType: 'user.updated' as const,
        createdAt: new Date('2026-08-16T00:00:00.000Z'),
        resource: {
          externalAuthId: user.external_auth_id,
          email: 'person@example.com',
          emailVerified: true,
          updatedAt: new Date('2026-08-16T00:00:00.000Z'),
        },
      };

      const projected: string[] = [];
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listEvents: () =>
            Promise.resolve({
              events: [contradictory, wellFormed],
              after: null,
            }),
        }),
        authEventService: {
          projectEvent: (event) => {
            projected.push(event.data.externalEventId);
            return Promise.resolve({ result: 'applied' as const });
          },
        },
      });

      const runToken = service.createRunToken();
      const now = new Date('2026-08-16T00:01:00.000Z');
      await expect(service.claimRun({ runToken, now })).resolves.toEqual({
        outcome: 'claimed',
      });
      const page = await service.reconcileOnePage({ runToken, now });

      // The malformed event never reaches projection, the well-formed one
      // still does, and the window is not stalled behind the bad record.
      expect(projected).toEqual(['event-reconciliation-clean']);
      expect(page).toMatchObject({
        outcome: 'closed',
        projectedCount: 1,
        rejectedCount: 1,
      });
    });
  }, 60_000);

  it('advances a persisted empty window without exceeding the 30-day bound', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: new Date('2026-07-01T00:00:00.000Z'),
          closed_through_at: new Date('2026-07-01T00:00:00.000Z'),
          version: '0',
        })
        .execute();
      const externalAuth = createExternalAuthStub({
        listEvents: ({ rangeStart, rangeEnd }) => {
          expect(rangeEnd.getTime() - rangeStart.getTime()).toBeLessThanOrEqual(
            30 * 24 * 60 * 60 * 1_000,
          );
          return Promise.resolve({ events: [], after: null });
        },
      });
      const reconciliationService = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth,
        authEventService: {
          projectEvent: () => Promise.reject(new Error('no events expected')),
        },
      });
      const reconcile = createAuthEventsReconciliation({
        reconciliationService,
        invitationExpiryService: createInvitationExpiryService({
          database: runtime.db,
        }),
        now: () => new Date('2026-08-16T00:01:00.000Z'),
        maxPages: 1,
      });

      await expect(reconcile()).resolves.toEqual({ status: 'completed' });

      const checkpoint = await runtime.db
        .selectFrom('auth_sync_checkpoints')
        .select([
          'closed_through_at',
          'window_start_at',
          'window_end_at',
          'external_cursor',
          'lease_token',
        ])
        .where('stream_name', '=', 'auth_events')
        .executeTakeFirstOrThrow();
      expect(checkpoint.closed_through_at.toISOString()).toBe(
        '2026-07-31T00:00:00.000Z',
      );
      expect(checkpoint.window_start_at).toBeNull();
      expect(checkpoint.window_end_at).toBeNull();
      expect(checkpoint.external_cursor).toBeNull();
      expect(checkpoint.lease_token).toBeNull();
    });
  }, 60_000);

  it('clamps an overlapping checkpoint window to its configured baseline', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const baseline = new Date('2026-08-01T00:00:00.000Z');
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: baseline,
          closed_through_at: new Date('2026-08-01T00:02:00.000Z'),
          version: '0',
        })
        .execute();
      const observedStarts: Date[] = [];
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listEvents: ({ rangeStart }) => {
            observedStarts.push(rangeStart);
            return Promise.resolve({ events: [], after: null });
          },
        }),
        authEventService: {
          projectEvent: () => Promise.reject(new Error('no events expected')),
        },
      });
      const runToken = '00000000-0000-7000-8000-000000000062';
      const now = new Date('2026-08-16T00:01:00.000Z');

      await expect(service.claimRun({ runToken, now })).resolves.toEqual({
        outcome: 'claimed',
      });
      await expect(
        service.reconcileOnePage({ runToken, now }),
      ).resolves.toMatchObject({ outcome: 'closed' });

      expect(observedStarts).toEqual([baseline]);
    });
  }, 60_000);

  it('allows exactly one concurrent checkpoint claim and fences stale release', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: new Date('2026-08-01T00:00:00.000Z'),
          closed_through_at: new Date('2026-08-01T00:00:00.000Z'),
          version: '9007199254740993',
        })
        .execute();
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub(),
        authEventService: {
          projectEvent: () => Promise.resolve({ result: 'duplicate' }),
        },
      });
      const now = new Date('2026-08-16T00:01:00.000Z');
      const [first, second] = await Promise.all([
        service.claimRun({
          runToken: '00000000-0000-7000-8000-000000000001',
          now,
        }),
        service.claimRun({
          runToken: '00000000-0000-7000-8000-000000000002',
          now,
        }),
      ]);
      expect([first.outcome, second.outcome].sort()).toEqual([
        'claimed',
        'not_claimed',
      ]);
      const owner =
        first.outcome === 'claimed'
          ? '00000000-0000-7000-8000-000000000001'
          : '00000000-0000-7000-8000-000000000002';

      await runtime.db
        .updateTable('auth_sync_checkpoints')
        .set((expression) => ({
          lease_token: '00000000-0000-7000-8000-000000000003',
          lease_expires_at: new Date('2026-08-16T01:00:00.000Z'),
          version: expression('version', '+', '1'),
        }))
        .where('stream_name', '=', 'auth_events')
        .executeTakeFirstOrThrow();

      await expect(
        service.releaseRun({ runToken: owner, now }),
      ).resolves.toEqual({
        released: false,
      });
      const checkpoint = await runtime.db
        .selectFrom('auth_sync_checkpoints')
        .select(['lease_token', 'version'])
        .where('stream_name', '=', 'auth_events')
        .executeTakeFirstOrThrow();
      expect(checkpoint.lease_token).toBe(
        '00000000-0000-7000-8000-000000000003',
      );
      expect(BigInt(checkpoint.version)).toBeGreaterThan(9007199254740993n);
    });
  }, 60_000);

  it('rebases an old persisted cursor once and continues through the fresh next page', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const windowStart = new Date('2026-04-01T00:00:00.000Z');
      const windowEnd = new Date('2026-05-01T00:00:00.000Z');
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: windowStart,
          closed_through_at: windowStart,
          window_start_at: windowStart,
          window_end_at: windowEnd,
          external_cursor: 'expired-provider-cursor',
          version: '0',
        })
        .execute();
      const receivedAfter: string[] = [];
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listEvents: (input) => {
            receivedAfter.push(input.after ?? 'none');
            expect(input.rangeStart).toEqual(windowStart);
            expect(input.rangeEnd).toEqual(windowEnd);
            return Promise.resolve({
              events: [],
              after:
                receivedAfter.length === 1 ? 'fresh-provider-cursor' : null,
            });
          },
        }),
        authEventService: {
          projectEvent: () => Promise.resolve({ result: 'duplicate' }),
        },
      });
      const runToken = '00000000-0000-7000-8000-000000000004';
      const now = new Date('2026-08-16T00:01:00.000Z');
      await expect(service.claimRun({ runToken, now })).resolves.toEqual({
        outcome: 'claimed',
      });
      await expect(
        service.reconcileOnePage({ runToken, now }),
      ).resolves.toMatchObject({
        outcome: 'advanced',
      });
      await expect(
        service.reconcileOnePage({ runToken, now }),
      ).resolves.toMatchObject({
        outcome: 'closed',
      });
      expect(receivedAfter).toEqual(['none', 'fresh-provider-cursor']);
    });
  }, 60_000);

  it('prevents a stale overlapping owner from advancing another owner checkpoint', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: new Date('2026-08-01T00:00:00.000Z'),
          closed_through_at: new Date('2026-08-01T00:00:00.000Z'),
          version: '0',
        })
        .execute();
      const staleToken = '00000000-0000-7000-8000-000000000031';
      const winningToken = '00000000-0000-7000-8000-000000000032';
      const now = new Date('2026-08-16T00:01:00.000Z');
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listEvents: async () => {
            await runtime.db
              .updateTable('auth_sync_checkpoints')
              .set((expression) => ({
                lease_token: winningToken,
                lease_expires_at: new Date('2026-08-16T01:00:00.000Z'),
                version: expression('version', '+', '1'),
              }))
              .where('stream_name', '=', 'auth_events')
              .executeTakeFirstOrThrow();
            return { events: [], after: 'winning-owner-cursor' };
          },
        }),
        authEventService: {
          projectEvent: () => Promise.resolve({ result: 'duplicate' }),
        },
      });
      await expect(
        service.claimRun({ runToken: staleToken, now }),
      ).resolves.toEqual({
        outcome: 'claimed',
      });
      await expect(
        service.reconcileOnePage({ runToken: staleToken, now }),
      ).resolves.toEqual({
        outcome: 'lease_lost',
        projectedCount: 0,
        rejectedCount: 0,
      });

      const checkpoint = await runtime.db
        .selectFrom('auth_sync_checkpoints')
        .select(['lease_token', 'external_cursor'])
        .where('stream_name', '=', 'auth_events')
        .executeTakeFirstOrThrow();
      expect(checkpoint).toEqual({
        lease_token: winningToken,
        external_cursor: null,
      });
      await expect(
        service.releaseRun({ runToken: staleToken, now }),
      ).resolves.toEqual({
        released: false,
      });
    });
  }, 60_000);

  it('resumes an interrupted page from its persisted prior cursor', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: new Date('2026-08-01T00:00:00.000Z'),
          closed_through_at: new Date('2026-08-01T00:00:00.000Z'),
          version: '0',
        })
        .execute();
      const receivedAfter: string[] = [];
      let projectionAttempts = 0;
      const event = {
        externalEventId: 'event-interrupted-page',
        eventType: 'user.updated' as const,
        createdAt: new Date('2026-08-01T00:01:00.000Z'),
        resource: {
          externalAuthId: 'external-user-interrupted-page',
          email: 'interrupted@example.com',
          emailVerified: true,
          updatedAt: new Date('2026-08-01T00:01:00.000Z'),
        },
      };
      const service = createAuthEventReconciliationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listEvents: (input) => {
            receivedAfter.push(input.after ?? 'none');
            return Promise.resolve(
              input.after
                ? { events: [], after: null }
                : { events: [event], after: 'cursor-after-interrupted-page' },
            );
          },
        }),
        authEventService: {
          projectEvent: () => {
            projectionAttempts += 1;
            return projectionAttempts === 1
              ? Promise.reject(new Error('projection interrupted'))
              : Promise.resolve({ result: 'applied' as const });
          },
        },
      });
      const runToken = '00000000-0000-7000-8000-000000000051';
      const now = new Date('2026-08-16T00:01:00.000Z');
      await expect(service.claimRun({ runToken, now })).resolves.toEqual({
        outcome: 'claimed',
      });
      await expect(service.reconcileOnePage({ runToken, now })).rejects.toThrow(
        'projection interrupted',
      );
      expect(
        (
          await runtime.db
            .selectFrom('auth_sync_checkpoints')
            .select('external_cursor')
            .where('stream_name', '=', 'auth_events')
            .executeTakeFirstOrThrow()
        ).external_cursor,
      ).toBeNull();

      await expect(
        service.reconcileOnePage({ runToken, now }),
      ).resolves.toMatchObject({
        outcome: 'advanced',
      });
      await expect(
        service.reconcileOnePage({ runToken, now }),
      ).resolves.toMatchObject({
        outcome: 'closed',
      });
      expect(receivedAfter).toEqual([
        'none',
        'none',
        'cursor-after-interrupted-page',
      ]);
      expect(projectionAttempts).toBe(2);
    });
  }, 60_000);

  it('expires a globally bounded invitation-row batch across organizations', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder().insert(runtime.db);
      const secondUser = await userBuilder().insert(runtime.db);
      const firstOrg = await organizationBuilder({ createdBy: user.id }).insert(
        runtime.db,
      );
      const secondOrg = await organizationBuilder({
        createdBy: secondUser.id,
      }).insert(runtime.db);
      const first = await invitationBuilder({
        orgId: firstOrg.id,
        invitedBy: user.id,
        statusChangedAt: new Date('2026-07-01T00:00:00.000Z'),
      }).insert(runtime.db);
      const second = await invitationBuilder({
        orgId: secondOrg.id,
        invitedBy: user.id,
        statusChangedAt: new Date('2026-07-02T00:00:00.000Z'),
      }).insert(runtime.db);
      const later = await invitationBuilder({
        orgId: firstOrg.id,
        invitedBy: user.id,
        statusChangedAt: new Date('2026-07-03T00:00:00.000Z'),
      }).insert(runtime.db);

      const expiry = createInvitationExpiryService({ database: runtime.db });
      await expect(
        expiry.expireBatch({
          now: new Date('2026-08-16T00:00:00.000Z'),
          limit: 2,
        }),
      ).resolves.toEqual({ expiredCount: 2 });

      let rows = await runtime.db
        .selectFrom('organization_invitations')
        .select(['id', 'status'])
        .where('id', 'in', [first.id, second.id, later.id])
        .orderBy('id', 'asc')
        .execute();
      expect(new Map(rows.map((row) => [row.id, row.status]))).toEqual(
        new Map([
          [first.id, 'expired'],
          [second.id, 'expired'],
          [later.id, 'pending'],
        ]),
      );

      await expect(
        expiry.expireBatch({
          now: new Date('2026-08-16T00:00:00.000Z'),
          limit: 2,
        }),
      ).resolves.toEqual({ expiredCount: 1 });
      rows = await runtime.db
        .selectFrom('organization_invitations')
        .select(['id', 'status'])
        .where('id', 'in', [first.id, second.id, later.id])
        .orderBy('id', 'asc')
        .execute();
      expect(rows.every((row) => row.status === 'expired')).toBe(true);
    });
  }, 60_000);
});
