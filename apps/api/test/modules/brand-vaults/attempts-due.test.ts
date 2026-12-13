import type { AttemptAccess, BrandVaultSnapshot } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  canExplore,
  exploreDue,
  exploreTargets,
  pairDue,
  type EndedAttempt,
} from '../../../src/modules/brand-vaults/attempts/attempts-due.js';

/**
 * What discovery runs next (explore-attempts LLD D2, D4): the due rules over
 * ended attempts, and which surfaces can be explored at all.
 */

const T0 = '2026-11-20T10:00:00.000Z';
const BEFORE = '2026-11-20T09:00:00.000Z';
const AFTER = '2026-11-20T11:00:00.000Z';
const NOW = '2026-11-20T12:00:00.000Z';

const ended = (over: Partial<EndedAttempt> = {}): EndedAttempt => ({
  kind: 'job',
  productKey: 'transactional-email',
  capabilityKey: 'transactional-email/send-an-email',
  surface: 'api',
  startedAt: T0,
  result: 'done',
  failureCause: null,
  notMadeReason: null,
  waitUntil: null,
  ...over,
});

describe('pairDue', () => {
  const due = (
    rows: EndedAttempt[],
    over: { accessAt?: string | null; regenerate?: boolean } = {},
  ) =>
    pairDue({
      ended: rows,
      accessAt: over.accessAt ?? null,
      regenerate: over.regenerate ?? false,
      now: NOW,
    });

  it.each([
    ['never attempted', [], {}, true],
    [
      'only ours so far',
      [ended({ result: null, failureCause: 'x' })],
      {},
      true,
    ],
    [
      'newest ended as ours',
      [ended({ result: null, failureCause: 'x' }), ended()],
      {},
      true,
    ],
    [
      'done stays done, whatever the time',
      [ended()],
      { accessAt: AFTER },
      false,
    ],
    ['located stays located', [ended({ result: 'located' })], {}, false],
    ['regenerated is due once', [ended()], { regenerate: true }, true],
    [
      'signed out, then access renewed',
      [ended({ result: 'not_made', notMadeReason: 'signed_out' })],
      { accessAt: AFTER },
      true,
    ],
    [
      'signed out, access older than the attempt',
      [ended({ result: 'not_made', notMadeReason: 'signed_out' })],
      { accessAt: BEFORE },
      false,
    ],
    [
      'not offered here never comes back on access',
      [ended({ result: 'not_made', notMadeReason: 'not_offered_here' })],
      { accessAt: AFTER },
      false,
    ],
    [
      'stopped, then access renewed',
      [ended({ result: 'stopped' })],
      { accessAt: AFTER },
      true,
    ],
    [
      'stopped with a wait that passed',
      [ended({ result: 'stopped', waitUntil: AFTER })],
      {},
      true,
    ],
    [
      'stopped with a wait still ahead',
      [ended({ result: 'stopped', waitUntil: '2026-11-21T00:00:00.000Z' })],
      {},
      false,
    ],
    [
      'stopped with no wait and no new access',
      [ended({ result: 'stopped' })],
      {},
      false,
    ],
  ] as const)('%s', (_, rows, over, expected) => {
    expect(due([...rows], over)).toBe(expected);
  });
});

describe('exploreDue', () => {
  const explore = (over: Partial<EndedAttempt> = {}) =>
    ended({
      kind: 'explore',
      capabilityKey: null,
      surface: 'web_app',
      ...over,
    });

  it.each([
    ['never explored', [], null, null, true],
    [
      'newest ended as ours',
      [explore({ result: null, failureCause: 'x' })],
      null,
      null,
      true,
    ],
    ['explored once, nothing new', [explore()], BEFORE, BEFORE, false],
    ['a login stored after it', [explore()], AFTER, null, true],
    ['an Admin started research after it', [explore()], null, AFTER, true],
  ] as const)('%s', (_, rows, accessAt, adminStartedAt, expected) => {
    expect(exploreDue({ ended: [...rows], accessAt, adminStartedAt })).toBe(
      expected,
    );
  });
});

describe('exploreTargets', () => {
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
    workspaceId: '5f0c7a8e-3b2d-4e19-8c6a-7d4e2b1a9f20',
    versionId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
    company: {
      key: 'mailer',
      facts: {},
      surfaces: [{ kind: 'web_app', key: 'mailer.test', facts: {} }],
      ...owner,
    },
    products: [
      {
        key: 'transactional-email',
        facts: { name: [fact({ text: 'Transactional email' })] },
        surfaces: [
          { kind: 'api', key: 'api.mailer.test', facts: {} },
          {
            kind: 'mcp_server',
            key: 'mcp.mailer.test/mcp',
            facts: {
              transport: [
                fact({
                  kind: 'remote',
                  transport: 'streamable-http',
                  url: 'https://mcp.mailer.test/mcp',
                }),
              ],
            },
          },
          {
            kind: 'cli',
            key: 'npm:mailer-cli',
            facts: {
              install_command: [fact({ command: 'npm i -g mailer-cli' })],
            },
          },
        ],
        ...owner,
      },
      {
        key: 'broadcasts',
        facts: { name: [fact({ text: 'Broadcasts' })] },
        surfaces: [
          {
            kind: 'mcp_server',
            key: 'npm:mailer-mcp',
            facts: {
              transport: [fact({ kind: 'local', command: 'npx mailer-mcp' })],
            },
          },
          { kind: 'cli', key: 'npm:broadcasts-cli', facts: {} },
        ],
        ...owner,
      },
    ],
    competitors: [],
  } as unknown as BrandVaultSnapshot;

  it('explores the web app once under the company, a remote MCP server and a CLI it can install, never the API or a local server', () => {
    expect(exploreTargets(snapshot)).toEqual([
      {
        productKey: 'transactional-email',
        surface: 'mcp_server',
        signsIn: false,
      },
      { productKey: 'transactional-email', surface: 'cli' },
      { productKey: null, surface: 'web_app' },
    ]);
  });
});

describe('canExplore', () => {
  const key: AttemptAccess = {
    environment: { MAILER_API_KEY: 're_test' },
    secrets: ['re_test'],
    howSupplied: 'The key is in MAILER_API_KEY.',
    accessAt: T0,
  };
  const connected: AttemptAccess = {
    mcpServers: [
      { name: 'mailer', url: 'https://mcp.mailer.test/mcp', headers: {} },
    ],
    secrets: [],
    howSupplied: 'The MCP server mailer is set up with the key.',
    accessAt: T0,
  };
  const login = (has: boolean) => () => Promise.resolve(has);

  // Each fails if someone gates a surface on the workspace instead of its
  // own line, or gates what needs no sign-in (checkpoint 2's seam review).
  it.each([
    [
      'a web app with no signed-in browser',
      { productKey: 'broadcasts', surface: 'web_app' },
      key,
      true,
      false,
    ],
    [
      'an MCP server that signs in, no connection, no login on its line',
      { productKey: 'broadcasts', surface: 'mcp_server', signsIn: true },
      'none',
      false,
      false,
    ],
    [
      'an MCP server that signs in, our login on its line',
      { productKey: 'broadcasts', surface: 'mcp_server', signsIn: true },
      'none',
      true,
      true,
    ],
    [
      'a company-level MCP server that signs in, the company login',
      { productKey: null, surface: 'mcp_server', signsIn: true },
      'none',
      true,
      true,
    ],
    [
      'an MCP server connected with a key, no login',
      { productKey: 'broadcasts', surface: 'mcp_server', signsIn: true },
      connected,
      false,
      true,
    ],
    [
      'an MCP server that needs no sign-in',
      { productKey: 'broadcasts', surface: 'mcp_server', signsIn: false },
      'none',
      false,
      true,
    ],
    [
      'a CLI, never logged in',
      { productKey: 'broadcasts', surface: 'cli' },
      'none',
      false,
      true,
    ],
  ] as const)('%s', async (_, target, access, hasLogin, expected) => {
    expect(await canExplore(target, access, login(hasLogin))).toBe(expected);
  });
});
