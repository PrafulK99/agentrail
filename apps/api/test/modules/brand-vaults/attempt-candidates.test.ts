import type { BrandVaultSnapshot } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  attemptCandidates,
  type WeighedAttempt,
} from '../../../src/modules/brand-vaults/attempts/attempt-candidates.js';
import { attemptChecked } from '../../../src/modules/brand-vaults/research/decider.js';
import { envelope, jobReport } from '../../support/brand-attempts.js';

/**
 * What attempts found, as facts (explore-attempts LLD §4.5, D8; plan section
 * 17 s): which attribute on which entity, and which attempts check their
 * scope so a later decide can retire what they no longer state.
 */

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
const LINE = 'transactional-email';
const JOB = `${LINE}/send-an-email`;
const snapshot = {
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
      key: LINE,
      facts: { name: [fact({ text: 'Transactional email' })] },
      surfaces: [{ kind: 'api', key: 'api.mailer.test', facts: {} }],
      ...owner,
      capabilities: [
        { key: JOB, facts: { job: [fact({ text: 'send an email' })] } },
        // Found by a public reader with no job fact (an operation only).
        { key: `${LINE}/a-persons-job`, facts: {} },
      ],
    },
  ],
  competitors: [],
} as unknown as BrandVaultSnapshot;
const company = { name: 'Mailer', domain: 'mailer.test' };

let clock = 0;
const job = (
  report: Record<string, unknown>,
  over: Partial<WeighedAttempt> = {},
): WeighedAttempt => {
  clock += 1;
  return {
    id: crypto.randomUUID(),
    kind: 'job',
    productKey: LINE,
    capabilityKey: JOB,
    surface: 'api',
    result: report.result as WeighedAttempt['result'],
    endedAt: new Date(Date.UTC(2026, 10, 20, 10, clock)).toISOString(),
    report: envelope({ agent: jobReport(report) }),
    ...over,
  };
};
const located = {
  result: 'located',
  outcome: null,
  steps: [
    {
      action: 'Read the API reference',
      where: 'https://mailer.test/docs/api-reference/emails/send-email',
      saw: 'POST /emails sends an email',
      event: { file: 'stream', seq: 2 },
      found: {
        kind: 'request',
        method: 'post',
        host: 'api.mailer.test',
        path: '/emails',
      },
    },
  ],
};
const weigh = (
  attempts: WeighedAttempt[],
  listedExplores: readonly string[] = [],
) =>
  attemptCandidates({
    attempts,
    snapshot,
    company,
    savedSurfaces: new Map(),
    outcomeRequests: new Map(),
    listedExplores: new Set(listedExplores),
  });
const SCOPE = attemptChecked({
  kind: 'job',
  productKey: LINE,
  capabilityKey: JOB,
  surface: 'api',
});

describe('attemptCandidates, a job', () => {
  it('writes the located call as the operation on the API and done_on, each sourced to the attempt, and checks its scope', () => {
    const attempt = job(located);
    const { candidates, checked } = weigh([attempt]);
    const api = { kind: 'api', key: 'api.mailer.test' };
    expect(candidates).toEqual([
      {
        entity: { kind: 'capability', key: JOB },
        attribute: 'operation',
        value: { op: 'POST /emails' },
        link: api,
        source: { kind: 'attempt', attemptId: attempt.id, excerpt: null },
      },
      {
        entity: { kind: 'capability', key: JOB },
        attribute: 'done_on',
        value: {},
        link: api,
        source: { kind: 'attempt', attemptId: attempt.id, excerpt: null },
      },
    ]);
    expect(checked).toEqual([SCOPE]);
  });

  it('writes nothing for a job with no job fact (a person’s sentence lives on its workflow only)', () => {
    const { candidates, checked } = weigh([
      job(located, { capabilityKey: `${LINE}/a-persons-job` }),
    ]);
    expect(candidates).toEqual([]);
    expect(checked).toEqual([]);
  });

  it('a stopped attempt checks nothing; a paid-plan stop is a plan limit on the line', () => {
    const { candidates, checked } = weigh([
      job({
        result: 'stopped',
        outcome: null,
        stoppedReason: 'paid_plan',
        stoppedBy: 'Upgrade to send more than 100 emails a day',
        endedEvent: { file: 'stream', seq: 3 },
      }),
    ]);
    expect(checked).toEqual([]);
    expect(
      candidates.map(({ entity, attribute, value }) => ({
        entity,
        attribute,
        value,
      })),
    ).toEqual([
      {
        entity: { kind: 'product', key: LINE },
        attribute: 'plan_limit',
        value: { text: 'Upgrade to send more than 100 emails a day' },
      },
    ]);
  });

  it('not offered here writes nothing and checks the scope, so an earlier attempt’s operation retires', () => {
    const { candidates, checked } = weigh([
      job({
        result: 'not_made',
        outcome: null,
        notMadeReason: 'not_offered_here',
        notMadeBecause: 'The API has no such call',
        endedEvent: { file: 'stream', seq: 3 },
      }),
    ]);
    expect(candidates).toEqual([]);
    expect(checked).toEqual([SCOPE]);
  });

  it('an older unweighed attempt adds nothing once a newer one of its scope checked it', () => {
    const older = job(located);
    const newer = job({
      result: 'not_made',
      outcome: null,
      notMadeReason: 'not_offered_here',
      notMadeBecause: 'The API has no such call',
      endedEvent: { file: 'stream', seq: 3 },
    });
    expect(weigh([older, newer]).candidates).toEqual([]);
  });
});

describe('attemptCandidates, getting in and keys', () => {
  const gettingIn = (agent: Record<string, unknown>): WeighedAttempt => ({
    id: crypto.randomUUID(),
    kind: 'getting_in',
    productKey: LINE,
    capabilityKey: null,
    surface: 'web_app',
    result: agent.result as WeighedAttempt['result'],
    endedAt: '2026-11-20T10:00:00.000Z',
    report: envelope({
      agent: {
        result: 'done',
        mode: 'signed_up',
        stoppedReason: null,
        notMadeReason: null,
        stoppedBy: null,
        signedIn: {
          surface: 'web_app',
          url: 'https://mailer.test/emails',
          event: { file: 'pages', seq: 4 },
        },
        signUpUrl: 'https://mailer.test/signup',
        signInUrl: 'https://mailer.test/login',
        method: 'password',
        steps: [],
        leftBehind: [],
        waitUntil: null,
        ...agent,
      },
    }),
  });

  // Fails if someone keys getting in's facts by the sign-up URL when the
  // attempt saved its login on a surface: JobBoard signs up over its API
  // (`jobboard.test/api/members`), and a second sign-up surface with live
  // facts and no credential became a getting-in target beside the one
  // holding the login (the JobBoard re-check, argus-d1).
  it('writes a sign-up over the API onto the surface holding the login, never a second sign-up surface', () => {
    const surfaceEntityId = '3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f';
    const attempt = gettingIn({
      result: 'done',
      signedIn: null,
      signUpUrl: 'https://jobboard.test/api/members',
      signInUrl: null,
    });
    const report = attempt.report as { saved: unknown[] };
    report.saved = [{ surfaceEntityId, kind: 'login', howSupplied: null }];
    const { candidates } = attemptCandidates({
      attempts: [attempt],
      snapshot,
      company,
      savedSurfaces: new Map([
        [surfaceEntityId, { kind: 'sign_up', key: 'jobboard.test' }],
      ]),
      outcomeRequests: new Map(),
      listedExplores: new Set(),
    });
    expect(
      new Set(candidates.map(({ entity }) => `${entity.kind}:${entity.key}`)),
    ).toEqual(new Set(['sign_up:jobboard.test', 'web_app:mailer.test']));
    expect(candidates).toContainEqual(
      expect.objectContaining({
        entity: { kind: 'sign_up', key: 'jobboard.test' },
        attribute: 'sign_up_url',
        value: { url: 'https://jobboard.test/api/members' },
      }),
    );
  });

  // Fails if someone keys a sign-up surface by the URL when the attempt
  // saved its credential on neither a sign-up nor a web app: with no web
  // app it would become a getting-in target beside the one holding the
  // credential (JobBoard's API sign-up with its key saved on the API), and
  // `sign_up_url` lives on a sign-up surface only, so the URL is dropped.
  it('makes no sign-up surface for a sign-up whose credential was saved on another kind', () => {
    const surfaceEntityId = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
    const attempt = gettingIn({
      result: 'done',
      signedIn: null,
      signUpUrl: 'https://jobboard.test/api/members',
      signInUrl: null,
    });
    const report = attempt.report as { saved: unknown[] };
    report.saved = [{ surfaceEntityId, kind: 'api_key', howSupplied: null }];
    const { candidates } = attemptCandidates({
      attempts: [attempt],
      snapshot,
      company,
      savedSurfaces: new Map([
        [surfaceEntityId, { kind: 'api', key: 'jobboard.test' }],
      ]),
      outcomeRequests: new Map(),
      listedExplores: new Set(),
    });
    expect(
      candidates.filter(({ entity }) => entity.kind === 'sign_up'),
    ).toEqual([]);
  });

  // Fails if someone files a web app only when it was not saved: a new
  // workspace's first sign-up saves its login on a web app the record does
  // not hold yet, and with no `belongs_to` it would be in no snapshot.
  it('files a saved web app the record does not hold under its line', () => {
    const surfaceEntityId = '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a';
    const attempt = gettingIn({ result: 'done' });
    const report = attempt.report as { saved: unknown[] };
    report.saved = [{ surfaceEntityId, kind: 'login', howSupplied: null }];
    const { candidates } = attemptCandidates({
      attempts: [attempt],
      snapshot: { ...snapshot, company: { ...snapshot.company, surfaces: [] } },
      company,
      savedSurfaces: new Map([
        [surfaceEntityId, { kind: 'web_app', key: 'mailer.test' }],
      ]),
      outcomeRequests: new Map(),
      listedExplores: new Set(),
    });
    expect(candidates).toContainEqual(
      expect.objectContaining({
        entity: { kind: 'web_app', key: 'mailer.test' },
        attribute: 'belongs_to',
        link: { kind: 'product', key: LINE },
      }),
    );
  });

  // Fails if someone drops the sign-up page whenever a credential was saved:
  // an ordinary web sign-up saves its login on the web app the moment it is
  // signed in (sign-up prompt), and without the page a workflow for a
  // product research found no sign-up form for would start nowhere.
  it('keeps the sign-up page of a web sign-up whose login was saved on the web app', () => {
    const surfaceEntityId = '6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c';
    const attempt = gettingIn({ result: 'done' });
    const report = attempt.report as { saved: unknown[] };
    report.saved = [{ surfaceEntityId, kind: 'login', howSupplied: null }];
    const { candidates } = attemptCandidates({
      attempts: [attempt],
      snapshot,
      company,
      savedSurfaces: new Map([
        [surfaceEntityId, { kind: 'web_app', key: 'mailer.test' }],
      ]),
      outcomeRequests: new Map(),
      listedExplores: new Set(),
    });
    expect(candidates).toContainEqual(
      expect.objectContaining({
        entity: { kind: 'sign_up', key: 'mailer.test/signup' },
        attribute: 'sign_up_url',
        value: { url: 'https://mailer.test/signup' },
      }),
    );
  });

  it('a sign-up writes the sign-up page, the host and the method, and checks its scope', () => {
    const { candidates, checked } = weigh([gettingIn({ result: 'done' })]);
    expect(
      candidates.map(({ entity, attribute, value }) => [
        `${entity.kind}:${entity.key}`,
        attribute,
        value,
      ]),
    ).toEqual([
      ['sign_up:mailer.test/signup', 'belongs_to', {}],
      [
        'sign_up:mailer.test/signup',
        'sign_up_url',
        { url: 'https://mailer.test/signup' },
      ],
      ['web_app:mailer.test', 'host', { host: 'mailer.test' }],
      ['web_app:mailer.test', 'login_method', { method: 'password' }],
    ]);
    expect(checked).toHaveLength(1);
  });

  it('a sign-in with a stored login checks nothing, so it never retires what the sign-up found', () => {
    expect(
      weigh([
        gettingIn({ result: 'done', mode: 'state_valid', signUpUrl: null }),
      ]).checked,
    ).toEqual([]);
  });

  it('a refusal for a phone number is a blocker on the sign-up page', () => {
    const { candidates } = weigh([
      gettingIn({
        result: 'stopped',
        mode: null,
        stoppedReason: 'phone',
        stoppedBy: 'Enter your phone number to continue',
        signedIn: null,
      }),
    ]);
    expect(
      candidates.find(({ attribute }) => attribute === 'blocker')?.value,
    ).toEqual({
      kind: 'phone',
    });
  });

  it('a key made writes how it is supplied on the saved surface', () => {
    const surfaceEntityId = '2f6a1c9e-8b7d-4e3a-9c5b-1d2e3f4a5b6c';
    const keys: WeighedAttempt = {
      id: crypto.randomUUID(),
      kind: 'keys',
      productKey: LINE,
      capabilityKey: null,
      surface: 'api',
      result: 'done',
      endedAt: '2026-11-20T10:00:00.000Z',
      report: {
        ...envelope({
          agent: {
            result: 'done',
            mode: 'key_made',
            stoppedReason: null,
            notMadeReason: null,
            stoppedBy: null,
            madeAt: 'https://mailer.test/api-keys',
            accepted: { file: 'network', seq: 9 },
            steps: [
              {
                action: 'Create a key',
                where: 'https://mailer.test/api-keys',
                saw: 'API keys: create an API key with full access',
                event: { file: 'pages', seq: 3 },
              },
            ],
            leftBehind: [],
            waitUntil: null,
          },
        }),
        saved: [
          {
            surfaceEntityId,
            kind: 'api_key',
            howSupplied: {
              as: 'header',
              name: 'Authorization',
              scheme: 'Bearer',
              hosts: ['api.mailer.test'],
            },
          },
        ],
      },
    };
    const { candidates, checked } = attemptCandidates({
      attempts: [keys],
      snapshot,
      company,
      savedSurfaces: new Map([
        [surfaceEntityId, { kind: 'api', key: 'api.mailer.test' }],
      ]),
      outcomeRequests: new Map(),
      listedExplores: new Set(),
    });
    expect(
      candidates.map(({ entity, attribute, value }) => [
        `${entity.kind}:${entity.key}`,
        attribute,
        value,
      ]),
    ).toEqual([
      ['api:api.mailer.test', 'auth_scheme', { scheme: 'Bearer' }],
      ['access_path:mailer.test', 'belongs_to', {}],
      [
        'access_path:mailer.test',
        'key_location',
        {
          url: 'https://mailer.test/api-keys',
          text: 'API keys: create an API key with full access',
        },
      ],
    ]);
    expect(checked).toHaveLength(1);
  });
});

describe('attemptCandidates, an explore', () => {
  const explore = (
    surface: 'web_app' | 'mcp_server' | 'cli',
    agent: Record<string, unknown>,
    productKey: string | null = LINE,
  ): WeighedAttempt => ({
    id: crypto.randomUUID(),
    kind: 'explore',
    productKey,
    capabilityKey: null,
    surface,
    result: 'done',
    endedAt: '2026-11-20T10:00:00.000Z',
    report: envelope({
      agent: {
        result: 'done',
        sections: [],
        tools: [],
        resources: [],
        prompts: [],
        commands: [],
        cli: null,
        notOpened: [],
        forcedFirst: null,
        stoppedReason: null,
        stoppedBy: null,
        notMadeReason: null,
        endedEvent: null,
        leftBehind: [],
        ...agent,
      },
    }),
  });
  const rows = (found: ReturnType<typeof weigh>) =>
    found.candidates.map(({ entity, attribute, value, link }) => [
      `${entity.kind}:${entity.key}`,
      attribute,
      value,
      link === null ? null : `${link.kind}:${link.key}`,
    ]);
  const section = (name: string, url: string, needsPlan = false) => ({
    name,
    url,
    line: 'Transactional email',
    purpose: `${name} of the account`,
    canDo: [],
    needsPlan,
    event: { file: 'pages', seq: 1 },
  });

  it('writes each web-app section as a key page on the web app, and a plan limit on the line for one behind a plan', () => {
    const attempt = explore(
      'web_app',
      {
        sections: [
          section('Emails', 'https://mailer.test/emails'),
          section('Dedicated IPs', 'https://mailer.test/dedicated-ips', true),
        ],
      },
      null,
    );
    const found = weigh([attempt], [attempt.id]);
    expect(rows(found)).toEqual([
      [
        'web_app:mailer.test',
        'key_page',
        { url: 'https://mailer.test/emails', purpose: 'Emails of the account' },
        null,
      ],
      [
        'web_app:mailer.test',
        'key_page',
        {
          url: 'https://mailer.test/dedicated-ips',
          purpose: 'Dedicated IPs of the account',
        },
        null,
      ],
      [
        'company:mailer.test',
        'plan_limit',
        { text: 'Dedicated IPs (https://mailer.test/dedicated-ips)' },
        null,
      ],
    ]);
    expect(found.checked).toHaveLength(1);
  });

  it('files a web app the record did not hold under the explored line, keyed by its host', () => {
    const found = attemptCandidates({
      attempts: [
        explore('web_app', {
          sections: [section('Emails', 'https://app.example.test/emails')],
        }),
      ],
      snapshot: {
        ...snapshot,
        company: { ...snapshot.company, surfaces: [] },
      },
      company,
      savedSurfaces: new Map(),
      outcomeRequests: new Map(),
      listedExplores: new Set(),
    });
    expect(rows(found).slice(0, 2)).toEqual([
      ['web_app:app.example.test', 'belongs_to', {}, `product:${LINE}`],
      [
        'web_app:app.example.test',
        'key_page',
        {
          url: 'https://app.example.test/emails',
          purpose: 'Emails of the account',
        },
        null,
      ],
    ]);
  });

  it('writes a tool name per MCP tool, and a CLI the record did not hold keyed by its binary with its commands', () => {
    const withServer = {
      ...snapshot,
      products: snapshot.products.map((product) => ({
        ...product,
        surfaces: [
          ...product.surfaces,
          {
            kind: 'mcp_server' as const,
            key: 'mcp.mailer.test/mcp',
            facts: {},
          },
        ],
      })),
    };
    const found = attemptCandidates({
      attempts: [
        explore('mcp_server', {
          tools: [
            {
              name: 'send_email',
              purpose: 'Send one',
              event: { file: 'network', seq: 3 },
            },
          ],
        }),
        explore('cli', {
          cli: {
            install: 'npm i -g mailer-cli',
            binary: 'mailer',
            login: 'mailer login opens a browser',
          },
          commands: [
            {
              command: 'mailer emails send',
              purpose: 'Send one',
              event: { file: 'stream', seq: 4 },
            },
          ],
        }),
      ],
      snapshot: withServer,
      company,
      savedSurfaces: new Map(),
      outcomeRequests: new Map(),
      listedExplores: new Set(),
    });
    expect(rows(found)).toEqual([
      [
        'mcp_server:mcp.mailer.test/mcp',
        'tool_name',
        { name: 'send_email' },
        null,
      ],
      ['cli:mailer', 'belongs_to', {}, `product:${LINE}`],
      [
        'cli:mailer',
        'install_command',
        { command: 'npm i -g mailer-cli' },
        null,
      ],
      ['cli:mailer', 'binary', { name: 'mailer' }, null],
      ['cli:mailer', 'cli_command', { command: 'mailer emails send' }, null],
    ]);
  });

  it('an explore that left part of the navigation unopened adds what it saw and checks nothing', () => {
    const found = weigh([
      explore(
        'web_app',
        {
          sections: [section('Emails', 'https://mailer.test/emails')],
          notOpened: ['Broadcasts'],
        },
        null,
      ),
    ]);
    expect(found.candidates).toHaveLength(1);
    expect(found.checked).toEqual([]);
  });

  // Fails if someone lets a covered web-app explore retire its scope when
  // the inside job lister did not answer: the jobs listed from an earlier
  // explore carry its scope, and a dropped or failed lister restated none.
  it('a covered web-app explore whose job lister did not answer checks nothing', () => {
    const attempt = explore(
      'web_app',
      { sections: [section('Emails', 'https://mailer.test/emails')] },
      null,
    );
    expect(weigh([attempt]).checked).toEqual([]);
    expect(weigh([attempt], [attempt.id]).checked).toHaveLength(1);
  });
});
