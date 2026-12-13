import type { TopicPage } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import { createSimulationCatalogueService } from '../../src/modules/simulations/catalogue-service.js';
import { ensureProductTopics } from '../../src/modules/topics/index.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  organizationBuilder,
  userBuilder,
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
    externalAuthSessionId: 'session-topic-test',
    tokenId: 'token-topic-test',
    issuedAt: new Date('2026-09-22T05:00:00.000Z'),
    expiresAt: new Date('2026-09-22T07:00:00.000Z'),
  };
}

function buildTopicApp(input: {
  runtime: DatabaseRuntime;
  currentPrincipal: () => AuthenticatedPrincipal;
}) {
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(input.currentPrincipal()),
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

describe('topics', () => {
  it('accepts overlapping names, renames one in place, and pages the list in a stable order', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-topic-admin',
        orgExternalAuthId: 'external-topic-org',
      });
      const app = await buildTopicApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });
      const url = `/v1/workspaces/${graph.workspace.id}/topics`;

      const created = [];
      for (const payload of [
        { name: 'Caching', description: 'Read-heavy paths.' },
        // Overlapping names are resolved by an Admin renaming them; V1
        // deliberately builds no merge workflow and no uniqueness.
        { name: 'Caching' },
        { name: 'Authentication' },
      ]) {
        const response = await app.inject({
          method: 'POST',
          url,
          headers: AUTHORIZATION,
          payload,
        });
        expect(response.statusCode, response.body).toBe(201);
        created.push(
          response.json<{ id: string; description: string | null }>(),
        );
      }
      expect(created[1]!.description).toBeNull();

      const renamed = await app.inject({
        method: 'PATCH',
        url: `${url}/${created[1]!.id}`,
        headers: AUTHORIZATION,
        payload: { name: 'Caching (edge)' },
      });
      expect(renamed.statusCode, renamed.body).toBe(200);
      expect(renamed.json()).toMatchObject({
        name: 'Caching (edge)',
        description: null,
      });

      const empty = await app.inject({
        method: 'PATCH',
        url: `${url}/${created[1]!.id}`,
        headers: AUTHORIZATION,
        payload: {},
      });
      expect(empty.statusCode).toBe(400);

      // A second "Caching" again, so two topics tie on name. The table pages
      // by name: fails if the order loses its tie-break on id (a tied topic
      // would repeat on both pages and the other go missing) or the total is
      // the page's length.
      const twin = await app.inject({
        method: 'POST',
        url,
        headers: AUTHORIZATION,
        payload: { name: 'Caching' },
      });
      expect(twin.statusCode, twin.body).toBe(201);
      const twinId = twin.json<{ id: string }>().id;
      // The twin reads as created first, so only the order's tie-break on id
      // keeps the older "Caching" ahead of it.
      await runtime.db
        .updateTable('topics')
        .set({ created_at: new Date('2026-01-01T00:00:00.000Z') })
        .where('id', '=', twinId)
        .execute();
      const pages = await Promise.all(
        [1, 2, 3].map(async (page) => {
          const response = await app.inject({
            method: 'GET',
            url: `${url}?pageSize=2&page=${page}`,
            headers: AUTHORIZATION,
          });
          expect(response.statusCode, response.body).toBe(200);
          return response.json<TopicPage>();
        }),
      );
      expect(pages.map((page) => page.total)).toEqual([4, 4, 4]);
      const names = pages.map((page) => page.items.map((item) => item.name));
      expect(names).toEqual([
        ['Authentication', 'Caching'],
        ['Caching', 'Caching (edge)'],
        [],
      ]);
      expect(
        pages.flatMap((page) => page.items.map((item) => item.id)),
      ).toEqual([created[2]!.id, created[0]!.id, twinId, created[1]!.id]);

      await app.close();
    });
  }, 120_000);

  it('soft-deletes an empty topic', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-topic-delete',
        orgExternalAuthId: 'external-topic-delete-org',
      });
      const app = await buildTopicApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });
      const url = `/v1/workspaces/${graph.workspace.id}/topics`;
      const created = await app.inject({
        method: 'POST',
        url,
        headers: AUTHORIZATION,
        payload: { name: 'Disposable' },
      });
      const topicId = created.json<{ id: string }>().id;

      const removed = await app.inject({
        method: 'DELETE',
        url: `${url}/${topicId}`,
        headers: AUTHORIZATION,
      });
      expect(removed.statusCode, removed.body).toBe(200);
      // An empty topic deletes without an instruction for its scenarios.
      expect(removed.json()).toEqual({
        deletedTopicId: topicId,
        reassignedScenarios: 0,
        deletedScenarios: 0,
      });

      const list = await app.inject({
        method: 'GET',
        url,
        headers: AUTHORIZATION,
      });
      expect(list.json<{ items: unknown[] }>().items).toEqual([]);
      expect(
        await runtime.db
          .selectFrom('topics')
          .select(['deleted_by'])
          .where('id', '=', topicId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ deleted_by: graph.user.id });

      const again = await app.inject({
        method: 'DELETE',
        url: `${url}/${topicId}`,
        headers: AUTHORIZATION,
      });
      expect(again.statusCode).toBe(404);

      await app.close();
    });
  }, 120_000);

  it('refuses a topic with scenarios without an outcome, moves them untouched, and deletes them on request', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-topic-children',
        orgExternalAuthId: 'external-topic-children-org',
      });
      const app = await buildTopicApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });
      const base = `/v1/workspaces/${graph.workspace.id}`;
      const url = `${base}/topics`;
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const create = async (name: string) =>
        (
          await app.inject({
            method: 'POST',
            url,
            headers: AUTHORIZATION,
            payload: { name },
          })
        ).json<{ id: string }>();
      const from = await create('Transactional email');
      const to = await create('Email delivery');

      // Two generated Mailer scenarios on the topic, one carrying a tag and
      // an agent model (no route writes scenarios in this version).
      await createSimulationCatalogueService({
        timeBudgetSeconds: 1800,
        database: runtime.db,
      }).register({
        name: 'codex',
        imageReference: 'argus/run-codex',
        imageDigest: `sha256:${'a'.repeat(64)}`,
        models: ['openai/gpt-6.1-sol'],
      });
      const model = await runtime.db
        .selectFrom('simulation_agent_models')
        .select('id')
        .executeTakeFirstOrThrow();
      const tag = await runtime.db
        .selectFrom('tags')
        .select('id')
        .where('workspace_id', '=', graph.workspace.id)
        .executeTakeFirstOrThrow();
      const scenarios = await runtime.db
        .insertInto('scenarios')
        .values(
          (['not_named', 'named'] as const).map((kind) => ({
            ...scope,
            product_key: 'mailer',
            topic_id: from.id,
            kind,
          })),
        )
        .returning('id')
        .execute();
      const tagged = scenarios[0]!.id;
      await runtime.db
        .insertInto('scenario_tags')
        .values({ ...scope, scenario_id: tagged, tag_id: tag.id })
        .execute();
      await runtime.db
        .insertInto('scenario_agent_models')
        .values({ ...scope, scenario_id: tagged, agent_model_id: model.id })
        .execute();
      const links = async () => ({
        tags: await runtime.db
          .selectFrom('scenario_tags')
          .select('scenario_id')
          .execute(),
        models: await runtime.db
          .selectFrom('scenario_agent_models')
          .select('scenario_id')
          .execute(),
      });

      // Fails if someone deletes a topic with scenarios without asking: the
      // refusal names how many it holds.
      const refused = await app.inject({
        method: 'DELETE',
        url: `${url}/${from.id}`,
        headers: AUTHORIZATION,
      });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({
        code: 'TOPIC_CHILDREN_OUTCOME_REQUIRED',
      });
      expect(refused.json<{ message: string }>().message).toContain(
        '2 scenario',
      );

      // Moving them to the topic being deleted, or to no live topic, is refused.
      const selfTarget = await app.inject({
        method: 'DELETE',
        url: `${url}/${from.id}`,
        headers: AUTHORIZATION,
        payload: { children: { action: 'reassign', toTopicId: from.id } },
      });
      expect(selfTarget.statusCode).toBe(400);
      const missingTarget = await app.inject({
        method: 'DELETE',
        url: `${url}/${from.id}`,
        headers: AUTHORIZATION,
        payload: {
          children: {
            action: 'reassign',
            toTopicId: '00000000-0000-4000-8000-00000000000a',
          },
        },
      });
      expect(missingTarget.statusCode).toBe(404);

      // Moving changes only the topic: the links stay.
      const reassigned = await app.inject({
        method: 'DELETE',
        url: `${url}/${from.id}`,
        headers: AUTHORIZATION,
        payload: { children: { action: 'reassign', toTopicId: to.id } },
      });
      expect(reassigned.statusCode, reassigned.body).toBe(200);
      expect(reassigned.json()).toEqual({
        deletedTopicId: from.id,
        reassignedScenarios: 2,
        deletedScenarios: 0,
      });
      expect(
        await runtime.db
          .selectFrom('scenarios')
          .select('topic_id')
          .where('deleted_at', 'is', null)
          .execute(),
      ).toEqual([{ topic_id: to.id }, { topic_id: to.id }]);
      expect(await links()).toEqual({
        tags: [{ scenario_id: tagged }],
        models: [{ scenario_id: tagged }],
      });

      // Deleting them with the receiving topic soft-deletes each, with its
      // own audit fact, and their links go entirely.
      const cascaded = await app.inject({
        method: 'DELETE',
        url: `${url}/${to.id}`,
        headers: AUTHORIZATION,
        payload: { children: { action: 'delete' } },
      });
      expect(cascaded.statusCode, cascaded.body).toBe(200);
      expect(cascaded.json()).toEqual({
        deletedTopicId: to.id,
        reassignedScenarios: 0,
        deletedScenarios: 2,
      });
      expect(
        await runtime.db.selectFrom('scenarios').select('deleted_by').execute(),
      ).toEqual([{ deleted_by: graph.user.id }, { deleted_by: graph.user.id }]);
      expect(await links()).toEqual({ tags: [], models: [] });
      expect(
        (
          await runtime.db
            .selectFrom('audit_events')
            .select('resource_id')
            .where('action', '=', 'scenario.deleted')
            .execute()
        )
          .map(({ resource_id }) => resource_id)
          .sort(),
      ).toEqual(scenarios.map(({ id }) => id).sort());

      await app.close();
    });
  }, 120_000);

  it('lets a member read but refuses every member write, and hides another organization entirely', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-topic-member',
        orgExternalAuthId: 'external-topic-member-org',
      });
      const outsider = await userBuilder().insert(runtime.db);
      const otherOrganization = await organizationBuilder({
        createdBy: outsider.id,
        externalAuthId: 'external-topic-other-org',
      }).insert(runtime.db);
      const otherWorkspace = await workspaceBuilder({
        orgId: otherOrganization.id,
        createdBy: outsider.id,
      }).insert(runtime.db);
      const foreign = await runtime.db
        .insertInto('topics')
        .values({
          org_id: otherOrganization.id,
          workspace_id: otherWorkspace.id,
          name: 'Another tenant',
          created_by: outsider.id,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const admin = await userBuilder({
        externalAuthId: 'external-topic-member-org-admin',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: admin.id,
        role: 'admin',
      }).insert(runtime.db);
      let current = principal({
        externalAuthUserId: graph.user.external_auth_id,
        externalAuthOrgId: graph.organization.external_auth_id!,
      });
      const app = await buildTopicApp({
        runtime,
        currentPrincipal: () => current,
      });
      const url = `/v1/workspaces/${graph.workspace.id}/topics`;

      const read = await app.inject({
        method: 'GET',
        url,
        headers: AUTHORIZATION,
      });
      expect(read.statusCode, read.body).toBe(200);

      // Another tenant's topic, named through this workspace's URL.
      const foreignWrites = [
        {
          method: 'PATCH' as const,
          url: `${url}/${foreign.id}`,
          payload: { name: 'Forbidden' },
        },
        { method: 'DELETE' as const, url: `${url}/${foreign.id}` },
      ];
      for (const mutation of [
        { method: 'POST' as const, url, payload: { name: 'Forbidden' } },
        ...foreignWrites,
      ]) {
        const response = await app.inject({
          ...mutation,
          headers: AUTHORIZATION,
        });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toMatchObject({ code: 'ADMIN_REQUIRED' });
      }

      const foreignList = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${otherWorkspace.id}/topics`,
        headers: AUTHORIZATION,
      });
      expect(foreignList.statusCode).toBe(404);

      // An Admin passes the role check, so only the query's org and workspace
      // scope stands between this workspace's URL and the other tenant's row.
      current = principal({
        externalAuthUserId: admin.external_auth_id,
        externalAuthOrgId: graph.organization.external_auth_id!,
      });
      for (const mutation of foreignWrites) {
        const response = await app.inject({
          ...mutation,
          headers: AUTHORIZATION,
        });
        expect(response.statusCode, response.body).toBe(404);
        expect(response.json()).toMatchObject({ code: 'NOT_FOUND' });
      }
      expect(
        await runtime.db
          .selectFrom('topics')
          .select(['name', 'deleted_at'])
          .where('id', '=', foreign.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ name: 'Another tenant', deleted_at: null });

      await app.close();
    });
  }, 120_000);
});

describe('product topics from Brand Vault research', () => {
  const RESEARCH = {
    caller: { type: 'system', ref: 'brand-vault-research' },
    authorityUserId: null,
    authenticationMode: 'system',
  } as const;

  function liveTopics(runtime: DatabaseRuntime, workspaceId: string) {
    return runtime.db
      .selectFrom('topics')
      .select(['id', 'name', 'created_by'])
      .where('workspace_id', '=', workspaceId)
      .where('deleted_at', 'is', null)
      .orderBy('name')
      .execute();
  }

  it('creates a topic for a product the workspace has none for, with its audit fact', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-product-topic-admin',
        orgExternalAuthId: 'external-product-topic-org',
      });
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };

      await runtime.db.transaction().execute((tx) =>
        ensureProductTopics(tx, scope, [{ name: 'Parcelbox Lockers' }], {
          attribution: RESEARCH,
          now: NOW,
        }),
      );

      const topics = await liveTopics(runtime, graph.workspace.id);
      expect(topics).toMatchObject([
        { name: 'Parcelbox Lockers', created_by: null },
      ]);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'actor_type', 'actor_ref'])
          .where('resource_id', '=', topics[0]!.id)
          .execute(),
      ).toEqual([
        {
          action: 'topic.created',
          actor_type: 'system',
          actor_ref: 'brand-vault-research',
        },
      ]);
    });
  }, 120_000);

  it('leaves a topic a person made alone when a product has its name in another case', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-product-topic-person',
        orgExternalAuthId: 'external-product-topic-person-org',
      });
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      await runtime.db
        .insertInto('topics')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          name: 'Parcelbox lockers',
          created_by: graph.user.id,
        })
        .execute();

      await runtime.db.transaction().execute((tx) =>
        ensureProductTopics(tx, scope, [{ name: 'Parcelbox Lockers' }], {
          attribution: RESEARCH,
          now: NOW,
        }),
      );

      expect(await liveTopics(runtime, graph.workspace.id)).toMatchObject([
        { name: 'Parcelbox lockers', created_by: graph.user.id },
      ]);
    });
  }, 120_000);
});
