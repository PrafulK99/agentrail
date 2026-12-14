import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { Telemetry } from '../../src/observability/reporter.js';
import { ExternalAuthAdapterError } from '../../src/ports/external-auth-error.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type {
  ExternalAuthMembership,
  ExternalAuthOrganization,
} from '../../src/ports/external-auth.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-08-16T05:00:00.000Z');
const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

function databaseWithoutClose(runtime: DatabaseRuntime): DatabaseRuntime {
  return { ...runtime, close: () => Promise.resolve() };
}

function principal(
  externalAuthUserId: string,
  externalAuthOrgId?: string,
): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId },
    authority: { externalAuthUserId },
    externalAuthSessionId: 'session-organization-test',
    tokenId: 'token-organization-test',
    issuedAt: new Date('2026-08-16T04:00:00.000Z'),
    expiresAt: new Date('2026-08-16T06:00:00.000Z'),
    ...(externalAuthOrgId ? { externalAuthOrgId } : {}),
  };
}

/** Every event the app sends, recorded: website entry asks for getting in. */
const sent: unknown[] = [];

async function buildOrganizationApp(input: {
  runtime: DatabaseRuntime;
  authTenant: AuthTenantDependencies;
  telemetry?: Telemetry;
}) {
  const inngestClient = new Inngest({ id: 'argus-api-test' });
  vi.spyOn(inngestClient, 'send').mockImplementation((event) => {
    sent.push(event);
    return Promise.resolve({ ids: [] });
  });
  return buildApp({
    config,
    database: databaseWithoutClose(input.runtime),
    inngestClient,
    inngestFunctions: [],
    authTenant: input.authTenant,
    ...(input.telemetry ? { telemetry: input.telemetry } : {}),
  });
}

describe('organization bootstrap', () => {
  it('reserves pending local rows before provider writes and activates one usable organization only after admin membership convergence', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-organization-creator',
      }).insert(runtime.db);
      const observed: string[] = [];
      let providerOrganization: ExternalAuthOrganization | null = null;
      let providerMembership: ExternalAuthMembership | null = null;
      const externalAuth = createExternalAuthStub({
        getOrganizationByExternalId: () =>
          Promise.resolve(providerOrganization),
        createOrganization: async ({ externalId, name }) => {
          const pendingOrganization = await runtime.db
            .selectFrom('organizations')
            .selectAll()
            .where('id', '=', externalId)
            .executeTakeFirstOrThrow();
          const pendingWorkspaces = await runtime.db
            .selectFrom('workspaces')
            .selectAll()
            .where('org_id', '=', externalId)
            .execute();
          const memberships = await runtime.db
            .selectFrom('organization_memberships')
            .selectAll()
            .where('org_id', '=', externalId)
            .execute();
          expect(pendingOrganization.status).toBe('pending_setup');
          expect(pendingOrganization.external_auth_id).toBeNull();
          expect(pendingWorkspaces).toHaveLength(1);
          expect(memberships).toHaveLength(0);
          expect(name).toBe('Ledgerline');
          observed.push('organization');
          providerOrganization = {
            externalAuthId: 'external-created-organization',
            externalId,
            name,
            updatedAt: NOW,
          };
          return providerOrganization;
        },
        listMemberships: () =>
          Promise.resolve(providerMembership ? [providerMembership] : []),
        createMembership: ({ externalOrgId, externalUserId, role }) => {
          expect(observed).toEqual(['organization']);
          observed.push('membership');
          providerMembership = {
            externalAuthId: 'external-created-membership',
            externalOrgId,
            externalUserId,
            role,
            status: 'active',
            updatedAt: NOW,
          };
          return Promise.resolve(providerMembership);
        },
      });
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(principal(user.external_auth_id)),
          },
          externalAuth,
          now: () => NOW,
        },
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/organizations',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'create-primary-organization',
        },
        payload: {
          initialWorkspace: {
            websiteUrl: 'app.ledgerline.example/products?campaign=ignored',
          },
        },
      });

      expect(response.statusCode, response.body).toBe(201);
      const body = response.json<{
        organization: { id: string; name: string };
        workspace: {
          id: string;
          orgId: string;
          websiteUrl: string;
          normalizedDomain: string;
          ingestionKey: string;
        };
        authSync: string;
        operationId: string;
      }>();
      // Fails if someone drops website entry's ask for getting in, or sends
      // it without the one id per workspace that keeps a retried send one.
      expect(sent).toContainEqual({
        name: 'brand-vault/getting-in.requested',
        id: `brand-vault-getting-in:website:${body.workspace.id}`,
        data: {
          schemaVersion: 1,
          orgId: body.organization.id,
          workspaceId: body.workspace.id,
          reason: 'website_saved',
          canSignUp: true,
        },
      });
      expect(body).toMatchObject({
        // Both are named after the website; the request carries no name.
        organization: { name: 'Ledgerline' },
        workspace: {
          orgId: body.organization.id,
          name: 'Ledgerline',
          websiteUrl: 'https://app.ledgerline.example/products',
          normalizedDomain: 'app.ledgerline.example',
        },
        authSync: 'converged',
      });
      expect(body.organization.id[14]).toBe('7');
      expect(body.workspace.id[14]).toBe('7');
      expect(body.operationId[14]).toBe('7');
      expect(body.workspace.ingestionKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(observed).toEqual(['organization', 'membership']);

      expect(
        await runtime.db
          .selectFrom('organizations')
          .select(['id', 'external_auth_id', 'status', 'created_by'])
          .where('id', '=', body.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        id: body.organization.id,
        external_auth_id: 'external-created-organization',
        status: 'active',
        created_by: user.id,
      });
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select(['external_auth_id', 'org_id', 'user_id', 'role', 'status'])
          .where('org_id', '=', body.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        external_auth_id: 'external-created-membership',
        org_id: body.organization.id,
        user_id: user.id,
        role: 'admin',
        status: 'active',
      });
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select(['id', 'status', 'action', 'resource_id'])
          .where('id', '=', body.operationId)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        id: body.operationId,
        status: 'succeeded',
        action: 'organization_setup',
        resource_id: body.organization.id,
      });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('org_id', '=', body.organization.id)
          .orderBy('created_at', 'asc')
          .orderBy('id', 'asc')
          .execute(),
      ).toEqual([
        { action: 'organization.setup_reserved' },
        { action: 'organization.setup_activated' },
      ]);

      await app.close();
    });
  }, 120_000);

  it('refuses a website whose host gives no company name before any write or provider call', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-no-name-creator',
      }).insert(runtime.db);
      let providerCalls = 0;
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(principal(user.external_auth_id)),
          },
          externalAuth: createExternalAuthStub({
            getOrganizationByExternalId: () => {
              providerCalls += 1;
              return Promise.resolve(null);
            },
            createOrganization: () => {
              providerCalls += 1;
              return Promise.reject(
                new ExternalAuthAdapterError('invalid_request'),
              );
            },
          }),
          now: () => NOW,
        },
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/organizations',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'create-no-name-organization',
        },
        payload: { initialWorkspace: { websiteUrl: 'co.uk' } },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'INVALID_WEBSITE_URL',
        message: "Enter your company's website.",
      });
      expect(providerCalls).toBe(0);
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('id')
          .unionAll(runtime.db.selectFrom('workspaces').select('id'))
          .unionAll(runtime.db.selectFrom('auth_sync_operations').select('id'))
          .execute(),
      ).toEqual([]);

      await app.close();
    });
  }, 120_000);

  it('returns the same committed outcome for an equal-key replay without repeating provider writes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-replay-creator',
      }).insert(runtime.db);
      let organizationWrites = 0;
      let membershipWrites = 0;
      let providerOrganization: ExternalAuthOrganization | null = null;
      let providerMembership: ExternalAuthMembership | null = null;
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(principal(user.external_auth_id)),
          },
          externalAuth: createExternalAuthStub({
            getOrganizationByExternalId: () =>
              Promise.resolve(providerOrganization),
            createOrganization: ({ externalId, name }) => {
              organizationWrites += 1;
              providerOrganization = {
                externalAuthId: 'external-replay-organization',
                externalId,
                name,
                updatedAt: NOW,
              };
              return Promise.resolve(providerOrganization);
            },
            listMemberships: () =>
              Promise.resolve(providerMembership ? [providerMembership] : []),
            createMembership: ({ externalOrgId, externalUserId, role }) => {
              membershipWrites += 1;
              providerMembership = {
                externalAuthId: 'external-replay-membership',
                externalOrgId,
                externalUserId,
                role,
                status: 'active',
                updatedAt: NOW,
              };
              return Promise.resolve(providerMembership);
            },
          }),
          now: () => NOW,
        },
      });
      const request = {
        method: 'POST' as const,
        url: '/v1/organizations',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'replay-organization-create',
        },
        payload: {
          initialWorkspace: {
            websiteUrl: 'replay.example',
          },
        },
      };

      const first = await app.inject(request);
      const second = await app.inject(request);

      expect(first.statusCode, first.body).toBe(201);
      expect(second.statusCode, second.body).toBe(201);
      expect(second.json()).toEqual(first.json());
      // Fails if someone drops the replay's send: a first send that failed
      // after its commit would leave the workspace with no getting in.
      const workspaceId = first.json<{ workspace: { id: string } }>().workspace
        .id;
      expect(
        sent.filter(
          (event) =>
            (event as { id?: string }).id ===
            `brand-vault-getting-in:website:${workspaceId}`,
        ),
      ).toHaveLength(2);
      expect(organizationWrites).toBe(1);
      expect(membershipWrites).toBe(1);
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '1' });

      await app.close();
    });
  }, 120_000);

  it('serializes different-key self-create requests so one identity can reserve only one organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-concurrent-creator',
      }).insert(runtime.db);
      let providerOrganization: ExternalAuthOrganization | null = null;
      let providerMembership: ExternalAuthMembership | null = null;
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(principal(user.external_auth_id)),
          },
          externalAuth: createExternalAuthStub({
            getOrganizationByExternalId: () =>
              Promise.resolve(providerOrganization),
            createOrganization: ({ externalId, name }) => {
              providerOrganization = {
                externalAuthId: 'external-concurrent-organization',
                externalId,
                name,
                updatedAt: NOW,
              };
              return Promise.resolve(providerOrganization);
            },
            listMemberships: () =>
              Promise.resolve(providerMembership ? [providerMembership] : []),
            createMembership: ({ externalOrgId, externalUserId, role }) => {
              providerMembership = {
                externalAuthId: 'external-concurrent-membership',
                externalOrgId,
                externalUserId,
                role,
                status: 'active',
                updatedAt: NOW,
              };
              return Promise.resolve(providerMembership);
            },
          }),
          now: () => NOW,
        },
      });

      const results = await Promise.all(
        ['concurrent-create-a', 'concurrent-create-b'].map(
          (idempotencyKey, index) =>
            app.inject({
              method: 'POST',
              url: '/v1/organizations',
              headers: {
                authorization: 'Bearer test-access-token',
                'idempotency-key': idempotencyKey,
              },
              payload: {
                initialWorkspace: {
                  websiteUrl: `concurrent-${index}.example`,
                },
              },
            }),
        ),
      );

      expect(results.map((result) => result.statusCode).sort()).toEqual([
        201, 409,
      ]);
      for (const table of [
        'organizations',
        'workspaces',
        'organization_memberships',
        'auth_sync_operations',
      ] as const) {
        expect(
          await runtime.db
            .selectFrom(table)
            .select(({ fn }) => fn.countAll<string>().as('count'))
            .executeTakeFirstOrThrow(),
        ).toEqual({ count: '1' });
      }

      await app.close();
    });
  }, 120_000);

  it.each([
    ['transport_outcome_unknown', 'outcome_unknown'],
    ['transport_before_send', 'in_progress'],
  ] as const)(
    'keeps the self-create reservation recoverable for %s',
    async (kind, expectedStatus) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const user = await userBuilder({
          externalAuthId: 'external-ambiguous-creator',
        }).insert(runtime.db);
        const app = await buildOrganizationApp({
          runtime,
          authTenant: {
            accessTokenVerifier: {
              verifyAccessToken: () =>
                Promise.resolve(principal(user.external_auth_id)),
            },
            externalAuth: createExternalAuthStub({
              getOrganizationByExternalId: () => Promise.resolve(null),
              createOrganization: () =>
                Promise.reject(new ExternalAuthAdapterError(kind)),
            }),
            now: () => NOW,
          },
        });

        const response = await app.inject({
          method: 'POST',
          url: '/v1/organizations',
          headers: {
            authorization: 'Bearer test-access-token',
            'idempotency-key': `recoverable-organization-create-${kind}`,
          },
          payload: {
            initialWorkspace: {
              websiteUrl: 'pending.example',
            },
          },
        });

        expect(response.statusCode, response.body).toBe(202);
        const body = response.json<{ operationId: string; status: string }>();
        expect(body.status).toBe(expectedStatus);
        expect(
          await runtime.db
            .selectFrom('organizations')
            .select(['status', 'external_auth_id', 'created_by'])
            .executeTakeFirstOrThrow(),
        ).toEqual({
          status: 'pending_setup',
          external_auth_id: null,
          created_by: user.id,
        });
        expect(
          await runtime.db
            .selectFrom('organization_memberships')
            .select(({ fn }) => fn.countAll<string>().as('count'))
            .executeTakeFirstOrThrow(),
        ).toEqual({ count: '0' });
        expect(
          await runtime.db
            .selectFrom('auth_sync_operations')
            .select(['id', 'status', 'attempt_count'])
            .where('id', '=', body.operationId)
            .executeTakeFirstOrThrow(),
        ).toEqual({
          id: body.operationId,
          status: expectedStatus,
          attempt_count: 1,
        });

        await app.close();
      });
    },
    120_000,
  );

  it('terminalizes a conclusive provider rejection and replays it without another external write', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-rejected-creator',
      }).insert(runtime.db);
      let providerWrites = 0;
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(principal(user.external_auth_id)),
          },
          externalAuth: createExternalAuthStub({
            getOrganizationByExternalId: () => Promise.resolve(null),
            createOrganization: () => {
              providerWrites += 1;
              return Promise.reject(
                new ExternalAuthAdapterError('invalid_request'),
              );
            },
          }),
          now: () => NOW,
        },
      });
      const request = {
        method: 'POST' as const,
        url: '/v1/organizations',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'rejected-organization-create',
        },
        payload: {
          initialWorkspace: {
            websiteUrl: 'rejected.example',
          },
        },
      };

      const first = await app.inject(request);
      const replay = await app.inject(request);

      expect(first.statusCode, first.body).toBe(502);
      expect(first.json()).toMatchObject({ code: 'UPSTREAM_REJECTED' });
      expect(replay.statusCode, replay.body).toBe(502);
      expect(replay.json()).toMatchObject({ code: 'UPSTREAM_REJECTED' });
      expect(providerWrites).toBe(1);
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select(['status', 'last_error_code', 'next_attempt_at'])
          .executeTakeFirstOrThrow(),
      ).toEqual({
        status: 'failed',
        last_error_code: 'EXTERNAL_AUTH_INVALID_REQUEST',
        next_attempt_at: null,
      });

      await app.close();
    });
  }, 120_000);
});

describe('organization reads and rename', () => {
  it('paginates every active organization for the current identity without embedding tenant scope in the cursor', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const currentUser = await userBuilder({
        externalAuthId: 'external-organization-list-user',
      }).insert(runtime.db);
      const firstCreator = await userBuilder().insert(runtime.db);
      const secondCreator = await userBuilder().insert(runtime.db);
      const firstOrganization = await organizationBuilder({
        createdBy: firstCreator.id,
        name: 'First Organization',
      }).insert(runtime.db);
      const secondOrganization = await organizationBuilder({
        createdBy: secondCreator.id,
        name: 'Second Organization',
      }).insert(runtime.db);
      const firstMembership = await membershipBuilder({
        orgId: firstOrganization.id,
        userId: currentUser.id,
        role: 'member',
      }).insert(runtime.db);
      const secondMembership = await membershipBuilder({
        orgId: secondOrganization.id,
        userId: currentUser.id,
        role: 'admin',
      }).insert(runtime.db);
      const firstJoinedAt = new Date('2026-08-14T00:00:00.000Z');
      const secondJoinedAt = new Date('2026-08-15T00:00:00.000Z');
      await runtime.db
        .updateTable('organization_memberships')
        .set({ created_at: firstJoinedAt })
        .where('id', '=', firstMembership.id)
        .execute();
      await runtime.db
        .updateTable('organization_memberships')
        .set({ created_at: secondJoinedAt })
        .where('id', '=', secondMembership.id)
        .execute();
      await workspaceBuilder({
        orgId: firstOrganization.id,
        createdBy: firstCreator.id,
        normalizedDomain: 'gone.example',
        deletedAt: new Date('2026-01-01T00:00:00.000Z'),
        deletedBy: firstCreator.id,
      }).insert(runtime.db);
      await workspaceBuilder({
        orgId: firstOrganization.id,
        createdBy: firstCreator.id,
        normalizedDomain: 'first.example',
      }).insert(runtime.db);
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(principal(currentUser.external_auth_id)),
          },
          externalAuth: createExternalAuthStub(),
          now: () => NOW,
        },
      });

      const firstPage = await app.inject({
        method: 'GET',
        url: '/v1/me/organizations?limit=1',
        headers: { authorization: 'Bearer test-access-token' },
      });

      expect(firstPage.statusCode, firstPage.body).toBe(200);
      const firstBody = firstPage.json<{
        items: Array<{
          id: string;
          name: string;
          role: string;
          normalizedDomain: string | null;
        }>;
        nextCursor: string | null;
      }>();
      expect(firstBody.items).toEqual([
        {
          id: firstOrganization.id,
          name: 'First Organization',
          role: 'member',
          normalizedDomain: 'first.example',
        },
      ]);
      expect(firstBody.nextCursor).not.toBeNull();
      const decodedCursor = JSON.parse(
        Buffer.from(firstBody.nextCursor!, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      expect(decodedCursor).toEqual({
        v: 1,
        kind: 'current_user_organizations',
        createdAt: firstJoinedAt.toISOString(),
        id: firstMembership.id,
      });
      expect(JSON.stringify(decodedCursor)).not.toContain(firstOrganization.id);

      const secondPage = await app.inject({
        method: 'GET',
        url: `/v1/me/organizations?limit=1&cursor=${encodeURIComponent(
          firstBody.nextCursor!,
        )}`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(secondPage.statusCode, secondPage.body).toBe(200);
      expect(secondPage.json()).toEqual({
        items: [
          {
            id: secondOrganization.id,
            name: 'Second Organization',
            role: 'admin',
            normalizedDomain: null,
          },
        ],
        nextCursor: null,
      });

      await app.close();
    });
  }, 120_000);

  it('commits an admin rename locally before provider synchronization and replays the same operation without another write', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-organization-admin',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-rename-organization',
        name: 'Old Name',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: organization.id,
        userId: user.id,
        role: 'admin',
      }).insert(runtime.db);
      await workspaceBuilder({
        orgId: organization.id,
        createdBy: user.id,
      }).insert(runtime.db);
      let providerWrites = 0;
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal(
                  user.external_auth_id,
                  organization.external_auth_id!,
                ),
              ),
          },
          externalAuth: createExternalAuthStub({
            updateOrganization: async ({ externalAuthId, name }) => {
              providerWrites += 1;
              expect(
                await runtime.db
                  .selectFrom('organizations')
                  .select('name')
                  .where('id', '=', organization.id)
                  .executeTakeFirstOrThrow(),
              ).toEqual({ name: 'New Name' });
              return {
                externalAuthId,
                externalId: organization.id,
                name,
                updatedAt: NOW,
              };
            },
          }),
          now: () => NOW,
        },
      });
      const request = {
        method: 'PATCH' as const,
        url: `/v1/organizations/${organization.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'rename-organization',
        },
        payload: { name: 'New Name' },
      };

      const first = await app.inject(request);
      const replay = await app.inject(request);

      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toMatchObject({
        organization: { id: organization.id, name: 'New Name' },
        authSync: 'converged',
      });
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json()).toEqual(first.json());
      expect(providerWrites).toBe(1);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('org_id', '=', organization.id)
          .execute(),
      ).toEqual([{ action: 'organization.renamed' }]);

      await app.close();
    });
  }, 120_000);

  // The rename is saved here and the client is told its sync failed. Why it
  // failed -- a revoked key, a request WorkOS refuses -- only a person can
  // fix, and nothing else would tell anyone, so it is reported, every time.
  it('reports a rename the identity provider refuses for good, and still answers it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-refused-rename-admin',
      }).insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: user.id,
        externalAuthId: 'external-refused-rename-organization',
        name: 'Old Name',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: organization.id,
        userId: user.id,
        role: 'admin',
      }).insert(runtime.db);
      await workspaceBuilder({
        orgId: organization.id,
        createdBy: user.id,
      }).insert(runtime.db);
      const refused = new ExternalAuthAdapterError(
        'authentication_or_configuration',
      );
      const reported: unknown[] = [];
      const app = await buildOrganizationApp({
        runtime,
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal(
                  user.external_auth_id,
                  organization.external_auth_id!,
                ),
              ),
          },
          externalAuth: createExternalAuthStub({
            updateOrganization: () => Promise.reject(refused),
          }),
          now: () => NOW,
        },
        telemetry: {
          captureException: (error) => {
            reported.push(error);
          },
          startCheckIn: () => 'check-in',
          checkIn: () => undefined,
          flush: () => Promise.resolve(true),
        },
      });

      const response = await app.inject({
        method: 'PATCH',
        url: `/v1/organizations/${organization.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'refused-rename',
        },
        payload: { name: 'New Name' },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ authSync: 'failed' });
      expect(reported).toEqual([refused]);
      await app.close();
    });
  }, 120_000);
});
