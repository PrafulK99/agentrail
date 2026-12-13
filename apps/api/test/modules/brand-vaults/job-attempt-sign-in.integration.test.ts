import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createGettingInService } from '../../../src/modules/brand-vaults/attempts/getting-in-service.js';
import { readHandedLogin } from '../../../src/modules/brand-vaults/attempts/keys-task.js';
import {
  saveBrowserStateFromAttempt,
  saveCredentialFromAttempt,
} from '../../../src/modules/simulation-credentials/attempt-credentials.js';
import type { SimulationInbox } from '../../../src/ports/simulation-inbox.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * How a job attempt on a CLI signs in (the parent's CLI and MCP follow-up,
 * 2026-11-21): the line's login, read as keys reads it, and the workspace
 * inbox for a mailed code.
 */

const TOKEN_KEY = Buffer.alloc(32, 9);
const NOW = new Date('2026-11-20T12:00:00Z');
const LOGIN = 'agentrail-test+0195b2aa@agentmail.to';
const PASSWORD = 'mailer-password-0195b2aa';

// Mailer, signed in by getting in on its web app with our login, and a job
// attempt on its CLI.
async function signedInMailer(runtime: DatabaseRuntime) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const webApp = await runtime.db
    .insertInto('brand_entities')
    .values({ ...ofScope(scope), kind: 'web_app', key: 'mailer.test' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const gettingIn = await runtime.db
    .insertInto('brand_attempts')
    .values({
      ...ofScope(scope),
      kind: 'getting_in',
      surface: 'web_app',
      started_at: new Date('2026-11-20T11:00:00Z'),
      ended_at: new Date('2026-11-20T11:05:00Z'),
      result: 'done',
      model: 'anthropic:claude-sonnet-5-5',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
    ...scope,
    attemptId: gettingIn.id,
    surfaceEntityId: webApp.id,
    surfaceKind: 'web_app',
    credential: {
      kind: 'login',
      login: LOGIN,
      secret: PASSWORD,
      signInUrl: 'https://mailer.test/login',
    },
    now: NOW,
  });
  const job = await runtime.db
    .insertInto('brand_attempts')
    .values({
      ...ofScope(scope),
      kind: 'job',
      product_key: 'transactional-email',
      capability_key: 'transactional-email/send-an-email',
      surface: 'cli',
      started_at: NOW,
      model: 'anthropic:claude-opus-5-5',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { scope, webAppId: webApp.id, gettingInId: gettingIn.id, job };
}

function ofScope(scope: { orgId: string; workspaceId: string }) {
  return { org_id: scope.orgId, workspace_id: scope.workspaceId };
}

describe("a CLI job attempt's sign-in", () => {
  // Fails if someone stops reading the browser state for a CLI job attempt
  // (it would be handed the password while the browser is signed in), or
  // reads it where the agent never loads the web session (keys' rule,
  // the decision of 2026-11-20; readHandedLogin adds only the read).
  it('hands the password only where the browser it loads holds no session', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await signedInMailer(runtime);
      const read = (browserState: boolean) =>
        readHandedLogin(runtime.db, TOKEN_KEY, h.scope, 'transactional-email', {
          browserState,
        });
      expect((await read(true))?.handed?.password).toBe(PASSWORD);

      await saveBrowserStateFromAttempt(runtime.db, TOKEN_KEY, {
        ...h.scope,
        attemptId: h.gettingInId,
        attemptStartedAt: new Date('2026-11-20T11:00:00Z'),
        surfaceEntityId: h.webAppId,
        state: {
          signedInUrl: 'https://mailer.test/emails',
          cookies: [],
          origins: [],
        },
        now: NOW,
      });
      const signedIn = await read(true);
      expect(signedIn?.state?.signedInUrl).toBe('https://mailer.test/emails');
      expect(signedIn?.handed?.password).toBeUndefined();
      expect(signedIn?.handed?.account.login).toBe(LOGIN);
      // The explorer never loads the state, so it is still handed the password.
      expect((await read(false))?.handed?.password).toBe(PASSWORD);
    });
  });

  // Fails if someone keeps the mail route to getting in and keys: a CLI
  // login's mailed code would never reach the attempt agent.
  it("reads the workspace inbox from just before the attempt's start", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await signedInMailer(runtime);
      const since: Date[] = [];
      const inbox = {
        addressOf: (id: string) =>
          `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
        messagesSince: (_address: string, from: Date) => {
          since.push(from);
          return Promise.resolve([]);
        },
        newestMessage: () => Promise.reject(new Error('not read here')),
        deleteMessages: () => Promise.resolve(),
      } satisfies SimulationInbox;
      const service = createGettingInService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        inbox,
        publisher: { publish: () => Promise.resolve() },
      });
      expect(
        await service.readMail(h.scope, h.job.id, {
          after: undefined,
          seen: [],
        }),
      ).toEqual({ kind: 'messages', messages: [] });
      expect(since).toEqual([new Date(NOW.getTime() - 60_000)]);
    });
  });
});
