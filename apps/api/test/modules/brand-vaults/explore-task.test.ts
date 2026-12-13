import type { AttemptAccess, BrandVaultSnapshot } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { InvariantViolationError } from '../../../src/errors/index.js';
import type { AttemptRow } from '../../../src/modules/brand-vaults/attempts/attempt-repository.js';
import { createExploreKind } from '../../../src/modules/brand-vaults/attempts/explore-task.js';

/**
 * The explorer's task (explore-attempts LLD §5.2, §5.3), built from fakes of
 * its three reads at their contract boundary: the workspace, the published
 * record, and access's `attemptAccess`.
 */

const ids = {
  org: '0b8e9a52-6a1d-4c47-9a54-1f8f0c3a2d11',
  workspace: '5f0c7a8e-3b2d-4e19-8c6a-7d4e2b1a9f20',
  version: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
};
const fact = <V>(value: V) => ({
  id: crypto.randomUUID(),
  status: 'accepted' as const,
  value,
});
const owner = {
  capabilities: [],
  plans: [],
  access_paths: [],
  markers: [],
  claims: [],
  situations: [],
};
const snapshot: BrandVaultSnapshot = {
  schemaVersion: 2,
  workspaceId: ids.workspace,
  versionId: ids.version,
  company: {
    key: 'mailer',
    facts: { host: [fact({ host: 'mailer.test' })] },
    surfaces: [],
    ...owner,
  },
  products: [
    {
      key: 'transactional-email',
      facts: {
        name: [fact({ text: 'Transactional email' })],
        install_command: [fact({ command: 'npm install -g mailer-cli' })],
        category: [
          fact({
            category: 'email API',
            need: 'send email from an application',
          }),
        ],
      },
      surfaces: [
        {
          kind: 'api',
          key: 'api.mailer.test',
          facts: { host: [fact({ host: 'api.mailer.test' })] },
        },
        { kind: 'mcp_server', key: 'https://mcp.mailer.test/mcp', facts: {} },
      ],
      ...owner,
    },
  ],
  competitors: [],
};

// A signed-in Mailer dashboard, its session cookie the secret.
const SESSION = 'eyJhbGciOiJIUzI1NiJ9.mailer-session';
const signedIn: AttemptAccess = {
  browserState: {
    signedInUrl: 'https://app.mailer.test/emails',
    cookies: [
      {
        name: 'session',
        value: SESSION,
        domain: 'app.mailer.test',
        path: '/',
        expires: 1_800_000_000,
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      },
    ],
    origins: [],
    savedAt: '2026-11-20T10:00:00.000Z',
  },
  secrets: [SESSION],
  howSupplied: 'The browser is already signed in.',
  accessAt: '2026-11-20T10:00:00.000Z',
};

const row = {
  id: '3a7f1c2e-8b4d-4f6a-9e0c-1d2b3a4c5e6f',
  org_id: ids.org,
  workspace_id: ids.workspace,
  kind: 'explore',
  product_key: 'transactional-email',
  capability_key: null,
  surface: 'web_app',
} as AttemptRow;

// Our saved login, made by getting in through Mailer's API: no browser
// session, so its password is handed over where one is needed.
const PASSWORD = 'made-up-password-0b7e41c29a';
const handed = {
  account: {
    login: 'agentrail-test+mailer@agentmail.to',
    browserSignedIn: false,
    password: PASSWORD,
    signInUrl: 'https://mailer.test/login',
  },
  password: PASSWORD,
};

const kindWith = (
  access: AttemptAccess,
  options: {
    readonly account?: typeof handed;
    readonly mail?: boolean;
    readonly record?: BrandVaultSnapshot;
  } = {},
) => {
  const accountReads: (string | null)[] = [];
  const kind = createExploreKind({
    company: () => Promise.resolve({ name: 'Mailer', domain: 'mailer.test' }),
    snapshot: () => Promise.resolve(options.record ?? snapshot),
    access: () => Promise.resolve(access),
    account: (_scope, productKey) => {
      accountReads.push(productKey);
      return Promise.resolve(options.account);
    },
    mail: options.mail ?? false,
  });
  return Object.assign(kind, { accountReads });
};

// Mailer's MCP server, connected with the key keys stored.
const KEY = 're_made_up_key_4f9a2c71e0';
const connected: AttemptAccess = {
  mcpServers: [
    {
      name: 'mailer',
      url: 'https://mcp.mailer.test/mcp',
      headers: { authorization: `Bearer ${KEY}` },
    },
  ],
  secrets: [KEY],
  howSupplied: 'The MCP server mailer is set up with the key.',
  accessAt: '2026-11-21T10:00:00.000Z',
};
const onMcp = { ...row, surface: 'mcp_server' } as AttemptRow;
const onCli = { ...row, surface: 'cli' } as AttemptRow;

describe("the explorer's task", () => {
  // Fails if someone writes the browser state, or any secret, into the
  // prompt: the browser is signed in and the record's replace list holds
  // the values (LLD §5.3, "any secret as text").
  it('gives the signed-in browser and keeps every secret out of the prompt', async () => {
    const task = await kindWith(signedIn).build(row);
    expect(task.prompt).not.toContain(SESSION);
    expect(task.prompt).toContain(
      '<surface>web app: app.mailer.test/emails</surface>',
    );
    expect(task.secrets).toEqual([SESSION]);
    expect(task.browserState?.cookies[0]?.value).toBe(SESSION);
    expect(task.saveBrowserState).toBe(false);
  });

  // Fails if someone takes the product's hosts from the record alone: the
  // dashboard's host is often no host fact, and every section the explorer
  // opened there would be refused.
  it("counts the signed-in page's host among the product's hosts", async () => {
    const task = await kindWith(signedIn).build(row);
    expect(task.productHosts).toEqual([
      'mailer.test',
      'api.mailer.test',
      'app.mailer.test',
    ]);
  });

  // Fails if someone gives the explorer bare hosts again: for a product
  // whose site is github.com/acme/tool (company key github.com), every
  // github.com page would pass for the product's (one rule everywhere,
  // `recordedHosts`).
  it("admits only the product's path on a host its site shares", async () => {
    const onGithub: BrandVaultSnapshot = {
      ...snapshot,
      company: { ...snapshot.company, key: 'github.com', facts: {} },
      products: snapshot.products.map((product) => ({
        ...product,
        surfaces: [
          { kind: 'website', key: 'github.com/acme/tool', facts: {} },
          {
            kind: 'cli',
            key: 'npm:acme-tool',
            facts: {
              host: [
                {
                  id: '0194a1d8-0000-7000-8000-00000000b001',
                  status: 'accepted' as const,
                  value: { host: 'github.com', path: '/acme/tool' },
                },
              ],
            },
          },
        ],
      })),
    };
    const hosts = await kindWith('none', { record: onGithub }).productHostsOf(
      row,
    );
    expect(hosts).toContain('github.com/acme/tool');
    expect(hosts).not.toContain('github.com');
  });

  // Fails if someone makes the report's host check depend on the login
  // still existing: a person may remove it while the attempt runs, and the
  // report must still be checked and kept.
  it('checks a report on the record’s hosts when the login is gone by then', async () => {
    await expect(kindWith('none').productHostsOf(row)).resolves.toEqual([
      'mailer.test',
      'api.mailer.test',
    ]);
  });

  // Fails if someone starts an explorer with no signed-in browser, which can
  // only map a sign-in page.
  it('refuses to build a web-app explore with no access', async () => {
    await expect(kindWith('none').build(row)).rejects.toBeInstanceOf(
      InvariantViolationError,
    );
  });

  // Fails if someone hands the saved login to an explorer whose server keys
  // already connected: the stored key is the way in, and a password put in a
  // prompt for nothing is a secret more in the record.
  it('connects an MCP server with its stored key and hands over no login', async () => {
    const kind = kindWith(connected, { account: handed });
    const task = await kind.build(onMcp);
    expect(task.mcpServers).toEqual([
      {
        name: 'mailer',
        url: 'https://mcp.mailer.test/mcp',
        headers: { authorization: `Bearer ${KEY}` },
      },
    ]);
    expect(task.prompt).not.toContain('<account>');
    expect(task.secrets).toEqual([KEY]);
    expect(kind.accountReads).toEqual([]);
    expect(task.productHosts).toContain('mcp.mailer.test');
  });

  // Fails if someone leaves an MCP server keys could not connect without our
  // login, puts the password in the prompt without masking it, drops
  // read_mail where the inbox is set (Agentrail's server signs in with a
  // mailed code, D2's sign-in check), or tells it to sign in to the web app
  // first, as the key maker's no-session sentence does.
  it('hands over our saved login, masked, with read_mail, when keys could not connect the server', async () => {
    const kind = kindWith('none', { account: handed, mail: true });
    const task = await kind.build(onMcp);
    expect(task.mcpServers).toEqual([]);
    expect(task.prompt).toContain(
      '<login>agentrail-test+mailer@agentmail.to</login>',
    );
    expect(task.secrets).toContain(PASSWORD);
    // The password is in the variable the prompt names, never the prompt.
    expect(task.prompt).not.toContain(PASSWORD);
    expect(task.environment).toEqual({ PRODUCT_PASSWORD: PASSWORD });
    // It signs in only where the server asks, never at the web app first.
    expect(task.prompt).not.toContain('Sign in once at sign_in_page');
    expect(task.prompt).not.toContain('<sign_in_page>');
    expect(task.tools).toEqual(['report', 'read_mail']);
    expect(task.browserState).toBeUndefined();
    expect(kind.accountReads).toEqual(['transactional-email']);
  });

  // Fails if someone logs a CLI explorer in or loads the web session for it:
  // the help is the map (parent's ruling D2), and the command comes only
  // from the record's install_command (ruling D7).
  it('installs a CLI from the record and hands it no key, login or session', async () => {
    const task = await kindWith(signedIn, { account: handed }).build(onCli);
    expect(task.prompt).toContain('npm install -g mailer-cli');
    expect(task.prompt).not.toContain('<account>');
    expect(task.secrets).toEqual([]);
    expect(task.environment).toEqual({});
    expect(task.browser).toBe(false);
    expect(task.browserState).toBeUndefined();
  });
});
