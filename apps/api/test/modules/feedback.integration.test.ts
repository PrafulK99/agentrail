import type {
  FeedbackProject,
  FeedbackProjectPage,
} from '@agentrail/contracts';
import { sql } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  NOW,
  HOUR_MS,
  AUTHORIZATION,
  FEEDBACK_HOST,
  API_HOST,
  principalOf,
  feedbackApp,
  reportRows,
  REPORT,
  setupDone,
} from '../support/feedback-app.js';

describe('feedback projects', () => {
  it('refuses a project in a workspace still in Setup, whose addresses would go public early', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-setup',
        orgExternalAuthId: 'external-feedback-setup-org',
      });
      const { app } = await feedbackApp(runtime, owner);
      const create = () =>
        app.inject({
          method: 'POST',
          url: `/v1/workspaces/${owner.workspace.id}/feedback-projects`,
          headers: { ...AUTHORIZATION, host: API_HOST },
          payload: { slug: 'acme', name: 'Acme' },
        });

      const refused = await create();
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json<{ code: string }>().code).toBe(
        'FEEDBACK_SETUP_NOT_DONE',
      );
      await setupDone(runtime, owner.workspace.id);
      expect((await create()).statusCode).toBe(201);
      await app.close();
    });
  });

  it('keeps a project inside its organization and workspace', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-owner',
        orgExternalAuthId: 'external-feedback-org',
      });
      const sibling = await workspaceBuilder({
        orgId: owner.organization.id,
        createdBy: owner.user.id,
      }).insert(runtime.db);
      const stranger = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-feedback-stranger',
        orgExternalAuthId: 'external-feedback-other-org',
      });
      const { app, state, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const reads = [
        // The same organization, another workspace's address.
        [owner, sibling.id],
        // Another organization, through its own workspace and through ours.
        [stranger, stranger.workspace.id],
        [stranger, owner.workspace.id],
      ] as const;
      for (const [person, workspaceId] of reads) {
        state.principal = principalOf(person);
        const response = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${workspaceId}/feedback-projects/${created.id}`,
          headers: { ...AUTHORIZATION, host: API_HOST },
        });
        expect(response.statusCode, `${workspaceId}: ${response.body}`).toBe(
          404,
        );
      }
      await app.close();
    });
  });

  it('refuses a reserved slug, and one any project has held, deleted, renamed from or not', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-slugs',
        orgExternalAuthId: 'external-feedback-slugs-org',
      });
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-slugs-other',
        orgExternalAuthId: 'external-feedback-slugs-other-org',
      });
      const { app, state, createProject, project } = await feedbackApp(
        runtime,
        owner,
      );
      const live = await project(owner.workspace.id, 'acme');
      const deleted = await project(owner.workspace.id, 'acme-docs');
      const renamed = await project(owner.workspace.id, 'acme-old');
      for (const slug of ['acme-new', 'acme-newest']) {
        const rename = await app.inject({
          method: 'PATCH',
          url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${renamed.id}`,
          headers: { ...AUTHORIZATION, host: API_HOST },
          payload: { slug },
        });
        expect(rename.statusCode, rename.body).toBe(200);
      }
      const removal = await app.inject({
        method: 'DELETE',
        url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${deleted.id}`,
        headers: { ...AUTHORIZATION, host: API_HOST },
      });
      expect(removal.statusCode, removal.body).toBe(200);

      state.principal = principalOf(other);
      for (const [slug, code] of [
        ['stripe', 'FEEDBACK_SLUG_RESERVED'],
        [live.slug, 'FEEDBACK_SLUG_TAKEN'],
        [deleted.slug, 'FEEDBACK_SLUG_TAKEN'],
        // Their addresses may already be published: the slug it
        // was created with, and one it was renamed to and then away from.
        [renamed.slug, 'FEEDBACK_SLUG_TAKEN'],
        ['acme-new', 'FEEDBACK_SLUG_TAKEN'],
      ] as const) {
        const response = await createProject(other.workspace.id, {
          slug,
          name: 'Someone else',
        });
        expect(response.statusCode, slug).toBe(409);
        expect(response.json<{ code: string }>().code, slug).toBe(code);
      }
      await app.close();
    });
  });

  it('fixes the slug once the project has a report, even a deleted one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-fixed',
        orgExternalAuthId: 'external-feedback-fixed-org',
      });
      const { app, project, submit } = await feedbackApp(runtime, owner);
      const unused = await project(owner.workspace.id, 'acme-early');
      const used = await project(owner.workspace.id, 'acme-used');
      const tested = await project(owner.workspace.id, 'acme-tested');
      expect((await submit(used.slug, REPORT)).statusCode).toBe(201);
      // A test sent through a kit proves the address is already in the
      // customer's code, so it fixes the address too.
      expect(
        (await submit(tested.slug, { ...REPORT, test: true })).statusCode,
      ).toBe(201);
      await runtime.db
        .updateTable('feedback_reports')
        .set({ deleted_at: NOW, deleted_by: owner.user.id })
        .where('project_id', '=', used.id)
        .execute();

      const rename = (projectId: string, slug: string) =>
        app.inject({
          method: 'PATCH',
          url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${projectId}`,
          headers: { ...AUTHORIZATION, host: API_HOST },
          payload: { slug },
        });
      const early = await rename(unused.id, 'acme-renamed');
      expect(early.statusCode, early.body).toBe(200);
      expect(early.json<{ slugFixed: boolean }>().slugFixed).toBe(false);
      const late = await rename(used.id, 'acme-moved');
      expect(late.statusCode, late.body).toBe(409);
      expect(late.json<{ code: string }>().code).toBe('FEEDBACK_SLUG_FIXED');
      const afterTest = await rename(tested.id, 'acme-retested');
      expect(afterTest.statusCode, afterTest.body).toBe(409);
      // The Address screen says so too, from the project read.
      const shown = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${tested.id}`,
        headers: { ...AUTHORIZATION, host: API_HOST },
      });
      expect(shown.json<{ slugFixed: boolean }>().slugFixed).toBe(true);
      await app.close();
    });
  });
});

describe('feedback project writes', () => {
  it('refuses every project write to a Member of the same organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-writes-admin',
        orgExternalAuthId: 'external-feedback-writes-org',
      });
      const member = await userBuilder({
        externalAuthId: 'external-feedback-writes-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: owner.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      const { app, state, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      state.principal = principalOf(owner, member.external_auth_id);

      const projects = `/v1/workspaces/${owner.workspace.id}/feedback-projects`;
      const writes = [
        ['POST', projects, { slug: 'acme-member', name: 'Acme' }],
        ['PATCH', `${projects}/${created.id}`, { name: 'Renamed' }],
        ['PUT', `${projects}/${created.id}/status`, { status: 'paused' }],
        ['DELETE', `${projects}/${created.id}`, undefined],
      ] as const;
      for (const [method, url, payload] of writes) {
        const response = await app.inject({
          method,
          url,
          headers: { ...AUTHORIZATION, host: API_HOST },
          ...(payload ? { payload } : {}),
        });
        expect(response.statusCode, `${method} ${url}`).toBe(403);
        expect(response.json<{ code: string }>().code).toBe('ADMIN_REQUIRED');
      }
      const read = await app.inject({
        method: 'GET',
        url: `${projects}/${created.id}`,
        headers: { ...AUTHORIZATION, host: API_HOST },
      });
      expect(read.statusCode, read.body).toBe(200);
      await app.close();
    });
  });

  it('records an audit fact for every project write, attributed to the Admin', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-audit',
        orgExternalAuthId: 'external-feedback-audit-org',
      });
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const url = `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}`;
      const headers = { ...AUTHORIZATION, host: API_HOST };
      for (const [method, path, payload] of [
        ['PATCH', url, { name: 'Acme Export' }],
        ['PUT', `${url}/status`, { status: 'paused' }],
        ['PUT', `${url}/status`, { status: 'accepting' }],
        ['DELETE', url, undefined],
      ] as const) {
        const response = await app.inject({
          method,
          url: path,
          headers,
          ...(payload ? { payload } : {}),
        });
        expect(response.statusCode, `${method} ${path}`).toBe(200);
      }

      const facts = await runtime.db
        .selectFrom('audit_events')
        .select(['action', 'actor_user_id'])
        .where('resource_type', '=', 'feedback_project')
        .where('resource_id', '=', created.id)
        .orderBy('id')
        .execute();
      expect(facts).toEqual(
        [
          'feedback_project.created',
          'feedback_project.updated',
          'feedback_project.paused',
          'feedback_project.resumed',
          'feedback_project.deleted',
        ].map((action) => ({ action, actor_user_id: owner.user.id })),
      );
      await app.close();
    });
  });

  // Fails if the list drops its surface filter or patch omission overwrites saved surfaces.
  it('stores project surfaces and filters only matching project names and surfaces before paging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const sibling = await workspaceBuilder({
        orgId: owner.organization.id,
        createdBy: owner.user.id,
      }).insert(runtime.db);
      const { app, createProject } = await feedbackApp(runtime, owner);
      const base = `/v1/workspaces/${owner.workspace.id}/feedback-projects`;
      const headers = { ...AUTHORIZATION, host: API_HOST };
      try {
        const create = async (
          workspaceId: string,
          payload: Record<string, unknown>,
        ) => {
          const response = await createProject(workspaceId, payload);
          expect(response.statusCode, response.body).toBe(201);
          return response.json<FeedbackProject>();
        };
        const empty = await create(owner.workspace.id, {
          slug: 'northwind-empty',
          name: 'Northwind defaults',
        });
        expect(empty.surfaces).toEqual([]);
        const compound = await create(owner.workspace.id, {
          slug: 'northwind-multi',
          name: 'Northwind 100% API',
          surfaces: ['api', 'web', 'api'],
        });
        expect(compound.surfaces).toEqual(['api', 'web']);
        await create(owner.workspace.id, {
          slug: 'northwind-slug-only',
          name: 'Other project',
          surfaces: ['api'],
        });
        await create(sibling.id, {
          slug: 'northwind-sibling',
          name: 'Northwind sibling',
          surfaces: ['api'],
        });
        const read = async (query: string) => {
          const result = await app.inject({ url: `${base}?${query}`, headers });
          expect(result.statusCode, result.body).toBe(200);
          return result.json<FeedbackProjectPage>();
        };
        const page = await read('q=nOrThWiNd&surface=api&pageSize=1');
        expect(page.total).toBe(1);
        expect(
          page.items.map(({ id, surfaces }) => ({ id, surfaces })),
        ).toEqual([{ id: compound.id, surfaces: ['api', 'web'] }]);
        expect((await read('q=100%25&surface=api')).total).toBe(1);
        expect((await read('q=northwind&surface=cli')).total).toBe(0);

        const detail = `${base}/${compound.id}`;
        const patch = async (payload: object) => {
          const result = await app.inject({
            method: 'PATCH',
            url: detail,
            payload,
            headers,
          });
          expect(result.statusCode, result.body).toBe(200);
          return result.json<FeedbackProject>();
        };
        expect(
          (await patch({ invitation: 'Send us your notes.' })).surfaces,
        ).toEqual(['api', 'web']);
        expect((await patch({ surfaces: [] })).surfaces).toEqual([]);
        expect((await patch({ surfaces: ['cli'] })).surfaces).toEqual(['cli']);
        const result = await app.inject({ url: detail, headers });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json<FeedbackProject>().surfaces).toEqual(['cli']);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if the count drops a filter the rows apply (a status or search
  // total would count every project), the order loses its tie-break on id
  // (projects created in one instant would repeat across pages), or the
  // table reads another workspace's projects.
  it('pages the Feedback table by number, counting what its filters match', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-table',
        orgExternalAuthId: 'external-feedback-table-org',
      });
      const sibling = await workspaceBuilder({
        orgId: owner.organization.id,
        createdBy: owner.user.id,
      }).insert(runtime.db);
      const { app, createProject } = await feedbackApp(runtime, owner);
      const created: Record<string, string> = {};
      for (const [slug, name] of [
        ['acme-docs', 'Acme Docs'],
        ['beta-api', 'Beta 100% API'],
        ['gamma-cli', 'Gamma CLI'],
        ['delta-sdk', 'Delta SDK'],
      ] as const) {
        const response = await createProject(owner.workspace.id, {
          slug,
          name,
        });
        expect(response.statusCode, response.body).toBe(201);
        created[slug] = response.json<{ id: string }>().id;
      }
      expect(
        (await createProject(sibling.id, { slug: 'other-ws', name: 'Acme' }))
          .statusCode,
      ).toBe(201);
      await runtime.db
        .updateTable('feedback_projects')
        .set({ created_at: NOW })
        .where('workspace_id', '=', owner.workspace.id)
        .execute();
      await runtime.db
        .updateTable('feedback_projects')
        .set({ status: 'paused' })
        .where('id', '=', created['gamma-cli']!)
        .execute();
      await runtime.db
        .updateTable('feedback_projects')
        .set({ suspended_at: NOW })
        .where('id', '=', created['delta-sdk']!)
        .execute();

      const read = async (query: string) => {
        const response = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${owner.workspace.id}/feedback-projects?${query}`,
          headers: { ...AUTHORIZATION, host: API_HOST },
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json<FeedbackProjectPage>();
      };
      const pages = await Promise.all(
        [1, 2, 3, 4, 5].map((page) => read(`pageSize=1&page=${page}`)),
      );
      expect(pages.map((page) => page.total)).toEqual([4, 4, 4, 4, 4]);
      expect(
        new Set(pages.flatMap((page) => page.items.map(({ id }) => id))),
      ).toEqual(new Set(Object.values(created)));
      expect(pages[4]?.items).toEqual([]);

      for (const [query, slugs] of [
        ['status=paused', ['gamma-cli']],
        ['status=suspended', ['delta-sdk']],
        ['status=accepting', ['acme-docs', 'beta-api']],
        ['q=GAMMA', ['gamma-cli']],
        ['q=docs', ['acme-docs']],
        // A literal percent sign, not a wildcard.
        ['q=0%25', ['beta-api']],
        ['q=acme&status=paused', []],
      ] as const) {
        const page = await read(`${query}&pageSize=1`);
        expect([page.total, page.items.length], query).toEqual([
          slugs.length,
          Math.min(1, slugs.length),
        ]);
        const all = await read(query);
        expect(all.items.map(({ slug }) => slug).sort(), query).toEqual(slugs);
      }
      await app.close();
    });
  });
});

describe('feedback reports', () => {
  it("lists a project's reports newest first, a page at a time, without deleted ones and with their credential kinds, to a Member, from its own workspace only", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-reports',
        orgExternalAuthId: 'external-feedback-reports-org',
      });
      const member = await userBuilder({
        externalAuthId: 'external-feedback-reports-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: owner.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      const sibling = await workspaceBuilder({
        orgId: owner.organization.id,
        createdBy: owner.user.id,
      }).insert(runtime.db);
      const { app, state, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const ids: string[] = [];
      for (const [minute, observation] of [
        [1, 'The first report about the export page.'],
        [2, 'The second report, which an Admin deletes.'],
        [
          3,
          'The third sent Authorization: Bearer abcdef0123456789ABCDEF to it.',
        ],
      ] as const) {
        state.now = new Date(NOW.getTime() + minute * 60_000);
        const response = await submit(created.slug, { observation });
        expect(response.statusCode, response.body).toBe(201);
        ids.push(response.json<{ id: string }>().id);
      }
      await runtime.db
        .updateTable('feedback_reports')
        .set({ deleted_at: NOW, deleted_by: owner.user.id })
        .where('id', '=', ids[1]!)
        .execute();

      state.principal = principalOf(owner, member.external_auth_id);
      const url = `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/reports`;
      const read = (query: string) =>
        app.inject({
          method: 'GET',
          url: `${url}${query}`,
          headers: { ...AUTHORIZATION, host: API_HOST },
        });
      const first = await read('?limit=1');
      expect(first.statusCode, first.body).toBe(200);
      const firstPage = first.json<{
        items: { id: string; redactions: string[]; observation: string }[];
        nextCursor: string | null;
      }>();
      expect(firstPage.items).toMatchObject([
        {
          id: ids[2],
          redactions: ['bearer_token'],
          observation: 'The third sent Authorization: Bearer [secret] to it.',
        },
      ]);
      const second = await read(
        `?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      );
      expect(second.statusCode, second.body).toBe(200);
      expect(
        second.json<{ items: { id: string; redactions: string[] }[] }>().items,
      ).toMatchObject([{ id: ids[0], redactions: [] }]);
      expect(
        second.json<{ nextCursor: string | null }>().nextCursor,
      ).toBeNull();

      // Reports received in the same instant are told apart by their IDs:
      // each is listed once, the later ID first.
      await runtime.db
        .updateTable('feedback_reports')
        .set({ created_at: NOW })
        .where('project_id', '=', created.id)
        .execute();
      const sameFirst = (await read('?limit=1')).json<{
        items: { id: string }[];
        nextCursor: string | null;
      }>();
      const sameSecond = (
        await read(
          `?limit=1&cursor=${encodeURIComponent(sameFirst.nextCursor!)}`,
        )
      ).json<{ items: { id: string }[] }>();
      expect(
        [...sameFirst.items, ...sameSecond.items].map(({ id }) => id),
      ).toEqual([ids[2], ids[0]]);

      const elsewhere = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${sibling.id}/feedback-projects/${created.id}/reports`,
        headers: { ...AUTHORIZATION, host: API_HOST },
      });
      expect(elsewhere.statusCode, elsewhere.body).toBe(404);
      await app.close();
    });
  });
});

describe('feedback collection endpoint', () => {
  it("stores a report under its project's tenant, with credentials replaced, and refuses one that names a tenant", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-store',
        orgExternalAuthId: 'external-feedback-store-org',
      });
      const { app, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const response = await submit(created.slug, {
        ...REPORT,
        observation:
          'Export failed after I sent Authorization: Bearer abcdef0123456789ABCDEF to it.',
      });
      expect(response.statusCode, response.body).toBe(201);
      const receipt = response.json<{ id: string; repeat: boolean }>();
      expect(receipt.repeat).toBe(false);

      const [row, ...others] = await reportRows(runtime, created.id);
      expect(others).toHaveLength(0);
      expect(row).toMatchObject({
        id: receipt.id,
        org_id: owner.organization.id,
        workspace_id: owner.workspace.id,
        observation:
          'Export failed after I sent Authorization: Bearer [secret] to it.',
        outcome: 'blocked',
        surface: 'mcp',
        route: 'endpoint',
        provenance: 'unverified',
      });
      const kinds = await runtime.db
        .selectFrom('feedback_report_redactions')
        .select('kind')
        .where('report_id', '=', receipt.id)
        .execute();
      expect(kinds).toEqual([{ kind: 'bearer_token' }]);

      const naming = await submit(created.slug, {
        ...REPORT,
        workspaceId: owner.workspace.id,
      });
      expect(naming.statusCode, naming.body).toBe(400);
      expect(naming.json<{ code: string }>().code).toBe('VALIDATION_ERROR');
      await app.close();
    });
  });

  it.each([
    ['an unknown slug', 404, 'NOT_FOUND'],
    ['a paused project', 403, 'FEEDBACK_PROJECT_PAUSED'],
    ['a deleted project', 403, 'FEEDBACK_PROJECT_CLOSED'],
    ['a deleted workspace', 403, 'FEEDBACK_PROJECT_CLOSED'],
    ['a disabled organization', 403, 'FEEDBACK_PROJECT_CLOSED'],
  ] as const)('refuses a report to %s', async (target, status, code) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-refusals',
        orgExternalAuthId: 'external-feedback-refusals-org',
      });
      const { app, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const projectUrl = `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}`;
      const headers = { ...AUTHORIZATION, host: API_HOST };
      let slug: string = created.slug;
      switch (target) {
        case 'an unknown slug':
          slug = 'nobody-here';
          break;
        case 'a paused project':
          expect(
            (
              await app.inject({
                method: 'PUT',
                url: `${projectUrl}/status`,
                headers,
                payload: { status: 'paused' },
              })
            ).statusCode,
          ).toBe(200);
          break;
        case 'a deleted project':
          expect(
            (await app.inject({ method: 'DELETE', url: projectUrl, headers }))
              .statusCode,
          ).toBe(200);
          break;
        case 'a deleted workspace':
          await runtime.db
            .updateTable('workspaces')
            .set({ deleted_at: NOW, deleted_by: owner.user.id })
            .where('id', '=', owner.workspace.id)
            .execute();
          break;
        case 'a disabled organization':
          await runtime.db
            .updateTable('organizations')
            .set({ status: 'disabled' })
            .where('id', '=', owner.organization.id)
            .execute();
          break;
      }

      const response = await submit(slug, REPORT);
      expect(response.statusCode, response.body).toBe(status);
      expect(response.json<{ code: string }>().code).toBe(code);
      expect(await reportRows(runtime, created.id)).toHaveLength(0);
      await app.close();
    });
  });

  it.each([
    // 600 reports half an hour ago fill the hour: retry when they leave it.
    ['its hour of reports', 600, NOW.getTime() - HOUR_MS / 2, 1_800, false],
    // 5,000 reports two hours ago fill the day: retry in 22 hours.
    [
      'its day of reports',
      5_000,
      NOW.getTime() - 2 * HOUR_MS,
      22 * 3_600,
      false,
    ],
    // Test reports are stored like any other, so they fill the limits too.
    ['an hour of test reports', 600, NOW.getTime() - HOUR_MS / 2, 1_800, true],
  ] as const)(
    'refuses a report once the project has %s, says when to retry, and counts the refusal',
    async (_filled, existing, receivedAt, retryAfter, isTest) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const owner = await insertActiveOrganizationGraph(runtime.db, {
          userExternalAuthId: 'external-feedback-limit',
          orgExternalAuthId: 'external-feedback-limit-org',
        });
        const { app, project, submit } = await feedbackApp(runtime, owner);
        const created = await project(owner.workspace.id, 'acme');
        await sql`
          insert into feedback_reports
            (org_id, workspace_id, project_id, observation, observation_sha256,
             route, provenance, created_at, is_test)
          select ${owner.organization.id}, ${owner.workspace.id}, ${created.id},
                 'Report number ' || n, sha256(convert_to('Report number ' || n, 'UTF8')),
                 'endpoint', 'unverified', ${new Date(receivedAt)}, ${isTest}
          from generate_series(1, ${existing}) as n
        `.execute(runtime.db);

        const response = await submit(created.slug, REPORT);
        expect(response.statusCode, response.body).toBe(429);
        expect(response.json<{ code: string }>().code).toBe(
          'FEEDBACK_PROJECT_LIMIT_REACHED',
        );
        expect(response.headers['retry-after']).toBe(String(retryAfter));
        const refusals = await runtime.db
          .selectFrom('feedback_refusals')
          .select(['window_start', 'refused'])
          .where('project_id', '=', created.id)
          .execute();
        expect(refusals).toEqual([{ window_start: NOW, refused: 1 }]);
        await app.close();
      });
    },
  );

  it("makes a report wait while its project is locked, so a project's reports count their limits one at a time", async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const owner = await insertActiveOrganizationGraph(runtime.db, {
          userExternalAuthId: 'external-feedback-lock',
          orgExternalAuthId: 'external-feedback-lock-org',
        });
        const { app, project, submit } = await feedbackApp(runtime, owner);
        const created = await project(owner.workspace.id, 'acme');

        // Another report's transaction, holding the project's lock.
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        let locked!: () => void;
        const holding = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const other = runtime.db.transaction().execute(async (tx) => {
          await sql`
            select id from feedback_projects
            where id = ${created.id}
            for no key update
          `.execute(tx);
          locked();
          await released;
        });
        await holding;

        const pending = submit(created.slug, REPORT);
        try {
          const early = await Promise.race([
            pending.then(() => 'answered'),
            new Promise((resolve) => setTimeout(() => resolve('waiting'), 500)),
          ]);
          expect(early).toBe('waiting');
        } finally {
          // Released whatever the assertion found, so a failure ends the
          // test instead of leaving a transaction open under the fixture.
          release();
          await other;
        }
        const response = await pending;
        expect(response.statusCode, response.body).toBe(201);
        await app.close();
      },
      { maxConnections: 3 },
    );
  });

  it('stores a report sent as a test marked, lists it marked, and never takes a test and a real report for repeats of each other', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-test-report',
        orgExternalAuthId: 'external-feedback-test-report-org',
      });
      const { app, state, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const real = await submit(created.slug, REPORT);
      expect(real.statusCode, real.body).toBe(201);
      state.now = new Date(NOW.getTime() + HOUR_MS);
      // The same words as a test are a new report, not a repeat.
      const test = await submit(created.slug, { ...REPORT, test: true });
      expect(test.statusCode, test.body).toBe(201);
      expect(test.json<{ repeat: boolean }>().repeat).toBe(false);

      const rows = await reportRows(runtime, created.id);
      expect(rows.map((row) => [row.is_test, row.repeat_count])).toEqual([
        [false, 0],
        [true, 0],
      ]);
      const listed = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/reports`,
        headers: { ...AUTHORIZATION, host: API_HOST },
      });
      expect(listed.statusCode, listed.body).toBe(200);
      expect(
        listed
          .json<{ items: { test: boolean }[] }>()
          .items.map((report) => report.test),
      ).toEqual([true, false]);
      await app.close();
    });
  });

  it('answers a repeat within a day with the first report, and a later one as new', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-repeat',
        orgExternalAuthId: 'external-feedback-repeat-org',
      });
      const { app, state, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const first = await submit(created.slug, REPORT);
      expect(first.statusCode, first.body).toBe(201);
      state.now = new Date(NOW.getTime() + 23 * HOUR_MS);
      const again = await submit(created.slug, REPORT);
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json<{ id: string; repeat: boolean }>()).toMatchObject({
        id: first.json<{ id: string }>().id,
        repeat: true,
      });
      state.now = new Date(NOW.getTime() + 24 * HOUR_MS + 1_000);
      const later = await submit(created.slug, REPORT);
      expect(later.statusCode, later.body).toBe(201);

      const rows = await reportRows(runtime, created.id);
      expect(rows.map((row) => row.repeat_count)).toEqual([1, 0]);
      await app.close();
    });
  });

  it('answers only on the feedback hostname', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-host',
        orgExternalAuthId: 'external-feedback-host-org',
      });
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const card = (host: string) =>
        app.inject({
          method: 'GET',
          url: `/v1/feedback/${created.slug}`,
          headers: { host },
        });

      const onFeedbackHost = await card(FEEDBACK_HOST);
      expect(onFeedbackHost.statusCode, onFeedbackHost.body).toBe(200);
      expect(onFeedbackHost.json()).toMatchObject({
        accepting: true,
        collectionUrl: `https://${FEEDBACK_HOST}/v1/feedback/acme/reports`,
        reportSchema: { required: ['observation'] },
      });
      expect((await card(API_HOST)).statusCode).toBe(404);
      await app.close();
    });
  });

  it('limits each client address, whatever the client writes before the address the load balancer appends', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-address',
        orgExternalAuthId: 'external-feedback-address-org',
      });
      const { app, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const client = '203.0.113.9';

      for (let attempt = 0; attempt < 30; attempt += 1) {
        const response = await submit(
          created.slug,
          REPORT,
          `198.51.100.${String(attempt)}, ${client}`,
        );
        expect(response.statusCode, response.body).toBeLessThan(300);
      }
      const limited = await submit(
        created.slug,
        REPORT,
        `198.51.100.200, ${client}`,
      );
      expect(limited.statusCode, limited.body).toBe(429);
      expect(limited.json<{ code: string }>().code).toBe('RATE_LIMITED');
      const elsewhere = await submit(created.slug, REPORT, '203.0.113.10');
      expect(elsewhere.statusCode, elsewhere.body).toBeLessThan(300);
      await app.close();
    });
  });

  it('refuses a request larger than 16 KB', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-size',
        orgExternalAuthId: 'external-feedback-size-org',
      });
      const { app, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const response = await submit(created.slug, {
        observation: 'x'.repeat(17_000),
      });
      expect(response.statusCode, response.body).toBe(413);
      expect(await reportRows(runtime, created.id)).toHaveLength(0);
      await app.close();
    });
  });
});
