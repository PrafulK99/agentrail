import { describe, expect, it } from 'vitest';

import {
  sdkSetupAppPathSchema,
  sdkSetupPlanSnapshotSchema,
  sdkSetupReportSchema,
  type SdkSetupPlanSnapshot,
  type SdkSetupSnapshotService,
} from '../src/sdk-setup.js';

// A folder names one place inside the repository, one way. The same rows are
// what sdk_setup_services_app_path_check refuses. Each refused row fails if
// someone drops the part of the rule its comment names (watched failing).
describe('sdkSetupAppPathSchema', () => {
  it.each(['.', 'apps/web', 'apps/my.app', 'a/...'])('accepts %j', (path) => {
    expect(sdkSetupAppPathSchema.safeParse(path).success).toBe(true);
  });

  it.each([
    // The root is '.', never empty.
    '',
    // A leading '/' is outside the repository.
    '/apps/web',
    // Trailing and doubled '/' name one folder two ways.
    'apps/web/',
    'apps//web',
    // A '..' segment leaves the folder, and a '.' segment names it twice.
    '..',
    'apps/../../etc',
    './apps/web',
    'apps/./web',
    // A backslash is a separator on Windows checkouts.
    'apps\\web',
    // PostgreSQL cannot store NUL.
    'apps/web\0',
  ])('refuses %j', (path) => {
    expect(sdkSetupAppPathSchema.safeParse(path).success).toBe(false);
  });
});

const publicKey = `ajp_${'a'.repeat(43)}`;
const secret = `ajs_${'b'.repeat(43)}`;
const sourceId = '0196f3a0-0000-7000-8000-000000000003';

const browser: SdkSetupSnapshotService = {
  appPath: '.',
  kind: 'browser',
  framework: 'Next.js',
  manifestPath: 'package.json',
  sdk: 'agentrail-browser',
  sdkVersion: '0.5.1',
  existingSdkRange: null,
  serviceName: 'web',
  hosts: ['www.example.com'],
  firstParty: ['api.example.com'],
  sessionCookieDomain: null,
  source: { id: sourceId, kind: 'browser', variables: [], publicKey },
};

const snapshot: SdkSetupPlanSnapshot = {
  planId: '0196f3a0-0000-7000-8000-000000000001',
  planRepositoryId: '0196f3a0-0000-7000-8000-000000000002',
  githubRepositoryId: '123456',
  fullName: 'example-org/web',
  defaultBranch: 'main',
  discoveredCommit: 'a'.repeat(40),
  instructionPackVersion: '1',
  services: [browser],
  contracts: [
    {
      kind: 'trace_header',
      services: [
        { repository: 'example-org/api', appPath: '.', kind: 'server' },
        { repository: 'example-org/web', appPath: '.', kind: 'browser' },
      ],
      sentence: 'The API allows traceparent in CORS.',
    },
  ],
  mergeOrder: ['Merge and deploy example-org/api before example-org/web.'],
  siblingRepositories: ['example-org/api'],
};

function withService(service: Record<string, unknown>): unknown {
  return { ...snapshot, services: [{ ...browser, ...service }] };
}

const serverService = {
  kind: 'server',
  sdk: 'agentrail-node',
  framework: 'Fastify',
  firstParty: [],
};

// The snapshot is what the agent is told, in Cloud and locally, so it has no
// place for a source's `ajs_…` secret or the workspace's hash key, and a
// service sends through the kind of source its kind uses. Each row fails if
// someone changes the schema the way its comment names (watched failing).
describe('sdkSetupPlanSnapshotSchema', () => {
  it.each([
    // Fails if someone narrows the public key away from a linked browser source.
    { rule: 'a linked browser source with its public key', value: snapshot },
    // Fails if someone makes a source's id required again: a browser site
    // with no linked source reads its framework's public key variable.
    {
      rule: 'an unlinked browser source',
      value: withService({
        source: {
          id: null,
          kind: 'browser',
          variables: ['NEXT_PUBLIC_AGENTRAIL_KEY'],
          publicKey: null,
        },
      }),
    },
    // Fails if someone makes the public key required.
    {
      rule: 'a linked node source with no public key',
      value: withService({
        ...serverService,
        source: {
          id: sourceId,
          kind: 'node',
          variables: ['AGENTRAIL_SECRET', 'AGENTRAIL_HASH_KEY'],
          publicKey: null,
        },
      }),
    },
    // Fails if someone makes a source's id required again.
    {
      rule: 'an unlinked edge source',
      value: withService({
        kind: 'edge',
        sdk: 'agentrail-edge',
        firstParty: [],
        source: {
          id: null,
          kind: 'edge',
          variables: ['AGENTRAIL_SECRET', 'AGENTRAIL_HASH_KEY'],
          publicKey: null,
        },
      }),
    },
    // Fails if someone requires a source of every service.
    {
      rule: 'a command-line tool with no source',
      value: withService({
        kind: 'cli',
        sdk: 'agentrail-cli-sdk',
        firstParty: [],
        source: null,
      }),
    },
  ])('accepts $rule', ({ value }) => {
    expect(sdkSetupPlanSnapshotSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    {
      // Fails if someone drops `.strict()` from the snapshot.
      rule: 'a hash key beside the plan',
      value: { ...snapshot, hashKey: 'b'.repeat(43) },
    },
    {
      // Fails if someone drops `.strict()` from a service.
      rule: 'a secret beside a service',
      value: withService({ secret }),
    },
    {
      // Fails if someone drops `.strict()` from a contract.
      rule: 'a secret beside a contract',
      value: {
        ...snapshot,
        contracts: [{ ...snapshot.contracts[0], hashKey: 'b'.repeat(43) }],
      },
    },
    {
      // Fails if someone drops `.strict()` from the source.
      rule: 'a secret beside the source',
      value: withService({ source: { ...browser.source, secret } }),
    },
    {
      // Fails if someone widens the public key past `ajp_`.
      rule: 'a source secret as the public key',
      value: withService({ source: { ...browser.source, publicKey: secret } }),
    },
    {
      // Fails if someone lets any source kind carry a key: a node source's
      // key is its secret.
      rule: 'a public key on a node source',
      value: withService({
        ...serverService,
        source: { ...browser.source, kind: 'node' },
      }),
    },
    {
      // Fails if someone drops the linked half of the public key rule.
      rule: 'a public key on an unlinked browser source',
      value: withService({ source: { ...browser.source, id: null } }),
    },
    {
      // Fails if someone drops the kind-to-source rule:
      // sdk_setup_services_cli_source_check.
      rule: 'a command-line tool with a source',
      value: withService({
        kind: 'cli',
        sdk: 'agentrail-cli-sdk',
        firstParty: [],
        source: {
          id: null,
          kind: 'node',
          variables: [],
          publicKey: null,
        },
      }),
    },
    {
      // Fails if someone drops the kind-to-source rule: the `ajp_` exception
      // is a browser site's alone.
      rule: 'a server with a browser source and its key',
      value: withService({ ...serverService }),
    },
    {
      // Fails if someone drops the kind-to-source rule.
      rule: 'an edge with a node source',
      value: withService({
        kind: 'edge',
        sdk: 'agentrail-edge',
        firstParty: [],
        source: { id: null, kind: 'node', variables: [], publicKey: null },
      }),
    },
    {
      // Fails if someone lets a browser, edge or server go without a source:
      // unlinked is a source with a null id.
      rule: 'a browser with no source',
      value: withService({ source: null }),
    },
  ])('refuses $rule', ({ value }) => {
    expect(sdkSetupPlanSnapshotSchema.safeParse(value).success).toBe(false);
  });
});

const report = {
  services: [
    {
      appPath: '.',
      kind: 'browser',
      outcome: 'set_up',
      summary: 'Added the browser SDK.',
    },
  ],
  checks: [{ command: 'pnpm typecheck', result: 'passed' }],
  variables: [{ name: 'NEXT_PUBLIC_AGENTRAIL_KEY', where: 'Vercel' }],
  followUps: ['Call identify() after sign-in.'],
};

// The report is the agent's or the developer's account, parsed like anything
// from outside. Each row fails if someone changes the schema the way its
// comment names (watched failing).
describe('sdkSetupReportSchema', () => {
  it('drops unknown keys, a variable value among them, rather than refusing them', () => {
    // Fails if someone makes the report strict (a model's note loses its
    // result) or keeps unknown keys (a variable's value is stored).
    const parsed = sdkSetupReportSchema.parse({
      ...report,
      note: 'extra',
      variables: [{ ...report.variables[0], value: secret }],
    });
    expect(parsed).toEqual(report);
  });

  it('defaults the lists an account leaves out', () => {
    // Fails if someone drops a list's default.
    expect(sdkSetupReportSchema.parse({ services: report.services })).toEqual({
      ...report,
      checks: [],
      variables: [],
      followUps: [],
    });
  });

  it.each([
    // Each fails if someone drops the NUL guard from that text: PostgreSQL
    // cannot store NUL in jsonb.
    {
      field: 'a service summary',
      value: {
        ...report,
        services: [{ ...report.services[0], summary: 'Added\0' }],
      },
    },
    {
      field: 'a check',
      value: { ...report, checks: [{ command: 'pnpm\0', result: 'passed' }] },
    },
    {
      field: 'a variable',
      value: { ...report, variables: [{ name: 'A', where: 'Vercel\0' }] },
    },
    { field: 'a follow-up', value: { ...report, followUps: ['Call\0'] } },
  ])('refuses NUL in $field', ({ value }) => {
    expect(sdkSetupReportSchema.safeParse(value).success).toBe(false);
  });
});
