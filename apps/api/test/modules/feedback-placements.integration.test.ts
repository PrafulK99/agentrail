import type { FeedbackPlacement } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  API_HOST,
  AUTHORIZATION,
  FEEDBACK_HOST,
  HOUR_MS,
  NOW,
  REPORT,
  feedbackApp,
  principalOf,
} from '../support/feedback-app.js';

describe('feedback placements', () => {
  it('names placements, counts page views for named ones only, finds their first reports, and calls one quiet after 7 days with nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-placements',
        orgExternalAuthId: 'external-feedback-placements-org',
      });
      const member = await userBuilder({
        externalAuthId: 'external-feedback-placements-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: owner.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      const { app, state, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const url = `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/placements`;
      const headers = { ...AUTHORIZATION, host: API_HOST };
      const name = (label: string) =>
        app.inject({ method: 'POST', url, headers, payload: { label } });
      const view = (path: string) =>
        app.inject({
          method: 'GET',
          url: path,
          headers: { host: FEEDBACK_HOST },
        });

      const docs = await name('docs');
      expect(docs.statusCode, docs.body).toBe(201);
      expect((await name('dead_end')).statusCode).toBe(201);
      const again = await name('docs');
      expect(again.statusCode).toBe(409);
      expect(again.json<{ code: string }>().code).toBe(
        'FEEDBACK_PLACEMENT_EXISTS',
      );
      expect((await name('Docs Footer')).statusCode).toBe(400);

      // The page and its text version count; a label nobody named does not.
      for (const path of [
        '/p/acme?invite=docs',
        '/p/acme?invite=docs',
        '/p/acme.md?invite=docs',
        '/p/acme?invite=unnamed',
      ]) {
        expect((await view(path)).statusCode, path).toBe(200);
      }
      // A HEAD is a link check, not a visit.
      await app.inject({
        method: 'HEAD',
        url: '/p/acme?invite=docs',
        headers: { host: FEEDBACK_HOST },
      });
      expect(
        (
          await runtime.db
            .selectFrom('feedback_page_views')
            .innerJoin(
              'feedback_placements',
              'feedback_placements.id',
              'feedback_page_views.placement_id',
            )
            .select(['feedback_placements.label', 'feedback_page_views.views'])
            .execute()
        ).map(({ label, views }) => [label, views]),
      ).toEqual([['docs', 3]]);
      const reported = await submit('acme', { ...REPORT, invite: 'docs' });
      expect(reported.statusCode, reported.body).toBe(201);

      // Removed and named again the same day, a label starts from nothing.
      const first = await name('again');
      expect((await view('/p/acme?invite=again')).statusCode).toBe(200);
      await app.inject({
        method: 'DELETE',
        url: `${url}/${first.json<{ id: string }>().id}`,
        headers,
      });
      expect((await name('again')).statusCode).toBe(201);

      // A report sent before its label was named is not its first.
      const early = await submit('acme', {
        ...REPORT,
        observation: 'This came in before the placement had a name.',
        invite: 'late',
      });
      expect(early.statusCode, early.body).toBe(201);
      state.now = new Date(NOW.getTime() + HOUR_MS);
      expect((await name('late')).statusCode).toBe(201);
      // Views alone, and a report alone, each keep a placement from quiet.
      expect((await name('views_only')).statusCode).toBe(201);
      expect((await view('/p/acme?invite=views_only')).statusCode).toBe(200);
      expect((await name('report_only')).statusCode).toBe(201);
      const alone = await submit('acme', {
        ...REPORT,
        observation: 'Only a report ever named this placement.',
        invite: 'report_only',
      });
      expect(alone.statusCode, alone.body).toBe(201);

      // A test names a placement but proves no invitation brought an agent:
      // it is no placement's first report.
      const tested = await submit('acme', {
        ...REPORT,
        observation: 'Checking the dead end invitation from our Setup tab.',
        invite: 'dead_end',
        test: true,
      });
      expect(tested.statusCode, tested.body).toBe(201);

      // Not quiet before its week is out.
      expect(
        (await app.inject({ method: 'GET', url, headers }))
          .json<{ items: FeedbackPlacement[] }>()
          .items.map((placement) => placement.quiet),
      ).toEqual([false, false, false, false, false, false]);

      // A week and a day on, read as a Member.
      state.now = new Date(NOW.getTime() + 8 * 24 * HOUR_MS);
      state.principal = principalOf(owner, member.external_auth_id);
      const listed = await app.inject({ method: 'GET', url, headers });
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.json<{ items: FeedbackPlacement[] }>().items).toEqual([
        expect.objectContaining({
          label: 'docs',
          pageViews: 3,
          firstReportAt: NOW.toISOString(),
          quiet: false,
        }),
        expect.objectContaining({
          label: 'dead_end',
          pageViews: 0,
          firstReportAt: null,
          quiet: true,
        }),
        expect.objectContaining({
          label: 'again',
          pageViews: 0,
          quiet: true,
        }),
        expect.objectContaining({
          label: 'late',
          pageViews: 0,
          firstReportAt: null,
          quiet: true,
        }),
        expect.objectContaining({
          label: 'views_only',
          pageViews: 1,
          firstReportAt: null,
          quiet: false,
        }),
        expect.objectContaining({
          label: 'report_only',
          pageViews: 0,
          quiet: false,
        }),
      ]);
      expect((await name('cli_help')).statusCode).toBe(403);

      state.principal = principalOf(owner);
      const deadEnd = listed
        .json<{ items: FeedbackPlacement[] }>()
        .items.find((placement) => placement.label === 'dead_end');
      const removed = await app.inject({
        method: 'DELETE',
        url: `${url}/${deadEnd?.id ?? 'missing'}`,
        headers,
      });
      expect(removed.statusCode, removed.body).toBe(200);
      expect(
        (await app.inject({ method: 'GET', url, headers }))
          .json<{ items: FeedbackPlacement[] }>()
          .items.map((placement) => placement.label),
      ).toEqual(['docs', 'again', 'late', 'views_only', 'report_only']);

      await app.close();
    });
  });

  it('holds a project to 50 placements', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-feedback-placement-limit',
        orgExternalAuthId: 'external-feedback-placement-limit-org',
      });
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      await runtime.db
        .insertInto('feedback_placements')
        .values(
          Array.from({ length: 50 }, (_unused, index) => ({
            org_id: owner.organization.id,
            workspace_id: owner.workspace.id,
            project_id: created.id,
            label: `place-${String(index)}`,
            created_by: owner.user.id,
          })),
        )
        .execute();
      const refused = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/placements`,
        headers: { ...AUTHORIZATION, host: API_HOST },
        payload: { label: 'one-more' },
      });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json<{ code: string }>().code).toBe(
        'FEEDBACK_PLACEMENT_LIMIT',
      );
      await app.close();
    });
  });
});
