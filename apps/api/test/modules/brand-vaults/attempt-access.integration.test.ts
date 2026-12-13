import type { BrandVaultSnapshot } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createAttemptAccess } from '../../../src/modules/brand-vaults/attempts/attempt-access.js';
import {
  saveBrowserStateFromAttempt,
  saveCredentialFromAttempt,
} from '../../../src/modules/simulation-credentials/attempt-credentials.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import {
  MAILER,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
} from '../../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * attemptAccess on PostgreSQL (access LLD §17.2): what a later attempt is
 * given for one of Mailer's surfaces, read from the published snapshot and
 * the live credential rows. The snapshot reader is a stand-in answering
 * Mailer's vault version; the credentials are written by the same function
 * an attempt's "save credential" uses.
 */

const TOKEN_KEY = Buffer.alloc(32, 9);
const NOW = new Date('2026-11-20T12:00:00Z');
const KEY = 're_test_0195b2aa_key';
const WEB_APP = { kind: 'web_app', key: 'mailer.test' } as const;

function snapshotWith(extra: ReturnType<typeof mailerFacts>) {
  return mailerSnapshot(
    [...mailerFacts(), ...extra],
    [{ id: vaultFactId(0x300), ...WEB_APP }],
  );
}

async function setUp(runtime: DatabaseRuntime, snapshot: BrandVaultSnapshot) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const access = createAttemptAccess({
    database: runtime.db,
    tokenKey: TOKEN_KEY,
    snapshots: {
      currentVersionId: () => Promise.resolve(snapshot.versionId),
      readVaultSnapshot: () => Promise.resolve(snapshot),
    },
  });
  return { scope, access, db: runtime.db };
}

/** One of our attempts saves a credential on a surface, as the route does. */
async function saveOurs(
  db: DatabaseRuntime['db'],
  scope: { orgId: string; workspaceId: string },
  surface: {
    readonly kind: 'api' | 'web_app' | 'mcp_server' | 'sign_up';
    readonly key: string;
  },
  credential: {
    kind: 'api_key' | 'login';
    login: string | null;
    secret: string;
    signInUrl: string | null;
  },
  saved: unknown[] = [],
) {
  const entity = await db
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: surface.kind,
      key: surface.key,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const attempt = await db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: credential.kind === 'api_key' ? 'keys' : 'getting_in',
      surface: surface.kind,
      started_at: NOW,
      ended_at: NOW,
      result: 'done',
      model: 'anthropic:claude-sonnet-5-5',
      report: JSON.stringify({
        saved: saved.map((one) => ({
          surfaceEntityId: entity.id,
          kind: credential.kind,
          howSupplied: one,
        })),
        agent: null,
      }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await saveCredentialFromAttempt(db, TOKEN_KEY, {
    ...scope,
    attemptId: attempt.id,
    surfaceEntityId: entity.id,
    surfaceKind: surface.kind,
    credential,
    now: NOW,
  });
  return entity.id;
}

describe('attemptAccess', () => {
  // Fails if someone puts the key under the docs' name when the attempt
  // that made it found another name worked.
  it('names the variable the key was saved for, before the docs’ name', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const snapshot = snapshotWith([
        vaultFact(vaultFactId(0x301), MAILER.api, 'key_variable', {
          name: 'MAILER_API_KEY',
        }),
      ]);
      const h = await setUp(runtime, snapshot);
      await saveOurs(
        h.db,
        h.scope,
        MAILER.api,
        { kind: 'api_key', login: null, secret: KEY, signInUrl: null },
        [{ as: 'variable', name: 'MAILER_KEY', hosts: ['api.mailer.test'] }],
      );
      expect(await h.access(h.scope, 'mailer', 'api')).toEqual({
        environment: { MAILER_KEY: KEY },
        secrets: [KEY],
        howSupplied: 'The key is in MAILER_KEY.',
        accessAt: NOW.toISOString(),
      });
    });
  });

  // Checkpoint 5 (2026-11-21): JobBoard's keys attempt proved its key in a
  // header, saved as below, with no key_variable in the record, and access
  // read none, so no API job attempt was ever due. Fails if someone gives a
  // header key nothing, or names a header other than the one proved.
  it('gives a key sent in a header in PRODUCT_KEY, naming the header', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, snapshotWith([]));
      await saveOurs(
        h.db,
        h.scope,
        MAILER.api,
        { kind: 'api_key', login: null, secret: KEY, signInUrl: null },
        [
          {
            as: 'header',
            name: 'Authorization',
            scheme: 'members API-Key',
            hosts: ['jobboard.test'],
          },
        ],
      );
      expect(await h.access(h.scope, 'mailer', 'api')).toEqual({
        environment: { PRODUCT_KEY: KEY },
        secrets: [KEY],
        howSupplied:
          'The key is in PRODUCT_KEY. Send it in the Authorization header, as "members API-Key " followed by the key, on requests to jobboard.test.',
        accessAt: NOW.toISOString(),
      });
    });
  });

  // The key maker's own example form ("as query, name api_key"). Fails if
  // someone gives a key sent as a query parameter nothing, or names another
  // parameter than the one proved.
  it('gives a key sent as a query parameter in PRODUCT_KEY, naming it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, snapshotWith([]));
      await saveOurs(
        h.db,
        h.scope,
        MAILER.api,
        { kind: 'api_key', login: null, secret: KEY, signInUrl: null },
        [{ as: 'query', name: 'api_key', hosts: ['api.mailer.test'] }],
      );
      expect(await h.access(h.scope, 'mailer', 'api')).toEqual({
        environment: { PRODUCT_KEY: KEY },
        secrets: [KEY],
        howSupplied:
          'The key is in PRODUCT_KEY. Send it as the api_key query parameter on requests to api.mailer.test.',
        accessAt: NOW.toISOString(),
      });
    });
  });

  // The key maker may save again only to correct how a key is supplied, and
  // a run reads the last entry. Fails if someone reads the first: the job
  // attempt would be told the scheme the proof read refused.
  it('names the header as the last save corrected it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, snapshotWith([]));
      const header = (scheme: string) => ({
        as: 'header',
        name: 'Authorization',
        scheme,
        hosts: ['jobboard.test'],
      });
      await saveOurs(
        h.db,
        h.scope,
        MAILER.api,
        { kind: 'api_key', login: null, secret: KEY, signInUrl: null },
        [header('Bearer'), header('members API-Key')],
      );
      const access = await h.access(h.scope, 'mailer', 'api');
      expect(access === 'none' ? null : access.howSupplied).toContain(
        '"members API-Key "',
      );
    });
  });

  // Fails if someone hands over a web app whose login has no stored state:
  // a cleared state would read as access renewed (§17.8, 2).
  it('gives nothing for a web app whose login has no state', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const snapshot = snapshotWith([
        vaultFact(
          vaultFactId(0x302),
          WEB_APP,
          'belongs_to',
          {},
          MAILER.product,
        ),
      ]);
      const h = await setUp(runtime, snapshot);
      await saveOurs(h.db, h.scope, WEB_APP, {
        kind: 'login',
        login: 'agentrail-test+0195b2aa@agentmail.to',
        secret: 'a-password-0195b2aa',
        signInUrl: 'https://mailer.test/login',
      });
      expect(await h.access(h.scope, 'mailer', 'web_app')).toBe('none');
    });
  });

  // Mailer: our sign-up saved the login on `sign_up:mailer.test` and its
  // browser there; research then found the dashboard at `app.mailer.test`.
  // Getting in signs one account in per site, so it never signs the
  // dashboard in on its own. Fails if someone reads the web app's own login
  // only: its explore and its jobs would never run, while the workspace
  // reads signed in.
  it('enters a web app with the browser of the login on its site', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const dashboard = { kind: 'web_app', key: 'app.mailer.test' } as const;
      const snapshot = mailerSnapshot(
        [
          ...mailerFacts(),
          vaultFact(
            vaultFactId(0x306),
            dashboard,
            'belongs_to',
            {},
            MAILER.product,
          ),
        ],
        [{ id: vaultFactId(0x307), ...dashboard }],
      );
      const h = await setUp(runtime, snapshot);
      await h.db
        .insertInto('brand_entities')
        .values({
          org_id: h.scope.orgId,
          workspace_id: h.scope.workspaceId,
          ...dashboard,
        })
        .execute();
      const signUp = await saveOurs(
        h.db,
        h.scope,
        { kind: 'sign_up', key: 'mailer.test' },
        {
          kind: 'login',
          login: 'agentrail-test+0195b2aa@agentmail.to',
          secret: 'a-password-0195b2aa',
          signInUrl: 'https://mailer.test/login',
        },
      );
      await saveBrowserStateFromAttempt(h.db, TOKEN_KEY, {
        ...h.scope,
        attemptId: '0195b2aa-0000-7000-8000-0000000000b1',
        attemptStartedAt: new Date('2026-11-20T13:00:00Z'),
        surfaceEntityId: signUp,
        state: {
          signedInUrl: 'https://app.mailer.test/emails',
          cookies: [],
          origins: [],
        },
        now: NOW,
      });
      const access = await h.access(h.scope, 'mailer', 'web_app');
      expect(
        access === 'none' ? access : access.browserState?.signedInUrl,
      ).toBe('https://app.mailer.test/emails');
    });
  });

  // Fails if someone hands a key to an MCP server that signs in by OAuth,
  // whose consent is never stored (D10).
  it('gives nothing for an MCP server that signs in by OAuth', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const snapshot = snapshotWith([
        vaultFact(vaultFactId(0x303), MAILER.mcp, 'sign_in', {
          method: 'oauth',
        }),
      ]);
      const h = await setUp(runtime, snapshot);
      await saveOurs(h.db, h.scope, MAILER.mcp, {
        kind: 'api_key',
        login: null,
        secret: KEY,
        signInUrl: null,
      });
      expect(await h.access(h.scope, 'mailer', 'mcp_server')).toBe('none');
    });
  });
  // Fails if someone gives an MCP attempt only the first endpoint the vault
  // lists for its server: one listed over SSE before its streamable HTTP
  // twin would be configured over SSE, where a run takes streamable HTTP
  // (parent's decision, 2026-11-21).
  it("gives an MCP server's streamable HTTP endpoint when its SSE one is listed first", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const http = { kind: 'mcp_server', key: 'mailer-mcp-http' } as const;
      const snapshot = mailerSnapshot(
        [
          ...mailerFacts().map((one) =>
            one.id === MAILER_FACT.mcpTransport
              ? {
                  ...one,
                  value: {
                    kind: 'remote',
                    transport: 'sse',
                    url: 'https://mcp.mailer.test/sse',
                  },
                }
              : one,
          ),
          vaultFact(vaultFactId(0x306), MAILER.mcp, 'sign_in', {
            method: 'header',
            name: 'Authorization',
          }),
          vaultFact(vaultFactId(0x307), http, 'belongs_to', {}, MAILER.product),
          vaultFact(vaultFactId(0x308), http, 'transport', {
            kind: 'remote',
            transport: 'streamable-http',
            url: 'https://mcp.mailer.test/mcp',
          }),
          vaultFact(vaultFactId(0x309), http, 'server_name', {
            name: 'mailer',
          }),
          vaultFact(vaultFactId(0x30a), http, 'sign_in', {
            method: 'header',
            name: 'Authorization',
          }),
        ],
        [
          { id: vaultFactId(0x300), ...WEB_APP },
          { id: vaultFactId(0x30b), ...http },
        ],
      );
      const h = await setUp(runtime, snapshot);
      await saveOurs(h.db, h.scope, MAILER.mcp, {
        kind: 'api_key',
        login: null,
        secret: KEY,
        signInUrl: null,
      });
      expect(await h.access(h.scope, 'mailer', 'mcp_server')).toMatchObject({
        mcpServers: [{ name: 'mailer', url: 'https://mcp.mailer.test/mcp' }],
      });
    });
  });
  // Fails if someone tells the agent the key is set up on an MCP server
  // whose sign-in names no header: the entry is built with none.
  it('gives nothing for an MCP server whose header has no name', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const snapshot = snapshotWith([
        vaultFact(vaultFactId(0x305), MAILER.mcp, 'sign_in', {
          method: 'header',
        }),
      ]);
      const h = await setUp(runtime, snapshot);
      await saveOurs(h.db, h.scope, MAILER.mcp, {
        kind: 'api_key',
        login: null,
        secret: KEY,
        signInUrl: null,
      });
      expect(await h.access(h.scope, 'mailer', 'mcp_server')).toBe('none');
    });
  });
});
