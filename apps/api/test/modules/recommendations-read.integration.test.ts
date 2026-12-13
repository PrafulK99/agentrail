import {
  recommendationDetailSchema,
  recommendationListResponseSchema,
} from '@agentrail/contracts';
import type { RecommendationUpsert } from '../../src/modules/recommendations/pass.js';
import {
  listRows,
  upsertRows,
} from '../../src/modules/recommendations/repository.js';
import { writePass } from '../../src/modules/recommendations/service.js';
import { auditWriter } from '../../src/audit/audit-writer.js';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-09-22T06:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };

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

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    externalAuthSessionId: 'session-recommendation-test',
    tokenId: 'token-recommendation-test',
    issuedAt: new Date('2026-09-22T05:00:00.000Z'),
    expiresAt: new Date('2026-09-22T07:00:00.000Z'),
  };
}

function buildRecommendationApp(input: {
  runtime: DatabaseRuntime;
  currentPrincipal: () => AuthenticatedPrincipal;
}) {
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(input.currentPrincipal()),
    },
    // A claimed agent's registration is verified, as WorkOS would say.
    agentCredentialValidator: {
      validateCredential: ({ registrationId }) => {
        const org = input.currentPrincipal().externalAuthOrgId;
        return Promise.resolve({
          credentialStatus: 'valid',
          registrationId,
          ...(org === undefined ? {} : { externalAuthOrgId: org }),
          registrationStatus: 'verified',
        });
      },
    },
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
  };
  return buildApp({
    config,
    database: databaseWithoutClose(input.runtime),
    authTenant,
  });
}

// Labelled: Mailer's workspace, blocked at `api.mailer.test/emails` on two
// pairs, and a choose problem on its transactional-email ask.
const CC = '01960000-0000-7000-8000-0000000000cc';
const CX = '01960000-0000-7000-8000-0000000000cd';
const ASK = '01960000-0000-7000-8000-00000000a5c0';

function upsert(
  overrides: Partial<RecommendationUpsert> = {},
): RecommendationUpsert {
  return {
    key: {
      whatHappened: 'blocked',
      place: 'api.mailer.test/emails',
      scenarioId: null,
    },
    stage: 'use',
    surface: 'api',
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    lastPass: {
      pairs: [{ agentModelId: CC, reached: 3, hit: 2 }],
      daysSeen: 1,
      choices: [],
      choseProduct: [],
      step: null,
      reachedBy: [],
      productName: 'Mailer',
      topic: null,
      request: 'POST /emails',
      reply: { status: 422, text: '{"name":"validation_error"}' },
      quote: null,
    },
    observations: [
      {
        runId: '01960000-0000-7000-8000-000000000011',
        seq: 12,
        agentModelId: CC,
      },
    ],
    cause: null,
    truth: null,
    reachedRunIds: [],
    hitRunIds: ['01960000-0000-7000-8000-000000000011'],
    ...overrides,
  };
}

async function idOf(
  runtime: DatabaseRuntime,
  scope: { orgId: string; workspaceId: string },
  place: string,
) {
  const row = await runtime.db
    .selectFrom('recommendations')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('place', '=', place)
    .executeTakeFirstOrThrow();
  return row.id;
}

async function setUp(
  runtime: DatabaseRuntime,
  mode: 'direct_user' | 'claimed_agent' = 'direct_user',
) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const externalAuthOrgId = graph.organization.external_auth_id;
  if (externalAuthOrgId === null)
    throw new Error('The active organization requires its external id.');
  const app = await buildRecommendationApp({
    runtime,
    currentPrincipal: (): AuthenticatedPrincipal =>
      mode === 'direct_user'
        ? principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId,
          })
        : {
            mode: 'claimed_agent',
            caller: { type: 'agent', ref: 'agent_recommendation_test' },
            authority: { externalAuthUserId: graph.user.external_auth_id },
            externalAuthOrgId,
            scopes: ['product:access'],
            tokenId: 'token-recommendation-agent',
            issuedAt: new Date('2026-09-22T05:00:00.000Z'),
            expiresAt: new Date('2026-09-22T07:00:00.000Z'),
          },
  });
  return { graph, scope, app };
}

describe('recommendation reads', () => {
  // Fails if search bypasses the display projection, treats wildcards as
  // patterns, or counts after applying a facet's own filter or the cursor.
  it('searches visible rows and counts across facets before paging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope, app } = await setUp(runtime);
      const sibling = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db);
      const base = upsert();
      const signup = upsert({
        key: { ...base.key, place: 'POST https://example.com/sign-up' },
        stage: 'sign_up',
        surface: 'sign_up',
        firstSeenAt: new Date(NOW.getTime() - 1000),
        lastPass: {
          ...base.lastPass,
          displayPlace: 'Signup form at 100% zoom',
        },
      });
      const fixed = upsert({
        key: { ...base.key, place: 'https://example.com/contacts' },
      });
      const unmatched = upsert({
        key: { ...base.key, place: 'https://example.com/settings' },
        lastPass: { ...base.lastPass, productName: 'Other' },
      });
      try {
        await upsertRows(
          runtime.db,
          scope,
          [base, signup, fixed, unmatched],
          NOW,
        );
        await upsertRows(
          runtime.db,
          { ...scope, workspaceId: sibling.id },
          [base],
          NOW,
        );
        await upsertRows(
          runtime.db,
          { orgId: other.organization.id, workspaceId: other.workspace.id },
          [base],
          NOW,
        );
        const openId = await idOf(runtime, scope, base.key.place);
        const signupId = await idOf(runtime, scope, signup.key.place);
        const fixedId = await idOf(runtime, scope, fixed.key.place);
        await runtime.db
          .updateTable('recommendations')
          .set({ status: 'fixed' })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('id', '=', fixedId)
          .execute();

        const url = `/v1/workspaces/${scope.workspaceId}/recommendations`;
        const list = async (query: Record<string, string>) => {
          const response = await app.inject({
            method: 'GET',
            url,
            query,
            headers: AUTHORIZATION,
          });
          expect(response.statusCode, response.body).toBe(200);
          return recommendationListResponseSchema.parse(response.json());
        };

        expect(
          (await list({ q: '  FORM AT 100%  ' })).items.map(({ id }) => id),
        ).toEqual([signupId]);
        expect((await list({ q: '%' })).items.map(({ id }) => id)).toEqual([
          signupId,
        ]);
        expect((await list({ q: 'example.com/sign-up' })).items).toEqual([]);
        const query = {
          q: "CaN'T uSe MaIl",
          status: 'open',
          stage: 'use',
          limit: '1',
        };
        const first = await list(query);
        expect(first.items.map(({ id }) => id)).toEqual([openId]);
        expect(first.counts).toEqual({
          status: { open: 2, fixed: 1, muted: 0 },
          stage: { find: 0, choose: 0, use: 2 },
        });
        if (first.nextCursor === null)
          throw new Error('Expected the sign-up row on page two');
        const second = await list({ ...query, cursor: first.nextCursor });
        expect(second.items.map(({ id, stage }) => ({ id, stage }))).toEqual([
          { id: signupId, stage: 'sign_up' },
        ]);
        expect(second.nextCursor).toBeNull();
        expect(second.counts).toEqual(first.counts);

        const choose = await list({ ...query, stage: 'choose' });
        expect(choose.items).toEqual([]);
        expect(choose.counts).toEqual({
          status: { open: 0, fixed: 0, muted: 0 },
          stage: { find: 0, choose: 0, use: 2 },
        });
      } finally {
        await app.close();
      }
    });
  });

  // Fails if either read drops workspace scope, the list stops paging, the
  // list sends `hitRuns` without the opt-in (an older strict reader rejects
  // the key), or `hitRuns` stops summing every pair.
  it('authenticates and pages within one workspace', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope, app } = await setUp(runtime);
      const sibling = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db);
      const twoPairs = upsert();
      await upsertRows(
        runtime.db,
        scope,
        [
          {
            ...twoPairs,
            lastPass: {
              ...twoPairs.lastPass,
              pairs: [
                { agentModelId: CC, reached: 3, hit: 2 },
                { agentModelId: CX, reached: 2, hit: 1 },
              ],
            },
          },
        ],
        NOW,
      );
      await upsertRows(
        runtime.db,
        { ...scope, workspaceId: sibling.id },
        [upsert()],
        NOW,
      );
      await upsertRows(
        runtime.db,
        { orgId: other.organization.id, workspaceId: other.workspace.id },
        [upsert()],
        NOW,
      );
      await upsertRows(
        runtime.db,
        scope,
        [
          upsert({
            key: {
              whatHappened: 'blocked',
              place: 'api.mailer.test/contacts',
              scenarioId: null,
            },
            firstSeenAt: new Date(NOW.getTime() - 1000),
          }),
        ],
        NOW,
      );
      const rowId = await idOf(runtime, scope, 'api.mailer.test/emails');
      const url = `/v1/workspaces/${scope.workspaceId}/recommendations`;
      try {
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
        const firstBody: unknown = (
          await app.inject({
            method: 'GET',
            url: `${url}?limit=1`,
            headers: AUTHORIZATION,
          })
        ).json();
        const first = recommendationListResponseSchema.parse(firstBody);
        expect(first.items.map((item) => item.id)).toEqual([rowId]);
        expect(first.items[0]).toMatchObject({
          status: 'open',
          cause: null,
          headline: "Agents can't use Mailer",
        });
        // Without the opt-in, the items keep the shape older readers know.
        expect(JSON.stringify(firstBody)).not.toContain('hitRuns');
        const withHits = recommendationListResponseSchema.parse(
          (
            await app.inject({
              method: 'GET',
              url: `${url}?limit=1&includeHitRuns=true`,
              headers: AUTHORIZATION,
            })
          ).json(),
        );
        expect(withHits.items[0]?.hitRuns).toEqual({ hit: 3, reached: 5 });
        const second = recommendationListResponseSchema.parse(
          (
            await app.inject({
              method: 'GET',
              url: `${url}?limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`,
              headers: AUTHORIZATION,
            })
          ).json(),
        );
        expect(second.items).toHaveLength(1);
        expect(second.nextCursor).toBeNull();
        const detail = recommendationDetailSchema.parse(
          (
            await app.inject({
              method: 'GET',
              url: `${url}/${rowId}`,
              headers: AUTHORIZATION,
            })
          ).json(),
        );
        expect(detail.place).toBe('api.mailer.test/emails');
        expect(detail).not.toHaveProperty('hitRuns');
        expect(detail.prompt).toContain('POST /emails');
        const wrongWorkspace = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${sibling.id}/recommendations/${rowId}`,
          headers: AUTHORIZATION,
        });
        expect(wrongWorkspace.statusCode).toBe(404);
        const foreignWorkspace = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${other.workspace.id}/recommendations`,
          headers: AUTHORIZATION,
        });
        expect(foreignWorkspace.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone drops the shown predicate: a find or choose problem not
  // proven true would reach a customer.
  it('shows a find or choose problem only once it is proven true', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, app } = await setUp(runtime);
      const topic = await runtime.db
        .insertInto('topics')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          name: 'Transactional email',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('scenarios')
        .values({
          id: ASK,
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          topic_id: topic.id,
          kind: 'not_named',
          product_key: 'mailer',
        })
        .execute();
      const choose = upsert({
        key: {
          whatHappened: 'picked_a_competitor',
          place: 'mailer.test',
          scenarioId: ASK,
        },
        stage: 'choose',
        surface: 'website',
      });
      await upsertRows(runtime.db, scope, [choose], NOW);
      const rowId = await idOf(runtime, scope, 'mailer.test');
      const url = `/v1/workspaces/${scope.workspaceId}/recommendations`;
      try {
        const list = async () =>
          recommendationListResponseSchema.parse(
            (
              await app.inject({ method: 'GET', url, headers: AUTHORIZATION })
            ).json(),
          ).items;
        expect(await list()).toEqual([]);
        expect(
          (
            await app.inject({
              method: 'GET',
              url: `${url}/${rowId}`,
              headers: AUTHORIZATION,
            })
          ).statusCode,
        ).toBe(404);
        await upsertRows(
          runtime.db,
          scope,
          [
            {
              ...choose,
              lastPass: {
                ...choose.lastPass,
                askText: 'Send a PGP-encrypted receipt',
              },
              truth: {
                route: 'capability',
                vaultVersionId: '01960000-0000-7000-8000-0000000000b1',
                verdict: 'proven',
                scenarioVersionId: '01960000-0000-7000-8000-0000000000b2',
                capabilityKey: 'send-email',
                factIds: [],
              },
            },
          ],
          NOW,
        );
        expect((await list()).map((item) => item.id)).toEqual([rowId]);
        const search = async (stage: 'choose' | 'use') =>
          recommendationListResponseSchema.parse(
            (
              await app.inject({
                method: 'GET',
                url,
                query: { q: 'pgp-ENCRYPTED', stage },
                headers: AUTHORIZATION,
              })
            ).json(),
          );
        expect((await search('choose')).items.map(({ id }) => id)).toEqual([
          rowId,
        ]);
        expect(await search('use')).toMatchObject({
          items: [],
          counts: { stage: { find: 0, choose: 1, use: 0 } },
        });
        await runtime.db
          .updateTable('scenarios')
          .set({ deleted_at: NOW })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('id', '=', ASK)
          .execute();
        expect(await list()).toEqual([]);
        expect((await search('choose')).counts.stage.choose).toBe(0);
        expect(
          (
            await app.inject({
              method: 'GET',
              url: `${url}/${rowId}`,
              headers: AUTHORIZATION,
            })
          ).statusCode,
        ).toBe(404);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if the badge includes another workspace, a non-open row,
  // an unproven recommendation, or one attached to a deleted scenario.
  it('counts all and only the visible open recommendations for the badge', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope, app } = await setUp(runtime);
      const db = runtime.db;
      const sibling = await workspaceBuilder({
        orgId: scope.orgId,
        createdBy: graph.user.id,
      }).insert(db);
      const foreign = await insertActiveOrganizationGraph(db);
      const tenant = { org_id: scope.orgId, workspace_id: scope.workspaceId };
      const topic = await db
        .insertInto('topics')
        .values({
          ...tenant,
          name: 'Transactional email',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const deletedAsk = await db
        .insertInto('scenarios')
        .values({
          ...tenant,
          topic_id: topic.id,
          kind: 'named',
          product_key: 'kestrel',
          deleted_at: NOW,
          deleted_by: graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const unprovenAsk = await db
        .insertInto('scenarios')
        .values({
          ...tenant,
          topic_id: topic.id,
          kind: 'not_named',
          product_key: 'kestrel',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const at = (place: string) =>
        upsert({
          key: { whatHappened: 'blocked', place, scenarioId: null },
        });

      await upsertRows(
        db,
        scope,
        [
          at('POST https://example.com/messages'),
          at('GET https://example.com/templates'),
          at('POST https://example.com/fixed'),
          at('POST https://example.com/muted'),
          upsert({
            key: {
              whatHappened: 'picked_a_competitor',
              place: 'example.com',
              scenarioId: unprovenAsk.id,
            },
            stage: 'choose',
            surface: 'website',
          }),
          upsert({
            key: {
              whatHappened: 'blocked',
              place: 'POST https://example.com/retired',
              scenarioId: deletedAsk.id,
            },
            stage: 'choose',
            truth: {
              route: 'capability',
              vaultVersionId: '01960000-0000-7000-8000-0000000000b1',
              verdict: 'proven',
              scenarioVersionId: '01960000-0000-7000-8000-0000000000b2',
              capabilityKey: 'send-email',
              factIds: [],
            },
          }),
        ],
        NOW,
      );
      await db
        .updateTable('recommendations')
        .set({ status: 'fixed' })
        .where(
          'id',
          '=',
          await idOf(runtime, scope, 'POST https://example.com/fixed'),
        )
        .execute();
      await db
        .updateTable('recommendations')
        .set({ status: 'muted', muted_reason: 'Retired endpoint' })
        .where(
          'id',
          '=',
          await idOf(runtime, scope, 'POST https://example.com/muted'),
        )
        .execute();
      await upsertRows(
        db,
        { ...scope, workspaceId: sibling.id },
        [upsert()],
        NOW,
      );
      await upsertRows(
        db,
        { orgId: foreign.organization.id, workspaceId: foreign.workspace.id },
        [upsert()],
        NOW,
      );
      await db
        .updateTable('organization_memberships')
        .set({ role: 'member' })
        .where('id', '=', graph.membership.id)
        .execute();

      const url = `/v1/workspaces/${scope.workspaceId}/recommendations`;
      const get = (path: string) =>
        app.inject({ method: 'GET', url: path, headers: AUTHORIZATION });
      try {
        const badge = await get(`${url}/badge`);
        expect(badge.statusCode, badge.body).toBe(200);
        expect(badge.json()).toEqual({ open: 2 });
        const first = await get(`${url}?status=open&limit=1`);
        expect(first.statusCode, first.body).toBe(200);
        const page = recommendationListResponseSchema.parse(first.json());
        expect(page.items).toHaveLength(1);
        if (page.nextCursor === null)
          throw new Error('Expected a second open recommendation.');
        const second = await get(
          `${url}?status=open&limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
        );
        expect(second.statusCode, second.body).toBe(200);
        const next = recommendationListResponseSchema.parse(second.json());
        expect(next.items).toHaveLength(1);
        expect(next.nextCursor).toBeNull();
        expect(badge.json()).toEqual({
          open: page.items.length + next.items.length,
        });
        expect(
          (
            await get(
              `/v1/workspaces/${foreign.workspace.id}/recommendations/badge`,
            )
          ).statusCode,
        ).toBe(404);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if mute requires a body or a reason field, or stores a reason
  // when the caller did not provide one.
  it.each([
    ['omitted', {}],
    ['empty', { payload: {} }],
  ] as const)('mutes with an %s body', async (_kind, body) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, app } = await setUp(runtime);
      try {
        await upsertRows(runtime.db, scope, [upsert()], NOW);
        const id = await idOf(runtime, scope, upsert().key.place);
        const response = await app.inject({
          method: 'POST',
          url: `/v1/workspaces/${scope.workspaceId}/recommendations/${id}/mute`,
          headers: AUTHORIZATION,
          ...body,
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(recommendationDetailSchema.parse(response.json())).toMatchObject(
          {
            status: 'muted',
            mutedReason: null,
          },
        );
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone accepts a blank reason, mutes a muted row, drops
  // the audit event, or leaves the reason when unmuting.
  it('mutes with a reason, keeps who in the audit record, and unmutes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, app } = await setUp(runtime);
      await upsertRows(runtime.db, scope, [upsert()], NOW);
      const rowId = await idOf(runtime, scope, 'api.mailer.test/emails');
      const url = `/v1/workspaces/${scope.workspaceId}/recommendations/${rowId}`;
      try {
        const mute = (reason: string) =>
          app.inject({
            method: 'POST',
            url: `${url}/mute`,
            headers: AUTHORIZATION,
            payload: { reason },
          });
        expect((await mute('  ')).statusCode).toBe(400);
        const muted = await mute('We retired this endpoint');
        expect(muted.statusCode).toBe(200);
        expect(recommendationDetailSchema.parse(muted.json())).toMatchObject({
          status: 'muted',
          mutedReason: 'We retired this endpoint',
        });
        expect((await mute('again')).statusCode).toBe(409);
        const audit = await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('resource_id', '=', rowId)
          .execute();
        expect(audit.map((row) => row.action)).toEqual([
          'recommendation.muted',
        ]);
        const unmuted = await app.inject({
          method: 'POST',
          url: `${url}/unmute`,
          headers: AUTHORIZATION,
        });
        expect(unmuted.statusCode, unmuted.body).toBe(200);
        expect(recommendationDetailSchema.parse(unmuted.json())).toMatchObject({
          status: 'open',
          mutedReason: null,
        });
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone lets an agent's credential mute: a person mutes, agents
  // read, whatever the tool catalog offers.
  it('refuses a mute from an agent', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, app } = await setUp(runtime, 'claimed_agent');
      await upsertRows(runtime.db, scope, [upsert()], NOW);
      const rowId = await idOf(runtime, scope, 'api.mailer.test/emails');
      try {
        const response = await app.inject({
          method: 'POST',
          url: `/v1/workspaces/${scope.workspaceId}/recommendations/${rowId}/mute`,
          headers: AUTHORIZATION,
          payload: { reason: 'An agent tried' },
        });
        expect(response.statusCode).toBe(403);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone drops the audit fact of a raised row or a status change
  // from runs, or lets the pass overwrite a row a person muted after the pass
  // listed it (HLD 10).
  it('audits what the pass raises and changes, and leaves a row muted in between', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, app } = await setUp(runtime);
      await app.close();
      const contacts = upsert({
        key: {
          whatHappened: 'blocked',
          place: 'api.mailer.test/contacts',
          scenarioId: null,
        },
      });
      await runtime.db.transaction().execute(async (tx) => {
        await writePass(tx, scope, {
          plan: { upserts: [upsert(), contacts], statusChanges: [] },
          stored: [],
          at: NOW,
          audits: auditWriter,
        });
      });
      const stored = await listRows(runtime.db, scope);
      const emails = stored.find(
        (row) => row.key.place === 'api.mailer.test/emails',
      );
      const other = stored.find(
        (row) => row.key.place === 'api.mailer.test/contacts',
      );
      if (emails === undefined || other === undefined)
        throw new Error('both rows are raised');
      // A person mutes `contacts` after the pass listed it as open.
      await runtime.db
        .updateTable('recommendations')
        .set({ status: 'muted', muted_reason: 'Retired endpoint' })
        .where('id', '=', other.id)
        .execute();
      const fixedRuns = ['01960000-0000-7000-8000-000000000021'];
      await runtime.db.transaction().execute(async (tx) => {
        await writePass(tx, scope, {
          plan: {
            upserts: [],
            statusChanges: [
              { id: emails.id, change: { to: 'fixed', runIds: fixedRuns } },
              { id: other.id, change: { to: 'fixed', runIds: fixedRuns } },
            ],
          },
          stored,
          at: new Date(NOW.getTime() + 60_000),
          audits: auditWriter,
        });
      });
      const rows = await runtime.db
        .selectFrom('recommendations')
        .select(['id', 'status', 'status_set_by'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .execute();
      expect(rows.find((row) => row.id === emails.id)).toMatchObject({
        status: 'fixed',
        status_set_by: { by: 'pass', runIds: fixedRuns },
      });
      expect(rows.find((row) => row.id === other.id)?.status).toBe('muted');
      const audit = await runtime.db
        .selectFrom('audit_events')
        .select(['resource_id', 'action'])
        .where('action', '=', 'recommendation.status_changed')
        .orderBy('created_at')
        .execute();
      expect(audit.map((row) => row.resource_id).sort()).toEqual(
        [emails.id, other.id, emails.id].sort(),
      );
    });
  });
});
