import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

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

const principal: AuthenticatedPrincipal = {
  mode: 'direct_user',
  caller: {
    type: 'user',
    externalAuthUserId: 'external-user-authentication-test',
  },
  authority: { externalAuthUserId: 'external-user-authentication-test' },
  externalAuthSessionId: 'session-authentication-test',
  tokenId: 'token-id-authentication-test',
  issuedAt: new Date('2026-08-15T00:00:00.000Z'),
  expiresAt: new Date('2026-08-15T01:00:00.000Z'),
};

function databaseWithoutClose(runtime: DatabaseRuntime): DatabaseRuntime {
  return { ...runtime, close: () => Promise.resolve() };
}

describe('authentication plugin', () => {
  it.each([
    [
      'revoked',
      {
        credentialStatus: 'invalid',
        registrationId: 'agent-registration-authentication-test',
        externalAuthOrgId: 'external-org-authentication-test',
        registrationStatus: 'revoked',
      },
      401,
      'AUTHENTICATION_REQUIRED',
    ],
    [
      'expired',
      {
        credentialStatus: 'valid',
        registrationId: 'agent-registration-authentication-test',
        externalAuthOrgId: 'external-org-authentication-test',
        registrationStatus: 'expired',
      },
      401,
      'AUTHENTICATION_REQUIRED',
    ],
    [
      'mismatched registration',
      {
        credentialStatus: 'valid',
        registrationId: 'different-agent-registration',
        externalAuthOrgId: 'external-org-authentication-test',
        registrationStatus: 'verified',
      },
      401,
      'AUTHENTICATION_REQUIRED',
    ],
    [
      'mismatched organization',
      {
        credentialStatus: 'valid',
        registrationId: 'agent-registration-authentication-test',
        externalAuthOrgId: 'different-external-org',
        registrationStatus: 'verified',
      },
      401,
      'AUTHENTICATION_REQUIRED',
    ],
    [
      'generically invalid credential with a verified registration',
      {
        credentialStatus: 'invalid',
        registrationId: 'agent-registration-authentication-test',
        externalAuthOrgId: 'external-org-authentication-test',
        registrationStatus: 'verified',
      },
      401,
      'AUTHENTICATION_REQUIRED',
    ],
  ] as const)(
    'checks every protected agent credential online and rejects %s state',
    async (_label, validation, expectedStatus, expectedCode) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const validatedCredentials: Array<{
          credential: string;
          registrationId: string;
        }> = [];
        const claimedAgent: AuthenticatedPrincipal = {
          mode: 'claimed_agent',
          caller: {
            type: 'agent',
            ref: 'agent-registration-authentication-test',
          },
          authority: {
            externalAuthUserId: 'external-user-authentication-test',
          },
          externalAuthOrgId: 'external-org-authentication-test',
          scopes: ['product:access'],
          tokenId: 'agent-token-authentication-test',
          issuedAt: new Date('2026-08-15T00:00:00.000Z'),
          expiresAt: new Date('2026-08-15T01:00:00.000Z'),
        };
        const app = await buildApp({
          config,
          database: databaseWithoutClose(runtime),
          authTenant: {
            accessTokenVerifier: {
              verifyAccessToken: () => Promise.resolve(claimedAgent),
            },
            agentCredentialValidator: {
              validateCredential: (input) => {
                validatedCredentials.push(input);
                return Promise.resolve(validation);
              },
            },
            externalAuth: createExternalAuthStub(),
          },
        });

        const response = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: { authorization: 'Bearer synthetic-agent-credential' },
        });
        if (validation.registrationStatus === 'revoked') {
          const repeated = await app.inject({
            method: 'POST',
            url: '/v1/auth/bootstrap',
            headers: { authorization: 'Bearer synthetic-agent-credential' },
          });
          expect(repeated.statusCode).toBe(401);
        }

        expect(response.statusCode, response.body).toBe(expectedStatus);
        expect(response.json()).toMatchObject({ code: expectedCode });
        expect(validatedCredentials).toEqual(
          Array.from(
            {
              length: validation.registrationStatus === 'revoked' ? 2 : 1,
            },
            () => ({
              credential: 'synthetic-agent-credential',
              registrationId: 'agent-registration-authentication-test',
            }),
          ),
        );
        expect(response.body).not.toContain('synthetic-agent-credential');
        const securityFacts = await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_ref', 'metadata', 'dedupe_key'])
          .execute();
        expect(securityFacts).toEqual(
          validation.registrationStatus === 'revoked'
            ? [
                {
                  action: 'agent.credential_revocation_observed',
                  resource_ref: 'agent-registration-authentication-test',
                  metadata: { tokenId: 'agent-token-authentication-test' },
                  dedupe_key:
                    'agent-revocation:agent-registration-authentication-test:agent-token-authentication-test',
                },
              ]
            : [],
        );
        await app.close();
      });
    },
    120_000,
  );

  it('fails agent validation closed with 503 while human authentication bypasses the agent validator', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const claimedAgent: AuthenticatedPrincipal = {
        mode: 'claimed_agent',
        caller: { type: 'agent', ref: 'agent-registration-unavailable' },
        authority: {
          externalAuthUserId: principal.authority.externalAuthUserId,
        },
        externalAuthOrgId: 'external-org-unavailable',
        scopes: ['product:access'],
        tokenId: 'agent-token-unavailable',
        issuedAt: principal.issuedAt,
        expiresAt: principal.expiresAt,
      };
      let currentPrincipal: AuthenticatedPrincipal = claimedAgent;
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.resolve(currentPrincipal),
          },
          agentCredentialValidator: {
            validateCredential: () =>
              Promise.reject(new Error('synthetic provider unavailable')),
          },
          externalAuth: createExternalAuthStub({
            getUser: () =>
              Promise.resolve({
                externalAuthId: principal.authority.externalAuthUserId,
                email: 'person@example.com',
                emailVerified: true,
                updatedAt: new Date('2026-08-15T00:00:00.000Z'),
              }),
          }),
        },
      });

      const unavailable = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer agent-credential' },
      });
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json()).toMatchObject({
        code: 'AGENT_CREDENTIAL_VALIDATION_UNAVAILABLE',
      });

      currentPrincipal = principal;
      const human = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer human-credential' },
      });
      expect(human.statusCode, human.body).toBe(200);
      await app.close();
    });
  }, 120_000);

  it('accepts exactly one Bearer token and gives every malformed form the same safe denial', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const verifiedTokens: string[] = [];
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: (token) => {
            verifiedTokens.push(token);
            return Promise.resolve(principal);
          },
        },
        externalAuth: createExternalAuthStub({
          getUser: () =>
            Promise.resolve({
              externalAuthId: principal.authority.externalAuthUserId,
              email: 'person@example.com',
              emailVerified: true,
              updatedAt: new Date('2026-08-15T00:00:00.000Z'),
            }),
        }),
        now: () => new Date('2026-08-15T00:30:00.000Z'),
      };
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant,
      });

      for (const headers of [
        {},
        { authorization: 'Basic unsafe' },
        { authorization: 'Bearer' },
        { authorization: 'Bearer first, Bearer second' },
      ]) {
        const response = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers,
        });
        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({
          code: 'AUTHENTICATION_REQUIRED',
          message:
            'Sign in to continue. Send one header: Authorization: Bearer <token>.',
        });
        expect(response.body).not.toContain('unsafe');
      }

      const accepted = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer opaque-secret-token' },
      });
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(verifiedTokens).toEqual(['opaque-secret-token']);
      expect(accepted.body).not.toContain('opaque-secret-token');

      await app.close();
    });
  }, 120_000);

  it('refuses a connected-app token on every /v1 guard, even for an active member', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_connected_app_test',
        orgExternalAuthId: 'org_connected_app_test',
      });
      const connectedApp: AuthenticatedPrincipal = {
        mode: 'connected_app',
        readOnly: false,
        caller: {
          type: 'app',
          ref: 'client_connected_app_test',
          interface: 'mcp',
        },
        authority: { externalAuthUserId: 'user_connected_app_test' },
        externalAuthOrgId: 'org_connected_app_test',
        externalAuthSessionId: 'consent_connected_app_test',
        tokenId: 'token_connected_app_test',
        issuedAt: principal.issuedAt,
        expiresAt: principal.expiresAt,
      };
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.resolve(connectedApp),
          },
          externalAuth: createExternalAuthStub(),
        },
      });

      for (const [method, url] of [
        ['POST', '/v1/auth/bootstrap'],
        ['GET', '/v1/me/context'],
      ] as const) {
        const response = await app.inject({
          method,
          url,
          headers: { authorization: 'Bearer connected-app-token' },
        });
        expect(response.statusCode, `${method} ${url}`).toBe(401);
        expect(response.json()).toMatchObject({
          code: 'AUTHENTICATION_REQUIRED',
        });
      }
      await app.close();
    });
  }, 120_000);
});
