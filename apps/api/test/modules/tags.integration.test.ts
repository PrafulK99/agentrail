import type { TagPage } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import {
  WORKSPACE_TAG_VOCABULARY,
  createTagService,
} from '../../src/modules/tags/index.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { SEND_EMAIL_CONTENT } from '../support/judged-runs.js';
import {
  insertQueuedRun,
  insertWorkflowVersion,
} from '../support/simulation-builders.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';

const NOW = new Date('2026-09-22T06:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
const EXPECTED_TAGS = [...WORKSPACE_TAG_VOCABULARY]
  .map((tag) => ({ slug: tag.slug, name: tag.name }))
  .sort((left, right) => left.slug.localeCompare(right.slug));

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
    externalAuthSessionId: 'session-tags-test',
    tokenId: 'token-tags-test',
    issuedAt: new Date('2026-09-22T05:00:00.000Z'),
    expiresAt: new Date('2026-09-22T07:00:00.000Z'),
  };
}

function buildTagApp(input: {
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

describe('workspace tags', () => {
  // Fails if someone drops the workspace or deletion filter from the by-id
  // read: an Ask Agentrail card in Mailer's workspace would show another
  // workspace's tag name, or a tag an Admin already deleted, as live.
  it('names only the live tags of the asked workspace among the ids', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const other = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      const idOf = async (workspaceId: string, slug: string) =>
        (
          await runtime.db
            .selectFrom('tags')
            .select('id')
            .where('org_id', '=', graph.organization.id)
            .where('workspace_id', '=', workspaceId)
            .where('slug', '=', slug)
            .executeTakeFirstOrThrow()
        ).id;
      const installation = await idOf(graph.workspace.id, 'stage_installation');
      const research = await idOf(graph.workspace.id, 'intent_research');
      const otherInstallation = await idOf(other.id, 'stage_installation');
      await runtime.db
        .updateTable('tags')
        .set({ deleted_at: NOW, deleted_by: graph.user.id })
        .where('org_id', '=', graph.organization.id)
        .where('workspace_id', '=', graph.workspace.id)
        .where('id', '=', research)
        .execute();

      const names = await createTagService({ database: runtime.db }).names(
        memberContextFor(graph),
        graph.workspace.id,
        [installation, research, otherInstallation],
      );

      expect(names).toEqual({ [installation]: 'Stage: Installation' });
    });
  }, 120_000);

  it('seeds every created workspace and scopes the vocabulary to it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-tags-admin',
        orgExternalAuthId: 'external-tags-org',
      });
      const app = await buildTagApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });

      const created = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/workspaces`,
        headers: AUTHORIZATION,
        payload: { name: 'Second', websiteUrl: 'second.example.com' },
      });
      expect(created.statusCode, created.body).toBe(201);
      const workspaceId = created.json<{ id: string }>().id;

      const list = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${workspaceId}/tags`,
        headers: AUTHORIZATION,
      });
      expect(list.statusCode, list.body).toBe(200);
      expect(
        list
          .json<{ items: { slug: string; name: string }[] }>()
          .items.map((tag) => ({ slug: tag.slug, name: tag.name }))
          .sort((left, right) => left.slug.localeCompare(right.slug)),
      ).toEqual(EXPECTED_TAGS);

      // Scoped to one workspace, not shared across the organization.
      expect(
        await runtime.db
          .selectFrom('tags')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .where('workspace_id', '=', workspaceId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '5' });

      // The collection takes no rename or delete; those address one tag.
      for (const method of ['PATCH', 'DELETE'] as const) {
        const rejected = await app.inject({
          method,
          url: `/v1/workspaces/${workspaceId}/tags`,
          headers: AUTHORIZATION,
          payload: { slug: 'invented', name: 'Invented' },
        });
        expect(rejected.statusCode).toBe(404);
      }

      const added = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${workspaceId}/tags`,
        headers: AUTHORIZATION,
        payload: { name: 'Stage: Migration' },
      });
      expect(added.statusCode, added.body).toBe(201);
      expect(added.json()).toMatchObject({
        name: 'Stage: Migration',
        slug: 'stage_migration',
      });

      const duplicate = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${workspaceId}/tags`,
        headers: AUTHORIZATION,
        payload: { name: 'Stage: Migration' },
      });
      expect(duplicate.statusCode, duplicate.body).toBe(409);
      expect(duplicate.json()).toMatchObject({ code: 'TAG_NAME_TAKEN' });

      const listed = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${workspaceId}/tags`,
        headers: AUTHORIZATION,
      });
      expect(listed.json<{ items: unknown[] }>().items).toHaveLength(6);

      await app.close();
    });
  }, 120_000);

  it('lets an Admin rename and delete any tag, and a deleted tag leaves its scenarios', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-tags-editor',
        orgExternalAuthId: 'external-tags-editor-org',
      });
      const outsider = await userBuilder().insert(runtime.db);
      const otherOrganization = await organizationBuilder({
        createdBy: outsider.id,
        externalAuthId: 'external-tags-editor-other-org',
      }).insert(runtime.db);
      const otherWorkspace = await workspaceBuilder({
        orgId: otherOrganization.id,
        createdBy: outsider.id,
      }).insert(runtime.db);
      const app = await buildTagApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });
      const base = `/v1/workspaces/${graph.workspace.id}`;
      const tagsUrl = `${base}/tags`;
      const send = (
        method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
        url: string,
        payload?: Record<string, unknown>,
      ) =>
        app.inject({
          method,
          url,
          headers: AUTHORIZATION,
          ...(payload === undefined ? {} : { payload }),
        });

      // The route applies the shared name rule the form applies: a name starts
      // with a letter from A to Z and has at most 120 characters, and names
      // that differ only in case or symbols are one tag.
      const digitFirst = await send('POST', tagsUrl, { name: '2FA flows' });
      expect(digitFirst.statusCode).toBe(400);
      expect(digitFirst.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      const tooLong = await send('POST', tagsUrl, { name: 'x'.repeat(121) });
      expect(tooLong.statusCode).toBe(400);
      const sharp = await send('POST', tagsUrl, { name: 'C#' });
      expect(sharp.statusCode, sharp.body).toBe(201);
      const plusPlus = await send('POST', tagsUrl, { name: 'C++' });
      expect(plusPlus.statusCode).toBe(409);
      expect(plusPlus.json()).toMatchObject({ code: 'TAG_NAME_TAKEN' });

      const seeded = (await send('GET', tagsUrl)).json<{
        items: { id: string; slug: string; name: string }[];
      }>().items;
      const research = seeded.find((tag) => tag.slug === 'intent_research')!;
      const installation = seeded.find(
        (tag) => tag.slug === 'stage_installation',
      )!;

      // A seeded tag renames like any other; its slug follows the new name.
      const renamed = await send('PATCH', `${tagsUrl}/${research.id}`, {
        name: 'Intent: Discovery',
      });
      expect(renamed.statusCode, renamed.body).toBe(200);
      expect(renamed.json()).toEqual({
        id: research.id,
        slug: 'intent_discovery',
        name: 'Intent: Discovery',
      });
      // Case and punctuation keep the slug, so a tag never clashes with itself.
      const recased = await send('PATCH', `${tagsUrl}/${research.id}`, {
        name: 'Intent: discovery',
      });
      expect(recased.statusCode, recased.body).toBe(200);
      const clash = await send('PATCH', `${tagsUrl}/${research.id}`, {
        name: 'Stage: Installation',
      });
      expect(clash.statusCode).toBe(409);
      expect(clash.json()).toMatchObject({ code: 'TAG_NAME_TAKEN' });
      expect(
        (
          await send('PATCH', `${tagsUrl}/${research.id}`, {
            name: '404 errors',
          })
        ).statusCode,
      ).toBe(400);

      // Another tenant's tag is out of scope whichever workspace is named.
      const foreignTag = await runtime.db
        .selectFrom('tags')
        .select('id')
        .where('workspace_id', '=', otherWorkspace.id)
        .executeTakeFirstOrThrow();
      for (const url of [
        `${tagsUrl}/${foreignTag.id}`,
        `/v1/workspaces/${otherWorkspace.id}/tags/${foreignTag.id}`,
      ]) {
        expect((await send('PATCH', url, { name: 'Taken' })).statusCode).toBe(
          404,
        );
        expect((await send('DELETE', url)).statusCode).toBe(404);
      }

      // A generated Mailer scenario carrying two tags (no route writes
      // scenarios in this version, so the rows go in directly).
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const topic = await runtime.db
        .insertInto('topics')
        .values({ ...scope, name: 'Transactional email', created_by: null })
        .returning('id')
        .executeTakeFirstOrThrow();
      const scenario = await runtime.db
        .insertInto('scenarios')
        .values({
          ...scope,
          product_key: 'mailer',
          topic_id: topic.id,
          kind: 'not_named',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('scenario_tags')
        .values(
          [research.id, installation.id].map((tag_id) => ({
            ...scope,
            scenario_id: scenario.id,
            tag_id,
          })),
        )
        .execute();

      // One run launched from that scenario carried Installation. A deleted
      // scenario and a later gate run carry it too, and count for nothing.
      // Fails if someone shows a stand-in again, counts a deleted scenario's
      // tag, or counts a gate run the run list never shows.
      const launched = new Date('2026-09-22T05:30:00.000Z');
      const { run } = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        createdAt: launched,
      });
      const { run: gate } = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        createdAt: new Date('2026-09-22T05:45:00.000Z'),
      });
      const gateVersion = await insertWorkflowVersion(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        content: SEND_EMAIL_CONTENT,
      });
      await runtime.db
        .updateTable('simulation_runs')
        .set({
          run_kind: 'gate',
          gate_run: 'known_good',
          product_key: 'mailer',
          workflow_version_id: gateVersion.workflowVersionId,
          brand_vault_version_id: gateVersion.brandVaultVersionId,
        })
        .where('id', '=', gate.id)
        .execute();
      await runtime.db
        .insertInto('simulation_run_tags')
        .values(
          [run.id, gate.id].map((run_id) => ({
            ...scope,
            run_id,
            tag_id: installation.id,
          })),
        )
        .execute();
      const deletedScenario = await runtime.db
        .insertInto('scenarios')
        .values({
          ...scope,
          product_key: 'mailer',
          topic_id: topic.id,
          kind: 'not_named',
          deleted_at: launched,
          deleted_by: graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('scenario_tags')
        .values({
          ...scope,
          scenario_id: deletedScenario.id,
          tag_id: installation.id,
        })
        .execute();
      const usage = (await send('GET', `${tagsUrl}?sort=name`))
        .json<{
          items: {
            slug: string;
            asks: number;
            runs: number;
            lastRunAt: string | null;
          }[];
        }>()
        .items.filter((item) =>
          ['stage_installation', 'intent_implement'].includes(item.slug),
        );
      expect(usage).toEqual([
        {
          ...usage[0],
          slug: 'intent_implement',
          asks: 0,
          runs: 0,
          lastRunAt: null,
        },
        {
          ...usage[1],
          slug: 'stage_installation',
          asks: 1,
          runs: 1,
          lastRunAt: launched.toISOString(),
        },
      ]);
      // The table's default order: fails if the latest run stops coming first,
      // or a tag never run stops coming after one that was.
      const byUse = (await send('GET', `${tagsUrl}?sort=used`)).json<TagPage>();
      expect(byUse.items.map((tag) => tag.slug)[0]).toBe('stage_installation');
      const byAsks = (
        await send('GET', `${tagsUrl}?sort=asks`)
      ).json<TagPage>();
      expect(byAsks.items.slice(0, 2).map((tag) => tag.asks)).toEqual([1, 1]);

      const deleted = await send('DELETE', `${tagsUrl}/${research.id}`);
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(deleted.json()).toEqual({ deletedTagId: research.id });

      // The tag leaves every scenario that carried it; the scenario stays.
      // Fails if someone drops the removal: the deleted tag stays on it.
      expect(
        await runtime.db
          .selectFrom('scenario_tags')
          .select('tag_id')
          .where('scenario_id', '=', scenario.id)
          .execute(),
      ).toEqual([{ tag_id: installation.id }]);

      // The row is kept as deleted, and nothing can list, rename or delete it
      // again.
      expect(
        await runtime.db
          .selectFrom('tags')
          .select(['name'])
          .where('id', '=', research.id)
          .where('deleted_at', 'is not', null)
          .where('deleted_by', '=', graph.user.id)
          .executeTakeFirst(),
      ).toEqual({ name: 'Intent: discovery' });
      expect(
        (await send('GET', tagsUrl))
          .json<{ items: { id: string }[] }>()
          .items.map((tag) => tag.id),
      ).not.toContain(research.id);
      expect(
        (
          await send('PATCH', `${tagsUrl}/${research.id}`, {
            name: 'Intent: Research',
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await send('DELETE', `${tagsUrl}/${research.id}`)).statusCode,
      ).toBe(404);

      // A deleted tag's name is free again.
      const reused = await send('POST', tagsUrl, { name: 'Intent: Discovery' });
      expect(reused.statusCode, reused.body).toBe(201);
      expect(reused.json<{ id: string }>().id).not.toBe(research.id);

      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('org_id', '=', graph.organization.id)
          .where('resource_id', '=', research.id)
          .orderBy('created_at', 'asc')
          .orderBy('id', 'asc')
          .execute(),
      ).toEqual([
        { action: 'tag.updated' },
        { action: 'tag.updated' },
        { action: 'tag.deleted' },
      ]);

      await app.close();
    });
  }, 120_000);

  it('lets a member read the vocabulary of a workspace in scope and refuses one outside it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-tags-member',
        orgExternalAuthId: 'external-tags-member-org',
      });
      const outsider = await userBuilder().insert(runtime.db);
      const otherOrganization = await organizationBuilder({
        createdBy: outsider.id,
        externalAuthId: 'external-tags-other-org',
      }).insert(runtime.db);
      const otherWorkspace = await workspaceBuilder({
        orgId: otherOrganization.id,
        createdBy: outsider.id,
      }).insert(runtime.db);
      const app = await buildTagApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });

      const own = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}/tags`,
        headers: AUTHORIZATION,
      });
      expect(own.statusCode, own.body).toBe(200);
      expect(own.json<{ items: unknown[] }>().items).toHaveLength(5);

      // The table pages by number. Fails if the order loses its tie-break
      // (a tag repeats or goes missing across pages), the name order sorts
      // by the whole name rather than the label after the group, or the
      // count drops the group filter the rows apply.
      const readPage = async (query: string) => {
        const page = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/tags?${query}`,
          headers: AUTHORIZATION,
        });
        expect(page.statusCode, page.body).toBe(200);
        return page.json<TagPage>();
      };
      const byName = await Promise.all(
        [1, 2, 3, 4].map((page) =>
          readPage(`sort=name&pageSize=2&page=${page}`),
        ),
      );
      expect(byName.map((body) => body.total)).toEqual([5, 5, 5, 5]);
      expect(byName.map((body) => body.items.map((tag) => tag.name))).toEqual([
        ['Intent: Implement', 'Stage: Installation'],
        ['Stage: Integration', 'Intent: Research'],
        ['Stage: Troubleshooting'],
        [],
      ]);
      const stage = await readPage('group=STAGE&pageSize=1');
      expect([stage.total, stage.items.map((tag) => tag.name)]).toEqual([
        3,
        ['Stage: Installation'],
      ]);

      const foreign = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${otherWorkspace.id}/tags`,
        headers: AUTHORIZATION,
      });
      expect(foreign.statusCode).toBe(404);
      expect(foreign.json()).toMatchObject({ code: 'NOT_FOUND' });

      const forbidden = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/tags`,
        headers: AUTHORIZATION,
        payload: { name: 'Stage: Migration' },
      });
      expect(forbidden.statusCode).toBe(403);
      expect(forbidden.json()).toMatchObject({ code: 'ADMIN_REQUIRED' });

      const ownTagId = own.json<{ items: { id: string }[] }>().items[0]!.id;
      for (const [method, payload] of [
        ['PATCH', { name: 'Renamed' }],
        ['DELETE', undefined],
      ] as const) {
        const denied = await app.inject({
          method,
          url: `/v1/workspaces/${graph.workspace.id}/tags/${ownTagId}`,
          headers: AUTHORIZATION,
          ...(payload === undefined ? {} : { payload }),
        });
        expect(denied.statusCode).toBe(403);
        expect(denied.json()).toMatchObject({ code: 'ADMIN_REQUIRED' });
      }

      await app.close();
    });
  }, 120_000);
});
