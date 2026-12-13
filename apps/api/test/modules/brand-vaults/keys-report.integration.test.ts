import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createGettingInService } from '../../../src/modules/brand-vaults/attempts/getting-in-service.js';
import {
  checkKeysReport,
  readKeySurfaces,
  readKeysEnded,
  keysKind,
  KeysTargetGoneError,
} from '../../../src/modules/brand-vaults/attempts/keys-task.js';
import {
  saveBrowserStateFromAttempt,
  saveCredentialFromAttempt,
} from '../../../src/modules/simulation-credentials/attempt-credentials.js';
import { readTestCredential } from '../../../src/modules/simulation-credentials/service.js';
import type { SimulationInbox } from '../../../src/ports/simulation-inbox.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * Keys' own check of a report that says a key was made (access LLD §6.4),
 * on PostgreSQL: Mailer's API keys attempt, its key saved, or not, by the
 * same function the "save credential" route uses.
 */

const TOKEN_KEY = Buffer.alloc(32, 9);
const NOW = new Date('2026-11-20T12:00:00Z');
const MADE = {
  result: 'done',
  mode: 'key_made',
  stoppedReason: null,
  notMadeReason: null,
} as const;

async function keysAttempt(runtime: DatabaseRuntime) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const api = await runtime.db
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'api',
      key: 'api.mailer.test',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  // The record states the API: keys targets only a surface with a live fact
  // or a credential of ours.
  await runtime.db
    .insertInto('brand_facts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      entity_id: api.id,
      attribute: 'host',
      value: JSON.stringify({ host: 'api.mailer.test' }),
      status: 'live',
      status_changed_at: NOW,
    })
    .execute();
  const row = await runtime.db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'keys',
      surface: 'api',
      started_at: NOW,
      model: 'anthropic:claude-sonnet-5-5',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const attempt = await runtime.db
    .selectFrom('brand_attempts')
    .selectAll()
    .where('id', '=', row.id)
    .executeTakeFirstOrThrow();
  return { scope, apiId: api.id, row: attempt };
}

describe('checkKeysReport', () => {
  // Fails if someone drops the rule: a key said made and never saved would
  // leave runs with no key and the surface marked as having one.
  it('ends a key said made and never saved as ours', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { row } = await keysAttempt(runtime);
      expect(await checkKeysReport(row, MADE, runtime.db, TOKEN_KEY)).toBe(
        'Reported a key without saving it.',
      );
    });
  });

  it('takes a key said made that this attempt saved on its surface', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, apiId, row } = await keysAttempt(runtime);
      await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
        ...scope,
        attemptId: row.id,
        surfaceEntityId: apiId,
        surfaceKind: 'api',
        credential: {
          kind: 'api_key',
          login: null,
          secret: 're_test_0195b2aa_key',
          signInUrl: null,
        },
        now: NOW,
      });
      expect(
        await checkKeysReport(row, MADE, runtime.db, TOKEN_KEY),
      ).toBeNull();
    });
  });
  // Fails if someone drops the surface-kind filter: a key this API attempt
  // saved on an MCP server is not a key for the API.
  it('refuses a key said made that was saved on another kind of surface', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, row } = await keysAttempt(runtime);
      const mcp = await runtime.db
        .insertInto('brand_entities')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: 'mcp_server',
          key: 'https://mcp.mailer.test/mcp',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
        ...scope,
        attemptId: row.id,
        surfaceEntityId: mcp.id,
        surfaceKind: 'mcp_server',
        credential: {
          kind: 'api_key',
          login: null,
          secret: 're_test_0195b2aa_key',
          signInUrl: null,
        },
        now: NOW,
      });
      expect(await checkKeysReport(row, MADE, runtime.db, TOKEN_KEY)).toBe(
        'Reported a key without saving it.',
      );
    });
  });
});

describe('the keys task builder', () => {
  // Fails if someone reports a surface a person took over while the row
  // waited as a bug in our code rather than by name.
  it('fails by name when its surface no longer gets a keys attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // Nothing is signed in, as when a line's state was cleared meanwhile.
      const { row } = await keysAttempt(runtime);
      await expect(
        keysKind({
          database: runtime.db,
          tokenKey: TOKEN_KEY,
          inbox: undefined,
        }).build(row),
      ).rejects.toBeInstanceOf(KeysTargetGoneError);
    });
  });
});

// Mailer, signed in by getting in on its web app with our login; its API
// filed under no line, as the web app is.
async function signedInMailer(runtime: DatabaseRuntime) {
  const { scope, apiId, row } = await keysAttempt(runtime);
  const webApp = await runtime.db
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'web_app',
      key: 'mailer.test',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const gettingIn = await runtime.db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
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
      login: 'agentrail-test+0195b2aa@agentmail.to',
      secret: 'mailer-password-0195b2aa',
      signInUrl: 'https://mailer.test/login',
    },
    now: NOW,
  });
  return { scope, apiId, row, webAppId: webApp.id, gettingInId: gettingIn.id };
}

const NO_MAIL = {
  addressOf: (id: string) =>
    `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
  messagesSince: () => Promise.resolve([]),
  newestMessage: () => Promise.reject(new Error('not read here')),
  deleteMessages: () => Promise.resolve(),
} satisfies SimulationInbox;

describe("the key maker's account", () => {
  // Fails if someone hands the key maker a password while the browser is
  // signed in, or withholds it from an account made through the API
  // (the decision of 2026-11-20 reverses "never the password" only there).
  it('is given the password only where the browser holds no session', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await signedInMailer(runtime);
      const kind = keysKind({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        inbox: NO_MAIL,
      });
      const noState = await kind.build(h.row);
      expect(noState.prompt).not.toContain('mailer-password-0195b2aa');
      expect(noState.environment.PRODUCT_PASSWORD).toBe(
        'mailer-password-0195b2aa',
      );
      expect(noState.secrets).toContain('mailer-password-0195b2aa');
      expect(noState.tools).toContain('read_mail');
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
      const signedIn = await kind.build(h.row);
      expect(signedIn.prompt).not.toContain('mailer-password-0195b2aa');
      expect(signedIn.environment).not.toHaveProperty('PRODUCT_PASSWORD');
      expect(signedIn.prompt).toContain('agentrail-test+0195b2aa@agentmail.to');
    });
  });
});

describe('a keys attempt reading mail', () => {
  // Fails if someone keeps the mail route to getting in: a CLI login's or an
  // MCP sign-in's mailed code would never reach the key maker.
  it("reads the workspace inbox from just before the attempt's start", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, row } = await keysAttempt(runtime);
      const since: Date[] = [];
      const service = createGettingInService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        inbox: {
          ...NO_MAIL,
          messagesSince: (_address, from) => {
            since.push(from);
            return Promise.resolve([]);
          },
        },
        publisher: { publish: () => Promise.resolve() },
      });
      expect(
        await service.readMail(scope, row.id, { after: undefined, seen: [] }),
      ).toEqual({
        kind: 'messages',
        messages: [],
      });
      expect(since).toEqual([new Date(NOW.getTime() - 60_000)]);
    });
  });
});

describe('checkKeysReport, a GitHub- or Google-only sign-in', () => {
  // Fails if someone lets it stand as the product refusing a key: we hold no
  // such account, so the failure is ours.
  it('ends as ours with a plain reason', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { row } = await keysAttempt(runtime);
      expect(
        await checkKeysReport(
          row,
          {
            result: 'stopped',
            mode: null,
            stoppedReason: 'sso_only',
            notMadeReason: null,
          },
          runtime.db,
          TOKEN_KEY,
        ),
      ).toBe(
        'Signs in only through GitHub or Google, where we hold no account.',
      );
    });
  });
});

/**
 * JobBoard as recorded on D1's stack (D6's finding, 2026-11-21): its API
 * and MCP server start from one sign-up login; the API holds our key, made
 * by a keys attempt that ended done and supplied as "members API-Key".
 */
async function jobBoardShared(runtime: DatabaseRuntime) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const entity = async (kind: 'sign_up' | 'api' | 'mcp_server', key: string) =>
    (
      await runtime.db
        .insertInto('brand_entities')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind,
          key,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  const signUp = await entity('sign_up', 'jobboard.test');
  const api = await entity('api', 'jobboard.test');
  const mcp = await entity('mcp_server', 'https://mcp.jobboard.test/mcp');
  await runtime.db
    .insertInto('brand_facts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      entity_id: mcp,
      attribute: 'sign_in',
      value: JSON.stringify({ method: 'header', name: 'Authorization' }),
      status: 'live',
      status_changed_at: NOW,
    })
    .execute();
  const attempt = async (
    kind: 'getting_in' | 'keys',
    surface: 'sign_up' | 'api' | 'mcp_server',
    report: unknown,
    ended: boolean,
  ) =>
    (
      await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind,
          surface,
          started_at: NOW,
          ...(ended
            ? {
                ended_at: NOW,
                result: 'done' as const,
                report: JSON.stringify(report),
              }
            : {}),
          model: 'anthropic:claude-sonnet-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  const gettingIn = await attempt(
    'getting_in',
    'sign_up',
    { saved: [], agent: null },
    true,
  );
  await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
    ...scope,
    attemptId: gettingIn,
    surfaceEntityId: signUp,
    surfaceKind: 'sign_up',
    credential: {
      kind: 'login',
      login: 'agentrail-test+0195b2aa@agentmail.to',
      secret: 'jobboard-password-0195b2aa',
      signInUrl: 'https://jobboard.test/api/members/login',
    },
    now: NOW,
  });
  const apiKeys = await attempt(
    'keys',
    'api',
    {
      saved: [
        {
          surfaceEntityId: api,
          kind: 'api_key',
          howSupplied: {
            as: 'header',
            name: 'Authorization',
            scheme: 'members API-Key',
            hosts: ['jobboard.test'],
          },
        },
      ],
      agent: null,
    },
    true,
  );
  await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
    ...scope,
    attemptId: apiKeys,
    surfaceEntityId: api,
    surfaceKind: 'api',
    credential: {
      kind: 'api_key',
      login: null,
      secret: 'jobboard-key-0195b2aa',
      signInUrl: null,
    },
    now: NOW,
  });
  const mcpKeys = await attempt('keys', 'mcp_server', null, false);
  const row = await runtime.db
    .selectFrom('brand_attempts')
    .selectAll()
    .where('id', '=', mcpKeys)
    .executeTakeFirstOrThrow();
  return { scope, api, mcp, apiKeys, row };
}

/** Ends the MCP server's keys row as the report did. */
async function endRow(
  runtime: DatabaseRuntime,
  id: string,
  result: 'not_made' | 'stopped',
  reason: { notMadeReason?: string; stoppedReason?: string },
) {
  await runtime.db
    .updateTable('brand_attempts')
    .set({
      ended_at: NOW,
      result,
      report: JSON.stringify({ saved: [], agent: { result, ...reason } }),
    })
    .where('id', '=', id)
    .execute();
}

describe("the key maker's shared key", () => {
  // JobBoard as recorded on D1's stack (D6's finding, 2026-11-21): its API
  // and MCP server start from one sign-up login; the API holds our key,
  // supplied as "members API-Key". Fails if someone lets the MCP server's
  // attempt make a new key (which revoked the API's) instead of testing it.
  it("hands the MCP server's attempt the API's key and names the API", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { row } = await jobBoardShared(runtime);

      const task = await keysKind({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        inbox: NO_MAIL,
      }).build(row);

      expect(task.environment.PRODUCT_KEY).toBe('jobboard-key-0195b2aa');
      expect(task.secrets).toContain('jobboard-key-0195b2aa');
      expect(task.prompt).toContain('<existing_key>yes</existing_key>');
      expect(task.surfaceHosts).toEqual(['mcp.jobboard.test', 'jobboard.test']);
      expect(task.prompt).toContain(
        'API at jobboard.test (save at https://jobboard.test), supplied as header, name Authorization, hosts jobboard.test, scheme members API-Key',
      );
    });
  });
});

describe('checkKeysReport, a key said still valid', () => {
  // Fails if someone takes another surface's key as this one's: a second
  // line's API holding a key must not make Mailer's key_valid stand.
  it("is refused on another line's key, and taken on its own", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, apiId, row } = await keysAttempt(runtime);
      const insert = async (kind: 'product' | 'api', key: string) =>
        (
          await runtime.db
            .insertInto('brand_entities')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              kind,
              key,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
      const broadcasts = await insert('product', 'broadcasts');
      const otherApi = await insert('api', 'broadcasts.mailer.test');
      await runtime.db
        .insertInto('brand_facts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          entity_id: otherApi,
          attribute: 'belongs_to',
          value: JSON.stringify({}),
          value_entity_id: broadcasts,
          status: 'live',
          status_changed_at: NOW,
        })
        .execute();
      const save = (surfaceEntityId: string, secret: string) =>
        saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
          ...scope,
          attemptId: row.id,
          surfaceEntityId,
          surfaceKind: 'api',
          credential: { kind: 'api_key', login: null, secret, signInUrl: null },
          now: NOW,
        });
      const valid = {
        result: 'done',
        mode: 'key_valid',
        stoppedReason: null,
        notMadeReason: null,
      } as const;
      await save(otherApi, 're_test_broadcasts_key');
      expect(await checkKeysReport(row, valid, runtime.db, TOKEN_KEY)).toBe(
        'Reported a key valid for this surface without one saved for it.',
      );
      await save(apiId, 're_test_0195b2aa_key');
      expect(
        await checkKeysReport(row, valid, runtime.db, TOKEN_KEY),
      ).toBeNull();
    });
  });

  // Fails if someone accepts key_valid for a surface that has no key saved
  // for it: a shared key tested but never saved here would read has_key with
  // nothing behind it.
  it('ends as ours when no key is saved for its surface', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { row } = await keysAttempt(runtime);
      expect(
        await checkKeysReport(
          row,
          {
            result: 'done',
            mode: 'key_valid',
            stoppedReason: null,
            notMadeReason: null,
          },
          runtime.db,
          TOKEN_KEY,
        ),
      ).toBe('Reported a key valid for this surface without one saved for it.');
    });
  });
});

describe('checkKeysReport, the surface a key said still valid is for', () => {
  // Fails if someone names the row's surface otherwise than the task builder
  // does: an older OAuth MCP server (no keys attempt) would be taken for the
  // header-signed one the key was saved on, and a valid key end as ours.
  it('is the one a keys attempt is opened for, not an older OAuth server', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const server = async (key: string, method: 'oauth' | 'header') => {
        const id = (
          await runtime.db
            .insertInto('brand_entities')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              kind: 'mcp_server',
              key,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
        await runtime.db
          .insertInto('brand_facts')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            entity_id: id,
            attribute: 'sign_in',
            value: JSON.stringify({ method, name: 'Authorization' }),
            status: 'live',
            status_changed_at: NOW,
          })
          .execute();
        return id;
      };
      await server('https://mcp.mailer.test/oauth', 'oauth');
      const header = await server('https://mcp.mailer.test/mcp', 'header');
      const inserted = await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: 'keys',
          surface: 'mcp_server',
          started_at: NOW,
          model: 'anthropic:claude-sonnet-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const row = await runtime.db
        .selectFrom('brand_attempts')
        .selectAll()
        .where('id', '=', inserted.id)
        .executeTakeFirstOrThrow();
      await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
        ...scope,
        attemptId: row.id,
        surfaceEntityId: header,
        surfaceKind: 'mcp_server',
        credential: {
          kind: 'api_key',
          login: null,
          secret: 're_test_mcp_key',
          signInUrl: null,
        },
        now: NOW,
      });
      expect(
        await checkKeysReport(
          row,
          {
            result: 'done',
            mode: 'key_valid',
            stoppedReason: null,
            notMadeReason: null,
          },
          runtime.db,
          TOKEN_KEY,
        ),
      ).toBeNull();
    });
  });
});

describe('a shared key taken in code', () => {
  const NO_KEY_READ = {
    result: 'not_made',
    mode: null,
    stoppedReason: null,
    notMadeReason: 'no_key_read',
  } as const;

  // The I2 checkpoint's JobBoard MCP run (2026-11-21): same state as an
  // earlier key_valid run, but the agent tried only the public search and
  // ended no_key_read. Fails if someone leaves taking the account's key to
  // the agent's choice to cite the sibling: keys would say no_key while the
  // key is stored.
  it("saves the API's key for an MCP server with no key-needing read", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, mcp, row } = await jobBoardShared(runtime);
      expect(
        await checkKeysReport(row, NO_KEY_READ, runtime.db, TOKEN_KEY),
      ).toBeNull();
      const stored = await readTestCredential(runtime.db, TOKEN_KEY, {
        ...scope,
        surfaceEntityId: mcp,
      });
      expect(stored).toEqual({
        kind: 'api_key',
        key: 'jobboard-key-0195b2aa',
      });
      await endRow(runtime, row.id, 'not_made', {
        notMadeReason: 'no_key_read',
      });
      const ended = await readKeysEnded(
        runtime.db,
        scope,
        await readKeySurfaces(runtime.db, scope),
        TOKEN_KEY,
      );
      expect(ended).toContainEqual({ surfaceEntityId: mcp, state: 'has_key' });
    });
  });

  // The D2 re-run on argus-d1 (2026-11-21, attempt 01a1fe06): the MCP server
  // already held the account's key from an earlier key_valid run, and this
  // run ended no_key_read. Fails if someone reads that as no key; or reads
  // as a key one the account no longer proves: a different key, even one a
  // done attempt made, or the sibling's key after its own newest row found
  // it refused.
  it("reads the sibling's proven key as a key, and no other", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, api, mcp, apiKeys, row } = await jobBoardShared(runtime);
      const holdOnMcp = (secret: string) =>
        saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
          ...scope,
          attemptId: apiKeys,
          surfaceEntityId: mcp,
          surfaceKind: 'mcp_server',
          credential: { kind: 'api_key', login: null, secret, signInUrl: null },
          now: NOW,
        });
      const stateOf = async (surface: string) =>
        (
          await readKeysEnded(
            runtime.db,
            scope,
            await readKeySurfaces(runtime.db, scope),
            TOKEN_KEY,
          )
        ).find((one) => one.surfaceEntityId === surface)?.state;
      await endRow(runtime, row.id, 'not_made', {
        notMadeReason: 'no_key_read',
      });

      await holdOnMcp('jobboard-key-0195b2aa');
      expect(await stateOf(mcp)).toBe('has_key');

      await holdOnMcp('jobboard-old-key-0195b2aa');
      expect(await stateOf(mcp)).toBe('no_key');

      await holdOnMcp('jobboard-key-0195b2aa');
      await endRow(runtime, apiKeys, 'stopped', {
        stoppedReason: 'key_rejected',
      });
      expect(await stateOf(api)).toBe('no_key');
      expect(await stateOf(mcp)).toBe('no_key');
    });
  });

  // Fails if someone takes a sibling's key its own newest row does not
  // prove: the key's maker ended done, but a later API attempt found it
  // refused (key_rejected).
  it('takes no sibling key its own newest row does not prove', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, mcp, row } = await jobBoardShared(runtime);
      await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: 'keys',
          surface: 'api',
          started_at: new Date(NOW.getTime() + 1_000),
          ended_at: new Date(NOW.getTime() + 2_000),
          result: 'stopped',
          report: JSON.stringify({
            saved: [],
            agent: { result: 'stopped', stoppedReason: 'key_rejected' },
          }),
          model: 'anthropic:claude-sonnet-5-5',
        })
        .execute();
      expect(
        await checkKeysReport(row, NO_KEY_READ, runtime.db, TOKEN_KEY),
      ).toBeNull();
      expect(
        await readTestCredential(runtime.db, TOKEN_KEY, {
          ...scope,
          surfaceEntityId: mcp,
        }),
      ).toBeUndefined();
    });
  });
});

describe('a short-lived sign-in token', () => {
  const SHORT_LIVED = {
    result: 'not_made',
    mode: null,
    stoppedReason: null,
    notMadeReason: 'short_lived_token',
  } as const;

  // The I2 checkpoint's Agentrail API run (2026-11-21): the agent saved its
  // agent sign-up's five-minute token the moment it showed. Fails if
  // someone ends the row not made and leaves the token stored: later
  // attempts would be handed it, and the surface would read as keyed.
  it('is deleted when the attempt that saved it ends not made', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, apiId, row } = await keysAttempt(runtime);
      await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
        ...scope,
        attemptId: row.id,
        surfaceEntityId: apiId,
        surfaceKind: 'api',
        credential: {
          kind: 'api_key',
          login: null,
          secret: 'eyJ.five-minute.token',
          signInUrl: null,
        },
        now: NOW,
      });
      expect(
        await checkKeysReport(row, SHORT_LIVED, runtime.db, TOKEN_KEY),
      ).toBeNull();
      expect(
        await readTestCredential(runtime.db, TOKEN_KEY, {
          ...scope,
          surfaceEntityId: apiId,
        }),
      ).toBeUndefined();
    });
  });
});

describe('the keys end state', () => {
  // Fails if someone reads any stored key as a key: an older key the newest
  // attempt found refused, and could not replace, is no key.
  it('reads no key where an older key is stored and the newest row stopped', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, mcp, row } = await jobBoardShared(runtime);
      const older = await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: 'keys',
          surface: 'mcp_server',
          started_at: new Date(NOW.getTime() - 60_000),
          ended_at: new Date(NOW.getTime() - 30_000),
          result: 'done',
          model: 'anthropic:claude-sonnet-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await saveCredentialFromAttempt(runtime.db, TOKEN_KEY, {
        ...scope,
        attemptId: older.id,
        surfaceEntityId: mcp,
        surfaceKind: 'mcp_server',
        credential: {
          kind: 'api_key',
          login: null,
          secret: 'jobboard-revoked-key',
          signInUrl: null,
        },
        now: NOW,
      });
      await runtime.db
        .updateTable('brand_attempts')
        .set({ result: 'stopped', ended_at: NOW })
        .where('id', '=', row.id)
        .execute();
      const ended = await readKeysEnded(
        runtime.db,
        scope,
        await readKeySurfaces(runtime.db, scope),
        TOKEN_KEY,
      );
      expect(ended).toContainEqual({ surfaceEntityId: mcp, state: 'no_key' });
    });
  });
});
