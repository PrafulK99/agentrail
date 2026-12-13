import { createHmac } from 'node:crypto';

import { sql, type DatabaseRuntime } from '@agentrail/db';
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
  LOAD_BALANCER,
  NOW,
  REPORT,
  feedbackApp,
  principalOf,
  reportRows,
} from '../support/feedback-app.js';

type App = Awaited<ReturnType<typeof feedbackApp>>['app'];

const SECONDS = Math.floor(NOW.getTime() / 1_000);

/** What a customer's server sends: the body, signed with the project's secret. */
function sendSigned(
  app: App,
  slug: string,
  input: {
    secret: string;
    body: Record<string, unknown>;
    timestamp?: number;
    /** A body other than the one signed, as a tampered request would carry. */
    sentBody?: Record<string, unknown>;
  },
) {
  const timestamp = String(input.timestamp ?? SECONDS);
  const signed = JSON.stringify(input.body);
  const signature = createHmac('sha256', input.secret)
    .update(`${timestamp}.${signed}`)
    .digest('hex');
  return app.inject({
    method: 'POST',
    url: `/v1/feedback/${slug}/reports`,
    remoteAddress: LOAD_BALANCER,
    headers: {
      host: FEEDBACK_HOST,
      'x-forwarded-for': '203.0.113.1',
      'content-type': 'application/json',
      'feedback-timestamp': timestamp,
      'feedback-signature': signature,
    },
    payload: input.sentBody ? JSON.stringify(input.sentBody) : signed,
  });
}

async function graph(runtime: DatabaseRuntime, name: string) {
  return insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: `external-feedback-signing-${name}`,
    orgExternalAuthId: `external-feedback-signing-${name}-org`,
  });
}

async function newSecret(app: App, workspaceId: string, projectId: string) {
  const response = await app.inject({
    method: 'POST',
    url: `/v1/workspaces/${workspaceId}/feedback-projects/${projectId}/signing-secrets`,
    headers: { ...AUTHORIZATION, host: API_HOST },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ id: string; secret: string; hint: string }>();
}

describe('feedback signing secrets', () => {
  it('shows a new secret once, holds at most two, revokes one, and refuses all of it to a Member', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'secrets');
      const member = await userBuilder({
        externalAuthId: 'external-feedback-signing-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: owner.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      const { app, state, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const url = `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/signing-secrets`;
      const headers = { ...AUTHORIZATION, host: API_HOST };

      const first = await newSecret(app, owner.workspace.id, created.id);
      const second = await newSecret(app, owner.workspace.id, created.id);
      expect(first.secret).toMatch(/^fbsec_/u);
      const listed = await app.inject({ method: 'GET', url, headers });
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.body).not.toContain(first.secret);
      expect(
        listed.json<{ items: { id: string; hint: string }[] }>().items,
      ).toEqual([
        expect.objectContaining({ id: first.id, hint: first.hint }),
        expect.objectContaining({ id: second.id, hint: second.hint }),
      ]);
      const third = await app.inject({ method: 'POST', url, headers });
      expect(third.statusCode, third.body).toBe(409);
      expect(third.json<{ code: string }>().code).toBe(
        'FEEDBACK_SIGNING_SECRET_LIMIT',
      );
      const revoked = await app.inject({
        method: 'DELETE',
        url: `${url}/${first.id}`,
        headers,
      });
      expect(revoked.statusCode, revoked.body).toBe(200);
      await newSecret(app, owner.workspace.id, created.id);

      state.principal = principalOf(owner, member.external_auth_id);
      for (const method of ['GET', 'POST'] as const) {
        const refused = await app.inject({ method, url, headers });
        expect(refused.statusCode, `${method}: ${refused.body}`).toBe(403);
        expect(refused.json<{ code: string }>().code).toBe('ADMIN_REQUIRED');
      }
      await app.close();
    });
  });
});

describe('signed reports', () => {
  it('accepts a report signed with a current secret, as sent by the customer, with its metadata and credentials replaced', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'accepted');
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const { secret } = await newSecret(app, owner.workspace.id, created.id);

      const response = await sendSigned(app, 'acme', {
        secret,
        body: {
          ...REPORT,
          requestReference: 'req_123',
          metadata: {
            plan: 'pro',
            note: 'token=abcdefgh12345678',
            // A key is stored and listed like a value.
            [secret]: 'leaked',
          },
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      const [row] = await reportRows(runtime, created.id);
      expect(row).toMatchObject({
        route: 'forwarded',
        provenance: 'customer',
        request_reference: 'req_123',
      });
      expect(row?.metadata).toEqual({
        plan: 'pro',
        note: 'token=[secret]',
        '[secret]': 'leaked',
      });
      await app.close();
    });
  });

  it.each([
    ['a secret that is not the project’s', 'wrong'],
    ['a timestamp ten minutes old', 'old'],
    ['a revoked secret', 'revoked'],
    ['a body other than the one signed', 'tampered'],
  ] as const)('refuses a report signed with %s', async (_case, kind) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, kind);
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const { id, secret } = await newSecret(
        app,
        owner.workspace.id,
        created.id,
      );
      if (kind === 'revoked') {
        const revoked = await app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/signing-secrets/${id}`,
          headers: { ...AUTHORIZATION, host: API_HOST },
        });
        expect(revoked.statusCode, revoked.body).toBe(200);
      }

      const response = await sendSigned(app, 'acme', {
        secret: kind === 'wrong' ? `fbsec_${'x'.repeat(43)}` : secret,
        body: REPORT,
        ...(kind === 'old' ? { timestamp: SECONDS - 600 } : {}),
        ...(kind === 'tampered'
          ? { sentBody: { ...REPORT, outcome: 'succeeded' } }
          : {}),
      });
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json<{ code: string }>().code).toBe(
        'FEEDBACK_SIGNATURE_INVALID',
      );
      expect(await reportRows(runtime, created.id)).toHaveLength(0);
      await app.close();
    });
  });

  it('keeps a signed-only project to signed reports: an unsigned one is refused, its page has no form, and its card says so', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'only');
      const { app, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const switched = await app.inject({
        method: 'PATCH',
        url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}`,
        headers: { ...AUTHORIZATION, host: API_HOST },
        payload: { signedOnly: true },
      });
      expect(switched.statusCode, switched.body).toBe(200);
      expect(switched.json<{ signedOnly: boolean }>().signedOnly).toBe(true);

      const unsigned = await submit('acme', REPORT);
      expect(unsigned.statusCode, unsigned.body).toBe(403);
      expect(unsigned.json<{ code: string }>().code).toBe(
        'FEEDBACK_SIGNATURE_REQUIRED',
      );
      const page = await app.inject({
        method: 'GET',
        url: '/p/acme',
        headers: { host: FEEDBACK_HOST },
      });
      expect(page.body).not.toContain('<form');
      expect(page.body).toContain('own servers');
      const card = await app.inject({
        method: 'GET',
        url: '/v1/feedback/acme',
        headers: { host: FEEDBACK_HOST },
      });
      expect(card.json<{ signedOnly: boolean }>().signedOnly).toBe(true);

      const { secret } = await newSecret(app, owner.workspace.id, created.id);
      const signed = await sendSigned(app, 'acme', { secret, body: REPORT });
      expect(signed.statusCode, signed.body).toBe(201);
      await app.close();
    });
  });

  it('refuses metadata whose keys become one when their credentials are replaced, rather than drop a value', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'collide');
      const { app, project } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');
      const { secret } = await newSecret(app, owner.workspace.id, created.id);

      const response = await sendSigned(app, 'acme', {
        secret,
        body: {
          ...REPORT,
          metadata: {
            [`sk-${'a'.repeat(20)}`]: 1,
            [`sk-${'b'.repeat(20)}`]: 2,
          },
        },
      });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json<{ code: string }>().code).toBe(
        'FEEDBACK_METADATA_KEYS_COLLIDE',
      );
      expect(await reportRows(runtime, created.id)).toHaveLength(0);
      await app.close();
    });
  });

  it.each(['endpoint', 'form'] as const)(
    'refuses an unsigned report sent through the %s while an Admin makes the project signed-only',
    async (path) => {
      await withApiDatabaseTestFixture(
        async ({ runtime }) => {
          const owner = await graph(runtime, `race-${path}`);
          const { app, project, submit } = await feedbackApp(runtime, owner);
          const created = await project(owner.workspace.id, 'acme');

          // The Admin's switch, holding the project's row until it commits.
          let release!: () => void;
          const released = new Promise<void>((resolve) => {
            release = resolve;
          });
          let switched!: () => void;
          const holding = new Promise<void>((resolve) => {
            switched = resolve;
          });
          const admin = runtime.db.transaction().execute(async (tx) => {
            await sql`
              update feedback_projects set signed_only = true
              where id = ${created.id}
            `.execute(tx);
            switched();
            await released;
          });
          await holding;

          const pending =
            path === 'endpoint'
              ? submit('acme', REPORT)
              : app.inject({
                  method: 'POST',
                  url: '/p/acme',
                  remoteAddress: LOAD_BALANCER,
                  headers: {
                    host: FEEDBACK_HOST,
                    'x-forwarded-for': '203.0.113.1',
                    'content-type': 'application/x-www-form-urlencoded',
                  },
                  payload: new URLSearchParams({
                    observation: REPORT.observation,
                  }).toString(),
                });
          try {
            // Past the lookup, which read the project as not signed-only,
            // and waiting for its lock.
            const early = await Promise.race([
              pending.then(() => 'answered'),
              new Promise((resolve) =>
                setTimeout(() => resolve('waiting'), 500),
              ),
            ]);
            expect(early).toBe('waiting');
          } finally {
            release();
            await admin;
          }
          const response = await pending;
          if (path === 'endpoint') {
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json<{ code: string }>().code).toBe(
              'FEEDBACK_SIGNATURE_REQUIRED',
            );
          } else {
            expect(response.body).toContain('own servers');
            expect(response.body).not.toContain('<form');
          }
          expect(await reportRows(runtime, created.id)).toHaveLength(0);
          await app.close();
        },
        { maxConnections: 3 },
      );
    },
  );

  it('refuses a report whose secret is revoked while it waits for the project, and makes a revocation wait for a report in progress', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const owner = await graph(runtime, 'revoked-race');
        const { app, project } = await feedbackApp(runtime, owner);
        const created = await project(owner.workspace.id, 'acme');
        const { id, secret } = await newSecret(
          app,
          owner.workspace.id,
          created.id,
        );
        // A revocation, holding the project's lock as revokeSecret does, while
        // a report signed with that secret waits for it.
        let release!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        let locked!: () => void;
        const holding = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const revocation = runtime.db.transaction().execute(async (tx) => {
          await sql`
            select id from feedback_projects where id = ${created.id}
            for update
          `.execute(tx);
          await sql`
            update feedback_signing_secrets
            set revoked_at = now(), revoked_by = ${owner.user.id}
            where id = ${id}
          `.execute(tx);
          locked();
          await released;
        });
        await holding;
        const pending = sendSigned(app, 'acme', { secret, body: REPORT });
        try {
          const early = await Promise.race([
            pending.then(() => 'answered'),
            new Promise((resolve) => setTimeout(() => resolve('waiting'), 500)),
          ]);
          expect(early).toBe('waiting');
        } finally {
          release();
          await revocation;
        }
        const refused = await pending;
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json<{ code: string }>().code).toBe(
          'FEEDBACK_SIGNATURE_INVALID',
        );
        expect(await reportRows(runtime, created.id)).toHaveLength(0);

        // A report in progress holds the lock; revoking waits for it.
        const other = await newSecret(app, owner.workspace.id, created.id);
        let finish!: () => void;
        const finished = new Promise<void>((resolve) => {
          finish = resolve;
        });
        let reporting!: () => void;
        const inProgress = new Promise<void>((resolve) => {
          reporting = resolve;
        });
        const report = runtime.db.transaction().execute(async (tx) => {
          await sql`
            select id from feedback_projects where id = ${created.id}
            for no key update
          `.execute(tx);
          reporting();
          await finished;
        });
        await inProgress;
        const revoking = app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${owner.workspace.id}/feedback-projects/${created.id}/signing-secrets/${other.id}`,
          headers: { ...AUTHORIZATION, host: API_HOST },
        });
        try {
          const early = await Promise.race([
            revoking.then(() => 'answered'),
            new Promise((resolve) => setTimeout(() => resolve('waiting'), 500)),
          ]);
          expect(early).toBe('waiting');
        } finally {
          finish();
          await report;
        }
        const revoked = await revoking;
        expect(revoked.statusCode, revoked.body).toBe(200);
        await app.close();
      },
      { maxConnections: 3 },
    );
  });

  it.each([
    [
      'a timestamp with no signature',
      { 'feedback-timestamp': String(SECONDS) },
      'Feedback-Timestamp and Feedback-Signature together',
    ],
    [
      'a signature in uppercase hex',
      {
        'feedback-timestamp': String(SECONDS),
        'feedback-signature': 'A'.repeat(64),
      },
      'feedback-signature: Send the HMAC-SHA256',
    ],
  ] as const)(
    'refuses %s for its form, naming the header, not as a signature that does not match',
    async (_case, headers, named) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const owner = await graph(runtime, `headers-${String(_case.length)}`);
        const { app, project } = await feedbackApp(runtime, owner);
        const created = await project(owner.workspace.id, 'acme');

        const response = await app.inject({
          method: 'POST',
          url: '/v1/feedback/acme/reports',
          remoteAddress: LOAD_BALANCER,
          headers: {
            host: FEEDBACK_HOST,
            'x-forwarded-for': '203.0.113.1',
            'content-type': 'application/json',
            ...headers,
          },
          payload: JSON.stringify(REPORT),
        });
        expect(response.statusCode, response.body).toBe(400);
        expect(response.json<{ message: string }>().message).toContain(named);
        expect(await reportRows(runtime, created.id)).toHaveLength(0);
        await app.close();
      });
    },
  );

  it('refuses metadata on an unsigned report', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await graph(runtime, 'metadata');
      const { app, project, submit } = await feedbackApp(runtime, owner);
      const created = await project(owner.workspace.id, 'acme');

      const response = await submit('acme', {
        ...REPORT,
        metadata: { plan: 'pro' },
      });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json<{ code: string }>().code).toBe(
        'FEEDBACK_METADATA_NEEDS_SIGNATURE',
      );
      expect(await reportRows(runtime, created.id)).toHaveLength(0);
      await app.close();
    });
  });
});
