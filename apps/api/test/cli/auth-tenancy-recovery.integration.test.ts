import { sql, type DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  executeAuthTenancySupport,
  runAuthTenancySupportProcess,
} from '../../src/cli/auth-tenancy-recovery.js';
import { authSyncOperationLifecycle } from '../../src/modules/auth-sync-operations/operation-lifecycle.js';
import {
  insertActiveOrganizationGraph,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-08-16T13:00:00.000Z');

describe('auth tenancy support CLI', () => {
  it('prints only a safe database error at the CLI process boundary', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const sentinel = 'cli-sentinel@example.com';
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-cli-sentinel',
        userEmail: sentinel,
      });
      const args = [
        'disable-user',
        'plan',
        '--resource-id',
        graph.user.id,
        '--expected-updated-at',
        graph.user.updated_at.toISOString(),
        '--ticket-ref',
        'SUP-CLI-SENTINEL',
        '--reason-code',
        'verified_account_restriction',
      ];
      const plan = await executeAuthTenancySupport({
        argv: args,
        environment: trustedEnvironment(),
        dependencies: supportDependencies(runtime),
      });
      if (plan.mode !== 'plan') throw new Error('Expected plan');
      await sql
        .raw(
          "alter table users add constraint users_cli_sentinel_check check (status <> 'disabled')",
        )
        .execute(runtime.db);
      const output: string[] = [];
      const errors: string[] = [];
      let closes = 0;
      const exitCode = await runAuthTenancySupportProcess({
        argv: applyArgs(args, plan.planHash, 'cli-sentinel-key'),
        environment: trustedEnvironment(),
        createRuntime: () =>
          Promise.resolve({
            dependencies: supportDependencies(runtime),
            close: () => {
              closes += 1;
              return Promise.resolve();
            },
          }),
        writeOutput: (line) => output.push(line),
        writeError: (line) => errors.push(line),
      });
      expect(exitCode).toBe(1);
      expect(closes).toBe(1);
      expect(output).toEqual([]);
      const serialized = errors.join('');
      expect(serialized).toContain('DatabaseQueryError');
      expect(serialized).not.toContain(sentinel);
      expect(serialized).not.toContain('Failing row');
      expect(
        await runtime.db
          .selectFrom('users')
          .select('status')
          .where('id', '=', graph.user.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'active' });
    });
  }, 120_000);

  it('plans without writes, fails closed without trusted operator identity, and idempotently disables a user and final-admin organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-support-disable-user',
        orgExternalAuthId: 'external-support-disable-org',
      });
      const expectedUpdatedAt = graph.user.updated_at.toISOString();
      const baseArgs = [
        'disable-user',
        'plan',
        '--resource-id',
        graph.user.id,
        '--expected-updated-at',
        expectedUpdatedAt,
        '--ticket-ref',
        'SUP-1042',
        '--reason-code',
        'verified_account_restriction',
      ];
      const dependencies = supportDependencies(runtime);
      const countsBefore = await tableCounts(runtime);

      await expect(
        executeAuthTenancySupport({
          argv: baseArgs,
          environment: { ARGUS_EXECUTION_ID: 'support-plan-without-operator' },
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_OPERATOR_REQUIRED' });
      expect(await tableCounts(runtime)).toEqual(countsBefore);

      const plan = await executeAuthTenancySupport({
        argv: baseArgs,
        environment: trustedEnvironment(),
        dependencies,
      });
      if (plan.mode !== 'plan' || plan.action !== 'disable-user') {
        throw new Error('Expected disable-user support plan');
      }

      expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
      expect(plan).toEqual({
        action: 'disable-user',
        mode: 'plan',
        resourceId: graph.user.id,
        currentStatus: 'active',
        affectedOrganizationIds: [graph.organization.id],
        planHash: plan.planHash,
      });
      expect(await tableCounts(runtime)).toEqual(countsBefore);
      expect(JSON.stringify(plan)).not.toContain(graph.user.email);
      expect(JSON.stringify(plan)).not.toContain('external-support');

      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(baseArgs, plan.planHash, 'disable-user-key'),
          environment: { ARGUS_EXECUTION_ID: 'support-execution-1' },
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_OPERATOR_REQUIRED' });
      expect(await tableCounts(runtime)).toEqual(countsBefore);

      const applied = await executeAuthTenancySupport({
        argv: applyArgs(baseArgs, plan.planHash, 'disable-user-key'),
        environment: trustedEnvironment(),
        dependencies,
      });
      if (applied.mode !== 'apply' || applied.action !== 'disable-user') {
        throw new Error('Expected disable-user support apply');
      }
      expect(applied.operationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(applied).toEqual({
        action: 'disable-user',
        mode: 'apply',
        resourceId: graph.user.id,
        operationId: applied.operationId,
        status: 'succeeded',
      });
      expect(
        await runtime.db
          .selectFrom('users')
          .select('status')
          .where('id', '=', graph.user.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'disabled' });
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('status')
          .where('id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'disabled' });
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select(['id', 'initiator_type', 'initiator_ref', 'status'])
          .where('resource_id', '=', graph.user.id)
          .execute(),
      ).toEqual([
        {
          id: applied.operationId,
          initiator_type: 'support',
          initiator_ref: 'operator:alice',
          status: 'succeeded',
        },
      ]);

      const replay = await executeAuthTenancySupport({
        argv: applyArgs(baseArgs, plan.planHash, 'disable-user-key'),
        environment: trustedEnvironment(),
        dependencies,
      });
      expect(replay).toEqual(applied);
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select('id')
          .where('resource_id', '=', graph.user.id)
          .execute(),
      ).toEqual([{ id: applied.operationId }]);

      const rejectedArgs = [...baseArgs];
      rejectedArgs[5] = new Date('2026-08-16T12:59:00.000Z').toISOString();
      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(rejectedArgs, plan.planHash, 'stale-disable-key'),
          environment: {
            ARGUS_OPERATOR_REF: 'operator:alice',
            ARGUS_EXECUTION_ID: 'support-execution-2',
          },
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['actor_type', 'actor_ref', 'action', 'resource_id'])
          .where('actor_type', '=', 'support')
          .orderBy('created_at', 'asc')
          .execute(),
      ).toEqual(
        expect.arrayContaining([
          {
            actor_type: 'support',
            actor_ref: 'operator:alice',
            action: 'support.disable_user_applied',
            resource_id: graph.user.id,
          },
          {
            actor_type: 'support',
            actor_ref: 'operator:alice',
            action: 'support.disable_user_rejected',
            resource_id: graph.user.id,
          },
        ]),
      );
    });
  }, 120_000);

  it('binds one freshly verified ambiguous invitation candidate through the original leased operation without creating a second row', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-support-inviter',
        orgExternalAuthId: 'external-support-invitation-org',
      });
      const createdAt = new Date('2026-08-16T12:40:00.000Z');
      const invitation = await runtime.db
        .insertInto('organization_invitations')
        .values({
          external_auth_id: null,
          org_id: graph.organization.id,
          email: 'support-invitee@example.com',
          role: 'member',
          status: 'issuing',
          invited_by: graph.user.id,
          expires_at: null,
          status_changed_at: createdAt,
          status_changed_by: graph.user.id,
          created_at: createdAt,
          updated_at: createdAt,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const operation = await runtime.db
        .insertInto('auth_sync_operations')
        .values({
          org_id: graph.organization.id,
          action: 'invitation_issue',
          resource_type: 'invitation',
          resource_id: invitation.id,
          initiator_type: 'user',
          initiator_user_id: graph.user.id,
          initiator_ref: null,
          authority_user_id: graph.user.id,
          idempotency_key: 'ambiguous-invitation-original',
          request_hash: Buffer.alloc(32, 4),
          status: 'in_progress',
          attempt_count: 1,
          next_attempt_at: createdAt,
          lease_token: '00000000-0000-7000-8000-000000000081',
          lease_expires_at: new Date('2026-08-16T12:45:00.000Z'),
          status_changed_at: createdAt,
          status_changed_by: graph.user.id,
          created_at: createdAt,
          updated_at: createdAt,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const candidate = {
        externalAuthId: 'external-support-invitation-candidate',
        externalOrgId: graph.organization.external_auth_id,
        email: invitation.email,
        role: invitation.role,
        status: 'pending' as const,
        issuedAt: createdAt,
        expiresAt: new Date('2026-08-30T12:40:00.000Z'),
        inviterExternalUserId: graph.user.external_auth_id,
        acceptedExternalUserId: null,
        updatedAt: NOW,
      };
      let listCalls = 0;
      const dependencies = {
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => {
            listCalls += 1;
            return Promise.resolve([candidate]);
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000096',
      };
      const planArgs = [
        'resolve-invitation',
        'plan',
        '--resource-id',
        operation.id,
        '--expected-updated-at',
        operation.updated_at.toISOString(),
        '--ticket-ref',
        'SUP-1043',
        '--reason-code',
        'verified_ambiguous_invitation',
        '--resolution',
        'bind',
        '--external-id',
        candidate.externalAuthId,
      ];
      const countsBefore = await tableCounts(runtime);

      const plan = await executeAuthTenancySupport({
        argv: planArgs,
        environment: trustedEnvironment(),
        dependencies,
      });
      if (plan.mode !== 'plan' || plan.action !== 'resolve-invitation') {
        throw new Error('Expected invitation support plan');
      }
      expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
      expect(plan).toEqual({
        action: 'resolve-invitation',
        mode: 'plan',
        resourceId: operation.id,
        invitationId: invitation.id,
        resolution: 'bind',
        candidateIds: [candidate.externalAuthId],
        planHash: plan.planHash,
      });
      expect(await tableCounts(runtime)).toEqual(countsBefore);

      const rejectedPlanArgs = [...planArgs];
      rejectedPlanArgs[rejectedPlanArgs.length - 1] =
        'external-wrong-candidate';
      await expect(
        executeAuthTenancySupport({
          argv: rejectedPlanArgs,
          environment: {
            ARGUS_OPERATOR_REF: 'operator:audited-plan-rejection',
            ARGUS_EXECUTION_ID: 'support-rejected-plan-1',
          },
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
      expect(await tableCounts(runtime)).toEqual(countsBefore);

      const applied = await executeAuthTenancySupport({
        argv: applyArgs(planArgs, plan.planHash, 'resolve-invitation-key'),
        environment: {
          ARGUS_OPERATOR_REF: 'operator:alice',
          ARGUS_EXECUTION_ID: 'support-execution-invitation-1',
        },
        dependencies,
      });
      expect(applied).toEqual({
        action: 'resolve-invitation',
        mode: 'apply',
        resourceId: operation.id,
        operationId: operation.id,
        status: 'succeeded',
      });
      expect(listCalls).toBe(3);
      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(planArgs, plan.planHash, 'resolve-invitation-key'),
          environment: {
            ARGUS_OPERATOR_REF: 'operator:alice',
            ARGUS_EXECUTION_ID: 'support-execution-invitation-1',
          },
          dependencies,
        }),
      ).resolves.toEqual(applied);
      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(planArgs, plan.planHash, 'changed-bind-key'),
          environment: {
            ARGUS_OPERATOR_REF: 'operator:alice',
            ARGUS_EXECUTION_ID: 'support-execution-invitation-1',
          },
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
      expect(listCalls).toBe(3);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['external_auth_id', 'status', 'expires_at'])
          .where('id', '=', invitation.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        external_auth_id: candidate.externalAuthId,
        status: 'pending',
        expires_at: candidate.expiresAt,
      });
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select(['id', 'status'])
          .where('resource_id', '=', invitation.id)
          .execute(),
      ).toEqual([{ id: operation.id, status: 'succeeded' }]);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['actor_type', 'actor_ref', 'action', 'correlation_id'])
          .where('action', '=', 'support.invitation_bound')
          .executeTakeFirstOrThrow(),
      ).toEqual({
        actor_type: 'support',
        actor_ref: 'operator:alice',
        action: 'support.invitation_bound',
        correlation_id: operation.id,
      });
    });
  }, 120_000);

  it('fails the original ambiguous invitation operation only after proven-none or confirmed revoke-all evidence', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-support-resolution-inviter',
        orgExternalAuthId: 'external-support-resolution-org',
      });
      const createdAt = new Date('2026-08-16T12:40:00.000Z');
      const provenNone = await insertAmbiguousInvitationOperation(runtime, {
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'proven-none@example.com',
        idempotencyKey: 'support-proven-none-original',
        createdAt,
      });
      const revokeAll = await insertAmbiguousInvitationOperation(runtime, {
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'revoke-all@example.com',
        idempotencyKey: 'support-revoke-all-original',
        createdAt,
      });
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: createdAt,
          closed_through_at: NOW,
          created_at: createdAt,
          updated_at: NOW,
        })
        .execute();
      const revokeCandidates = [1, 2].map((suffix) => ({
        externalAuthId: `external-revoke-candidate-${suffix}`,
        externalOrgId: graph.organization.external_auth_id,
        email: revokeAll.invitation.email,
        role: 'member',
        status: 'pending' as const,
        issuedAt: createdAt,
        expiresAt: new Date('2026-08-30T12:40:00.000Z'),
        inviterExternalUserId: graph.user.external_auth_id,
        acceptedExternalUserId: null,
        updatedAt: NOW,
      }));
      const revokedIds: string[] = [];
      const dependencies = {
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: ({ email }) =>
            Promise.resolve(
              email === revokeAll.invitation.email ? revokeCandidates : [],
            ),
          revokeInvitation: (externalInvitationId) => {
            revokedIds.push(externalInvitationId);
            const candidate = revokeCandidates.find(
              ({ externalAuthId }) => externalAuthId === externalInvitationId,
            );
            if (!candidate) throw new Error('Unexpected invitation');
            return Promise.resolve({
              ...candidate,
              status: 'revoked' as const,
            });
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000095',
      };

      for (const scenario of [
        { record: provenNone, resolution: 'proven-none' as const },
        { record: revokeAll, resolution: 'revoke-all' as const },
      ]) {
        const planArgs = [
          'resolve-invitation',
          'plan',
          '--resource-id',
          scenario.record.operation.id,
          '--expected-updated-at',
          scenario.record.operation.updated_at.toISOString(),
          '--ticket-ref',
          'SUP-1044',
          '--reason-code',
          'support_resolution',
          '--resolution',
          scenario.resolution,
        ];
        const countsBefore = await tableCounts(runtime);
        const plan = await executeAuthTenancySupport({
          argv: planArgs,
          environment: trustedEnvironment(),
          dependencies,
        });
        if (plan.mode !== 'plan' || plan.action !== 'resolve-invitation') {
          throw new Error('Expected invitation support plan');
        }
        expect(plan.resolution).toBe(scenario.resolution);
        expect(plan.candidateIds).toEqual(
          scenario.resolution === 'revoke-all'
            ? revokeCandidates.map(({ externalAuthId }) => externalAuthId)
            : [],
        );
        expect(await tableCounts(runtime)).toEqual(countsBefore);

        await expect(
          executeAuthTenancySupport({
            argv: applyArgs(
              planArgs,
              plan.planHash,
              `support-${scenario.resolution}-key`,
            ),
            environment: {
              ARGUS_OPERATOR_REF: 'operator:alice',
              ARGUS_EXECUTION_ID: `support-execution-${scenario.resolution}`,
            },
            dependencies,
          }),
        ).resolves.toEqual({
          action: 'resolve-invitation',
          mode: 'apply',
          resourceId: scenario.record.operation.id,
          operationId: scenario.record.operation.id,
          status: 'failed',
        });
        expect(
          await runtime.db
            .selectFrom('organization_invitations')
            .select('status')
            .where('id', '=', scenario.record.invitation.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({ status: 'failed' });
        expect(
          await runtime.db
            .selectFrom('auth_sync_operations')
            .select(['id', 'status', 'last_error_code'])
            .where('resource_id', '=', scenario.record.invitation.id)
            .execute(),
        ).toEqual([
          {
            id: scenario.record.operation.id,
            status: 'failed',
            last_error_code:
              scenario.resolution === 'revoke-all'
                ? 'SUPPORT_INVITATION_REVOKED_ALL'
                : 'SUPPORT_INVITATION_PROVEN_NONE',
          },
        ]);
      }

      expect(revokedIds).toEqual(
        revokeCandidates.map(({ externalAuthId }) => externalAuthId),
      );
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .where('resource_type', '=', 'invitation')
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '2' });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_id'])
          .where('action', '=', 'support.invitation_resolved')
          .orderBy('resource_id', 'asc')
          .execute(),
      ).toHaveLength(2);
    });
  }, 120_000);

  it.each(['accepted', 'expired', 'revoked'] as const)(
    'does not treat a plausible %s provider invitation as proven absent',
    async (status) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db, {
          userExternalAuthId: `external-${status}-side-effect-inviter`,
          orgExternalAuthId: `external-${status}-side-effect-org`,
        });
        const createdAt = new Date('2026-08-16T12:40:00.000Z');
        const ambiguous = await insertAmbiguousInvitationOperation(runtime, {
          orgId: graph.organization.id,
          invitedBy: graph.user.id,
          email: `${status}-side-effect@example.com`,
          idempotencyKey: `support-${status}-side-effect-original`,
          createdAt,
        });
        await runtime.db
          .insertInto('auth_sync_checkpoints')
          .values({
            stream_name: 'auth_events',
            baseline_at: createdAt,
            closed_through_at: NOW,
            created_at: createdAt,
            updated_at: NOW,
          })
          .execute();
        const dependencies = {
          database: runtime.db,
          externalAuth: createExternalAuthStub({
            listInvitations: () =>
              Promise.resolve([
                {
                  externalAuthId: `external-${status}-side-effect`,
                  externalOrgId: graph.organization.external_auth_id,
                  email: ambiguous.invitation.email,
                  role: 'member' as const,
                  status,
                  issuedAt: createdAt,
                  expiresAt: new Date('2026-08-30T12:40:00.000Z'),
                  inviterExternalUserId: graph.user.external_auth_id,
                  acceptedExternalUserId:
                    status === 'accepted' ? 'external-accepted-user' : null,
                  updatedAt: NOW,
                },
              ]),
          }),
          now: () => NOW,
        };

        await expect(
          executeAuthTenancySupport({
            argv: [
              'resolve-invitation',
              'plan',
              '--resource-id',
              ambiguous.operation.id,
              '--expected-updated-at',
              ambiguous.operation.updated_at.toISOString(),
              '--ticket-ref',
              'SUP-SIDE-EFFECT',
              '--reason-code',
              'support_resolution',
              '--resolution',
              'proven-none',
            ],
            environment: trustedEnvironment(),
            dependencies,
          }),
        ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
      });
    },
    120_000,
  );

  it('rejects invitation candidates outside the bounded command window or 14-day expiry policy', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-window-policy-inviter',
        orgExternalAuthId: 'external-window-policy-org',
      });
      const createdAt = new Date('2026-08-16T12:40:00.000Z');
      const ambiguous = await insertAmbiguousInvitationOperation(runtime, {
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'window-policy@example.com',
        idempotencyKey: 'support-window-policy-original',
        createdAt,
      });
      const countsBefore = await tableCounts(runtime);
      for (const [suffix, issuedAt, expiresAt] of [
        [
          'late',
          new Date(createdAt.getTime() + 5 * 60_000 + 1),
          new Date(
            createdAt.getTime() + 5 * 60_000 + 1 + 14 * 24 * 60 * 60_000,
          ),
        ],
        [
          'wrong-expiry',
          createdAt,
          new Date(createdAt.getTime() + 13 * 24 * 60 * 60_000),
        ],
      ] as const) {
        const externalId = `external-window-policy-${suffix}`;
        await expect(
          executeAuthTenancySupport({
            argv: [
              'resolve-invitation',
              'plan',
              '--resource-id',
              ambiguous.operation.id,
              '--expected-updated-at',
              ambiguous.operation.updated_at.toISOString(),
              '--ticket-ref',
              'SUP-WINDOW-POLICY',
              '--reason-code',
              'support_resolution',
              '--resolution',
              'bind',
              '--external-id',
              externalId,
            ],
            environment: {
              ARGUS_OPERATOR_REF: 'operator:window-policy',
              ARGUS_EXECUTION_ID: `support-window-policy-${suffix}`,
            },
            dependencies: {
              database: runtime.db,
              externalAuth: createExternalAuthStub({
                listInvitations: () =>
                  Promise.resolve([
                    {
                      externalAuthId: externalId,
                      externalOrgId: graph.organization.external_auth_id,
                      email: ambiguous.invitation.email,
                      role: 'member' as const,
                      status: 'pending' as const,
                      issuedAt,
                      expiresAt,
                      inviterExternalUserId: graph.user.external_auth_id,
                      acceptedExternalUserId: null,
                      updatedAt: NOW,
                    },
                  ]),
              }),
              now: () => NOW,
            },
          }),
        ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
      }
      expect(await tableCounts(runtime)).toEqual(countsBefore);
    });
  }, 120_000);

  it('does not prove invitation absence across reconciled invitation event evidence', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-event-evidence-inviter',
        orgExternalAuthId: 'external-event-evidence-org',
      });
      const createdAt = new Date('2026-08-16T12:40:00.000Z');
      const ambiguous = await insertAmbiguousInvitationOperation(runtime, {
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'event-evidence@example.com',
        idempotencyKey: 'support-event-evidence-original',
        createdAt,
      });
      await runtime.db
        .insertInto('auth_sync_checkpoints')
        .values({
          stream_name: 'auth_events',
          baseline_at: createdAt,
          closed_through_at: NOW,
          created_at: createdAt,
          updated_at: NOW,
        })
        .execute();
      await runtime.db
        .insertInto('auth_event_receipts')
        .values({
          external_event_id: 'external-event-evidence-receipt',
          event_type: 'invitation_created',
          org_id: null,
          resource_type: null,
          resource_id: null,
          event_created_at: createdAt,
          resource_updated_at: createdAt,
          event_precedence: 10,
          result: 'ignored_unmapped',
          processed_at: NOW,
        })
        .execute();

      await expect(
        executeAuthTenancySupport({
          argv: [
            'resolve-invitation',
            'plan',
            '--resource-id',
            ambiguous.operation.id,
            '--expected-updated-at',
            ambiguous.operation.updated_at.toISOString(),
            '--ticket-ref',
            'SUP-EVENT-EVIDENCE',
            '--reason-code',
            'support_resolution',
            '--resolution',
            'proven-none',
          ],
          environment: trustedEnvironment(),
          dependencies: {
            database: runtime.db,
            externalAuth: createExternalAuthStub({
              listInvitations: () => Promise.resolve([]),
            }),
            now: () => NOW,
          },
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
    });
  }, 120_000);

  it('stops revoke-all before the next provider call when its lease expires between candidates', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-support-reclaim-inviter',
        orgExternalAuthId: 'external-support-reclaim-org',
      });
      const createdAt = new Date('2026-08-16T12:40:00.000Z');
      const ambiguous = await insertAmbiguousInvitationOperation(runtime, {
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'reclaim-revoke-all@example.com',
        idempotencyKey: 'support-reclaim-revoke-all-original',
        createdAt,
      });
      const candidates = [1, 2].map((suffix) => ({
        externalAuthId: `external-reclaim-candidate-${suffix}`,
        externalOrgId: graph.organization.external_auth_id,
        email: ambiguous.invitation.email,
        role: 'member' as const,
        status: 'pending' as const,
        issuedAt: createdAt,
        expiresAt: new Date('2026-08-30T12:40:00.000Z'),
        inviterExternalUserId: graph.user.external_auth_id,
        acceptedExternalUserId: null,
        updatedAt: NOW,
      }));
      let currentTime = NOW;
      const revokedIds: string[] = [];
      const dependencies = {
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listInvitations: () => Promise.resolve(candidates),
          revokeInvitation: (externalInvitationId) => {
            revokedIds.push(externalInvitationId);
            if (revokedIds.length === 1) {
              currentTime = new Date(NOW.getTime() + 3 * 60_000);
            }
            return Promise.resolve({
              ...candidates[Number(externalInvitationId.at(-1)) - 1]!,
              status: 'revoked' as const,
            });
          },
        }),
        now: () => currentTime,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000091',
      };
      const planArgs = [
        'resolve-invitation',
        'plan',
        '--resource-id',
        ambiguous.operation.id,
        '--expected-updated-at',
        ambiguous.operation.updated_at.toISOString(),
        '--ticket-ref',
        'SUP-LEASE-RACE',
        '--reason-code',
        'support_resolution',
        '--resolution',
        'revoke-all',
      ];
      const plan = await executeAuthTenancySupport({
        argv: planArgs,
        environment: trustedEnvironment(),
        dependencies,
      });
      if (plan.mode !== 'plan') throw new Error('Expected support plan');

      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(planArgs, plan.planHash, 'support-lease-race-key'),
          environment: trustedEnvironment(),
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'AUTH_SYNC_LEASE_LOST' });
      expect(revokedIds).toEqual([candidates[0]!.externalAuthId]);
      expect(
        await authSyncOperationLifecycle.findById(
          runtime.db,
          ambiguous.operation.id,
        ),
      ).toMatchObject({
        leaseToken: '00000000-0000-7000-8000-000000000091',
      });
    });
  }, 120_000);

  it('reconciles a verified disabled identity without collisions and reactivates only externally proven admin organizations', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-disabled-identity',
        orgExternalAuthId: 'external-disabled-identity-org',
      });
      const disabledAt = new Date('2026-08-16T12:40:00.000Z');
      await runtime.db
        .updateTable('users')
        .set({
          status: 'disabled',
          status_changed_at: disabledAt,
          updated_at: disabledAt,
        })
        .where('id', '=', graph.user.id)
        .execute();
      await runtime.db
        .updateTable('organizations')
        .set({
          status: 'disabled',
          status_changed_at: disabledAt,
          updated_at: disabledAt,
        })
        .where('id', '=', graph.organization.id)
        .execute();
      const dependencies = {
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getUser: () =>
            Promise.resolve({
              externalAuthId: graph.user.external_auth_id,
              email: 'reconciled-identity@example.com',
              emailVerified: true,
              updatedAt: NOW,
            }),
          listMemberships: () =>
            Promise.resolve([
              {
                externalAuthId: graph.membership.external_auth_id,
                externalOrgId: graph.organization.external_auth_id!,
                externalUserId: graph.user.external_auth_id,
                role: 'admin',
                status: 'active' as const,
                updatedAt: NOW,
              },
            ]),
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000094',
      };
      const planArgs = [
        'reconcile-disabled-identity',
        'plan',
        '--resource-id',
        graph.user.id,
        '--expected-updated-at',
        disabledAt.toISOString(),
        '--ticket-ref',
        'SUP-1045',
        '--reason-code',
        'verified_identity_repair',
      ];
      const countsBefore = await tableCounts(runtime);
      const plan = await executeAuthTenancySupport({
        argv: planArgs,
        environment: trustedEnvironment(),
        dependencies,
      });
      if (
        plan.mode !== 'plan' ||
        plan.action !== 'reconcile-disabled-identity'
      ) {
        throw new Error('Expected identity reconciliation plan');
      }
      expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
      expect(plan).toEqual({
        action: 'reconcile-disabled-identity',
        mode: 'plan',
        resourceId: graph.user.id,
        affectedOrganizationIds: [graph.organization.id],
        planHash: plan.planHash,
      });
      expect(await tableCounts(runtime)).toEqual(countsBefore);

      const applied = await executeAuthTenancySupport({
        argv: applyArgs(planArgs, plan.planHash, 'identity-reconcile-key'),
        environment: trustedEnvironment(),
        dependencies,
      });
      if (
        applied.mode !== 'apply' ||
        applied.action !== 'reconcile-disabled-identity'
      ) {
        throw new Error('Expected identity reconciliation apply');
      }
      expect(applied.operationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(applied).toEqual({
        action: 'reconcile-disabled-identity',
        mode: 'apply',
        resourceId: graph.user.id,
        operationId: applied.operationId,
        status: 'succeeded',
      });
      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(planArgs, plan.planHash, 'identity-reconcile-key'),
          environment: trustedEnvironment(),
          dependencies,
        }),
      ).resolves.toEqual(applied);
      expect(
        await runtime.db
          .selectFrom('users')
          .select(['email', 'status'])
          .where('id', '=', graph.user.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ email: 'reconciled-identity@example.com', status: 'active' });
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('status')
          .where('id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'active' });

      const collision = await userBuilder({
        externalAuthId: 'external-collision',
        email: 'collision@example.com',
      }).insert(runtime.db);
      const collisionGraph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-disabled-collision',
        orgExternalAuthId: 'external-disabled-collision-org',
      });
      await runtime.db
        .updateTable('users')
        .set({ status: 'disabled', updated_at: disabledAt })
        .where('id', '=', collisionGraph.user.id)
        .execute();
      await expect(
        executeAuthTenancySupport({
          argv: [
            ...planArgs.slice(0, 2),
            '--resource-id',
            collisionGraph.user.id,
            '--expected-updated-at',
            disabledAt.toISOString(),
            '--ticket-ref',
            'SUP-1046',
            '--reason-code',
            'verified_identity_repair',
          ],
          environment: trustedEnvironment(),
          dependencies: {
            ...dependencies,
            externalAuth: createExternalAuthStub({
              getUser: () =>
                Promise.resolve({
                  externalAuthId: collisionGraph.user.external_auth_id,
                  email: collision.email,
                  emailVerified: true,
                  updatedAt: NOW,
                }),
            }),
          },
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
    });
  }, 120_000);

  it('rechecks disabled-identity admin memberships under locks after provider proof', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-disabled-identity-race',
        orgExternalAuthId: 'external-disabled-identity-race-org',
      });
      const disabledAt = new Date('2026-08-16T12:40:00.000Z');
      await runtime.db
        .updateTable('users')
        .set({
          status: 'disabled',
          status_changed_at: disabledAt,
          updated_at: disabledAt,
        })
        .where('id', '=', graph.user.id)
        .execute();
      await runtime.db
        .updateTable('organizations')
        .set({
          status: 'disabled',
          status_changed_at: disabledAt,
          updated_at: disabledAt,
        })
        .where('id', '=', graph.organization.id)
        .execute();
      let membershipReads = 0;
      const dependencies = {
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          getUser: () =>
            Promise.resolve({
              externalAuthId: graph.user.external_auth_id,
              email: graph.user.email,
              emailVerified: true,
              updatedAt: NOW,
            }),
          listMemberships: async () => {
            membershipReads += 1;
            if (membershipReads === 2) {
              await runtime.db
                .updateTable('organization_memberships')
                .set({
                  status: 'inactive',
                  status_changed_at: NOW,
                  updated_at: NOW,
                })
                .where('id', '=', graph.membership.id)
                .execute();
            }
            return [
              {
                externalAuthId: graph.membership.external_auth_id,
                externalOrgId: graph.organization.external_auth_id!,
                externalUserId: graph.user.external_auth_id,
                role: 'admin' as const,
                status: 'active' as const,
                updatedAt: NOW,
              },
            ];
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000083',
      };
      const planArgs = [
        'reconcile-disabled-identity',
        'plan',
        '--resource-id',
        graph.user.id,
        '--expected-updated-at',
        disabledAt.toISOString(),
        '--ticket-ref',
        'SUP-IDENTITY-ADMIN-RACE',
        '--reason-code',
        'verified_identity_repair',
      ];
      const plan = await executeAuthTenancySupport({
        argv: planArgs,
        environment: trustedEnvironment(),
        dependencies,
      });
      if (
        plan.mode !== 'plan' ||
        plan.action !== 'reconcile-disabled-identity'
      ) {
        throw new Error('Expected identity reconciliation plan');
      }

      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(planArgs, plan.planHash, 'identity-admin-race-key'),
          environment: trustedEnvironment(),
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
      expect(
        await runtime.db
          .selectFrom('users')
          .select('status')
          .where('id', '=', graph.user.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'disabled' });
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('status')
          .where('id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'disabled' });
    });
  }, 120_000);

  it('reactivates a disabled organization only with one exact active external admin proof', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-reactivation-admin',
        orgExternalAuthId: 'external-reactivation-org',
      });
      const disabledAt = new Date('2026-08-16T12:40:00.000Z');
      await runtime.db
        .updateTable('organizations')
        .set({ status: 'disabled', updated_at: disabledAt })
        .where('id', '=', graph.organization.id)
        .execute();
      const planArgs = [
        'reactivate-organization',
        'plan',
        '--resource-id',
        graph.organization.id,
        '--expected-updated-at',
        disabledAt.toISOString(),
        '--ticket-ref',
        'SUP-1047',
        '--reason-code',
        'verified_admin_repair',
      ];
      const dependencies = {
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listMemberships: () =>
            Promise.resolve([
              {
                externalAuthId: graph.membership.external_auth_id,
                externalOrgId: graph.organization.external_auth_id!,
                externalUserId: graph.user.external_auth_id,
                role: 'admin',
                status: 'active' as const,
                updatedAt: NOW,
              },
            ]),
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000093',
      };
      const plan = await executeAuthTenancySupport({
        argv: planArgs,
        environment: trustedEnvironment(),
        dependencies,
      });
      if (plan.mode !== 'plan' || plan.action !== 'reactivate-organization') {
        throw new Error('Expected organization reactivation plan');
      }
      expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
      expect(plan).toEqual({
        action: 'reactivate-organization',
        mode: 'plan',
        resourceId: graph.organization.id,
        verifiedAdminMembershipIds: [graph.membership.id],
        planHash: plan.planHash,
      });
      const applied = await executeAuthTenancySupport({
        argv: applyArgs(planArgs, plan.planHash, 'organization-reactivate-key'),
        environment: trustedEnvironment(),
        dependencies,
      });
      if (
        applied.mode !== 'apply' ||
        applied.action !== 'reactivate-organization'
      ) {
        throw new Error('Expected organization reactivation apply');
      }
      expect(applied.operationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(applied).toEqual({
        action: 'reactivate-organization',
        mode: 'apply',
        resourceId: graph.organization.id,
        operationId: applied.operationId,
        status: 'succeeded',
      });
      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(
            planArgs,
            plan.planHash,
            'organization-reactivate-key',
          ),
          environment: trustedEnvironment(),
          dependencies,
        }),
      ).resolves.toEqual(applied);
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('status')
          .where('id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'active' });
    });
  }, 120_000);

  it('recomputes organization reactivation admin invariants under canonical locks after provider proof', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-reactivation-race-admin',
        orgExternalAuthId: 'external-reactivation-race-org',
      });
      const disabledAt = new Date('2026-08-16T12:40:00.000Z');
      await runtime.db
        .updateTable('organizations')
        .set({
          status: 'disabled',
          status_changed_at: disabledAt,
          updated_at: disabledAt,
        })
        .where('id', '=', graph.organization.id)
        .execute();
      let providerReads = 0;
      const dependencies = {
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          listMemberships: async () => {
            providerReads += 1;
            if (providerReads === 2) {
              await runtime.db
                .updateTable('organization_memberships')
                .set({
                  status: 'inactive',
                  status_changed_at: NOW,
                  updated_at: NOW,
                })
                .where('id', '=', graph.membership.id)
                .execute();
            }
            return [
              {
                externalAuthId: graph.membership.external_auth_id,
                externalOrgId: graph.organization.external_auth_id!,
                externalUserId: graph.user.external_auth_id,
                role: 'admin' as const,
                status: 'active' as const,
                updatedAt: NOW,
              },
            ];
          },
        }),
        now: () => NOW,
        createOwnerToken: () => '00000000-0000-7000-8000-000000000089',
      };
      const planArgs = [
        'reactivate-organization',
        'plan',
        '--resource-id',
        graph.organization.id,
        '--expected-updated-at',
        disabledAt.toISOString(),
        '--ticket-ref',
        'SUP-REACTIVATION-RACE',
        '--reason-code',
        'verified_admin_repair',
      ];
      const plan = await executeAuthTenancySupport({
        argv: planArgs,
        environment: trustedEnvironment(),
        dependencies,
      });
      if (plan.mode !== 'plan' || plan.action !== 'reactivate-organization') {
        throw new Error('Expected organization reactivation plan');
      }

      await expect(
        executeAuthTenancySupport({
          argv: applyArgs(planArgs, plan.planHash, 'reactivation-race-key'),
          environment: trustedEnvironment(),
          dependencies,
        }),
      ).rejects.toMatchObject({ code: 'SUPPORT_EVIDENCE_STALE' });
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('status')
          .where('id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'disabled' });
    });
  }, 120_000);
});

function supportDependencies(runtime: DatabaseRuntime) {
  return {
    database: runtime.db,
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
    createOwnerToken: () => '00000000-0000-7000-8000-000000000097',
  };
}

function trustedEnvironment() {
  return {
    ARGUS_OPERATOR_REF: 'operator:alice',
    ARGUS_EXECUTION_ID: 'support-execution-1',
  };
}

function applyArgs(
  planArgs: string[],
  planHash: string,
  idempotencyKey: string,
) {
  const args = [...planArgs];
  args[1] = 'apply';
  return [
    ...args,
    '--plan-hash',
    planHash,
    '--idempotency-key',
    idempotencyKey,
    '--confirm',
    'APPLY',
  ];
}

async function tableCounts(runtime: DatabaseRuntime) {
  const [users, organizations, operations, audits] = await Promise.all([
    runtime.db
      .selectFrom('users')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow(),
    runtime.db
      .selectFrom('organizations')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow(),
    runtime.db
      .selectFrom('auth_sync_operations')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow(),
    runtime.db
      .selectFrom('audit_events')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow(),
  ]);
  return {
    users: Number(users.count),
    organizations: Number(organizations.count),
    operations: Number(operations.count),
    audits: Number(audits.count),
  };
}

async function insertAmbiguousInvitationOperation(
  runtime: DatabaseRuntime,
  input: {
    orgId: string;
    invitedBy: string;
    email: string;
    idempotencyKey: string;
    createdAt: Date;
  },
) {
  const invitation = await runtime.db
    .insertInto('organization_invitations')
    .values({
      external_auth_id: null,
      org_id: input.orgId,
      email: input.email,
      role: 'member',
      status: 'issuing',
      invited_by: input.invitedBy,
      expires_at: null,
      status_changed_at: input.createdAt,
      status_changed_by: input.invitedBy,
      created_at: input.createdAt,
      updated_at: input.createdAt,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  const operation = await runtime.db
    .insertInto('auth_sync_operations')
    .values({
      org_id: input.orgId,
      action: 'invitation_issue',
      resource_type: 'invitation',
      resource_id: invitation.id,
      initiator_type: 'user',
      initiator_user_id: input.invitedBy,
      initiator_ref: null,
      authority_user_id: input.invitedBy,
      idempotency_key: input.idempotencyKey,
      request_hash: Buffer.alloc(32, 7),
      status: 'outcome_unknown',
      attempt_count: 1,
      next_attempt_at: input.createdAt,
      lease_token: '00000000-0000-7000-8000-000000000080',
      lease_expires_at: new Date('2026-08-16T12:45:00.000Z'),
      status_changed_at: input.createdAt,
      status_changed_by: input.invitedBy,
      created_at: input.createdAt,
      updated_at: input.createdAt,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return { invitation, operation };
}
