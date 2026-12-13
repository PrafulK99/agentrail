import { FEEDBACK_REPORT_FIELDS } from '@agentrail/contracts';

import { TEST_NOTICE } from '../../src/modules/feedback/page.js';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  API_HOST,
  AUTHORIZATION,
  FEEDBACK_HOST,
  LOAD_BALANCER,
  REPORT,
  feedbackApp,
  reportRows,
} from '../support/feedback-app.js';

type App = Awaited<ReturnType<typeof feedbackApp>>['app'];

function page(app: App, path: string, host = FEEDBACK_HOST) {
  return app.inject({ method: 'GET', url: path, headers: { host } });
}

function postForm(
  app: App,
  slug: string,
  fields: Record<string, string>,
  forwardedFor = '203.0.113.1',
) {
  return app.inject({
    method: 'POST',
    url: `/p/${slug}`,
    remoteAddress: LOAD_BALANCER,
    headers: {
      host: FEEDBACK_HOST,
      'x-forwarded-for': forwardedFor,
      'content-type': 'application/x-www-form-urlencoded',
    },
    payload: new URLSearchParams(fields).toString(),
  });
}

async function graph(runtime: DatabaseRuntime, name: string) {
  return insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: `external-feedback-page-${name}`,
    orgExternalAuthId: `external-feedback-page-${name}-org`,
  });
}

const FORM_FIELD_NAMES = [
  'observation',
  'goal',
  'outcome',
  'category',
  'reference',
  'agent',
] as const;

describe('feedback hosted page', () => {
  it('serves the page as escaped HTML with a labelled WebMCP form, inert and unindexed, on the feedback hostname only', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'html');
      const { app, createProject } = await feedbackApp(runtime, owner);
      const created = await createProject(owner.workspace.id, {
        slug: 'acme',
        name: 'Acme <Tools> & "Co"',
        invitation: 'Tell us <script>alert(1)</script> what broke.',
      });
      expect(created.statusCode, created.body).toBe(201);

      const response = await page(app, '/p/acme?invite=docs');
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.headers['content-security-policy']).toContain(
        "default-src 'none'",
      );
      expect(response.headers['x-robots-tag']).toBe('noindex');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.body).not.toContain('<script>');
      expect(response.body).toContain(
        'Tell us &lt;script&gt;alert(1)&lt;/script&gt; what broke.',
      );
      expect(response.body).toContain(
        'Acme &lt;Tools&gt; &amp; &quot;Co&quot;',
      );
      expect(response.body).toContain('toolname="submit_product_feedback"');
      expect(response.body).toContain('action="/p/acme"');
      for (const name of FORM_FIELD_NAMES) {
        expect(response.body, name).toContain(`<label for="field-${name}">`);
        expect(response.body, name).toContain(`id="field-${name}"`);
      }
      expect(response.body).toContain(
        '<input type="hidden" name="invite" value="docs">',
      );

      expect((await page(app, '/p/acme', API_HOST)).statusCode).toBe(404);
      await app.close();
    });
  });

  it('serves the text version with every field, its limit and an example request, and customer text as written', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'text');
      const { app, createProject } = await feedbackApp(runtime, owner);
      const created = await createProject(owner.workspace.id, {
        slug: 'acme',
        name: '**Acme** Tools',
        invitation: 'See [Help](/help) first.',
      });
      expect(created.statusCode, created.body).toBe(201);

      const response = await page(app, '/p/acme.md?invite=docs');
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['content-type']).toContain('text/markdown');
      expect(response.headers['x-robots-tag']).toBe('noindex');
      expect(response.body).toContain(
        `https://${FEEDBACK_HOST}/v1/feedback/acme/reports`,
      );
      for (const name of Object.keys(FEEDBACK_REPORT_FIELDS)) {
        expect(response.body, name).toContain(`| \`${name}\` |`);
      }
      expect(response.body).toContain('required, 10 to 4,000 characters');
      // Said once, beside the default invitation, not twice.
      expect(response.body.split('Do not include credentials').length - 1).toBe(
        1,
      );
      expect(response.body).toContain('"invite":"docs"');
      // Customer text is shown as written, not as Markdown.
      expect(response.body).toContain('# Feedback for \\*\\*Acme\\*\\* Tools');
      expect(response.body).toContain('See \\[Help\\](/help) first.');
      await app.close();
    });
  });

  it('records a report sent from the form as the hosted form, leaving empty answers out, and shows its ID', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'form');
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const response = await postForm(app, 'acme', {
        observation: REPORT.observation,
        goal: '   ',
        outcome: 'blocked',
        category: '',
        invite: 'docs',
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.headers['content-type']).toContain('text/html');
      const [row, ...others] = await reportRows(runtime, created.id);
      expect(others).toHaveLength(0);
      expect(row).toMatchObject({
        route: 'hosted_form',
        outcome: 'blocked',
        goal: null,
        category: null,
        invite: 'docs',
      });
      expect(response.body).toContain(row!.id);
      await app.close();
    });
  });

  it("opens in test mode from the Setup tab's link, and stores what its form sends as a test", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'test-mode');
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const plain = await page(app, '/p/acme');
      expect(plain.body).not.toContain('name="test"');
      const testing = await page(app, '/p/acme?test=1');
      expect(testing.statusCode, testing.body).toBe(200);
      expect(testing.body).toContain(TEST_NOTICE);
      expect(testing.body).toContain(
        '<input type="hidden" name="test" value="true">',
      );

      const response = await postForm(app, 'acme', {
        observation: REPORT.observation,
        test: 'true',
      });
      expect(response.statusCode, response.body).toBe(201);
      const [row] = await reportRows(runtime, created.id);
      expect(row).toMatchObject({ route: 'hosted_form', is_test: true });
      await app.close();
    });
  });

  it('answers a form that needs a change with the form, its answers and the error by the field, and stores nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'invalid');
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const response = await postForm(app, 'acme', {
        observation: 'Too short',
        reference: 'export_report',
      });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.headers['content-type']).toContain('text/html');
      expect(response.body).toContain('role="alert"');
      expect(response.body).toContain('Write at least 10 characters.');
      expect(response.body).toContain('aria-invalid="true"');
      expect(response.body).toContain('>Too short</textarea>');
      expect(response.body).toContain('value="export_report"');
      expect(response.body).not.toContain(TEST_NOTICE);

      // A test sent from the Setup tab's link stays a test when the page
      // asks for a change.
      const test = await postForm(app, 'acme', {
        observation: 'Too short',
        test: 'true',
      });
      expect(test.statusCode, test.body).toBe(400);
      expect(test.body).toContain(TEST_NOTICE);
      expect(test.body).toContain('name="test" value="true"');

      // A field the form does not show, as an agent might send it, is named
      // in the summary with how to fix it.
      const hidden = await postForm(app, 'acme', {
        observation: REPORT.observation,
        surface: 'desktop',
      });
      expect(hidden.statusCode, hidden.body).toBe(400);
      expect(hidden.body).toContain(
        'surface: Use one of: web, api, mcp, cli, other.',
      );
      expect(await reportRows(runtime, created.id)).toHaveLength(0);
      await app.close();
    });
  });

  it("shows a paused project's notice without a form, and refuses its form", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'paused');
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const paused = await app.inject({
        method: 'PUT',
        url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/status`,
        headers: { ...AUTHORIZATION, host: API_HOST },
        payload: { status: 'paused' },
      });
      expect(paused.statusCode, paused.body).toBe(200);

      const shown = await page(app, '/p/acme');
      expect(shown.statusCode).toBe(200);
      expect(shown.body).toContain('This project is paused');
      expect(shown.body).not.toContain('<form');
      expect((await page(app, '/p/acme.md')).body).toContain(
        'This project is paused',
      );
      const posted = await postForm(app, 'acme', {
        observation: REPORT.observation,
      });
      expect(posted.statusCode, posted.body).toBe(403);
      expect(posted.body).toContain('This project is paused');
      expect(await reportRows(runtime, created.id)).toHaveLength(0);
      await app.close();
    });
  });

  it('says so on the page when an address has no project, or its project is closed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'closed');
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const deleted = await app.inject({
        method: 'DELETE',
        url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}`,
        headers: { ...AUTHORIZATION, host: API_HOST },
      });
      expect(deleted.statusCode, deleted.body).toBe(200);

      const unknown = await page(app, '/p/nobody-here');
      expect(unknown.statusCode).toBe(404);
      expect(unknown.body).toContain('No feedback project has this address.');
      const closed = await page(app, '/p/acme');
      expect(closed.statusCode).toBe(403);
      expect(closed.body).toContain(
        'This feedback project no longer accepts reports.',
      );
      await app.close();
    });
  });

  it('shares one address limit between the form and the collection endpoint', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'limit');
      const { app, project, submit } = await feedbackApp(runtime, owner);
      await project(owner.workspace.id, 'acme');

      for (let attempt = 0; attempt < 30; attempt += 1) {
        const response = await submit('acme', REPORT);
        expect(response.statusCode, response.body).toBeLessThan(300);
      }
      const form = await postForm(app, 'acme', {
        observation: REPORT.observation,
      });
      expect(form.statusCode, form.body).toBe(429);
      await app.close();
    });
  });
});
