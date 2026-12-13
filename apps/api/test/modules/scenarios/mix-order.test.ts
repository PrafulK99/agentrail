import { randomUUID } from 'node:crypto';

import type {
  BrandVaultSnapshot,
  SnapshotProduct,
  SnapshotSurface,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  attemptOrder,
  gettingStartedAccounts,
  gettingStartedKeyOf,
  gettingStartedOwners,
  mixOrder,
  ownedGettingStarted,
  removedKeyOf,
  slotKeyOf,
  type MixSlot,
} from '../../../src/modules/scenarios/mix-order.js';

// Pure table tests on small built snapshots (build plan §5, mechanism 2: no
// version 2 snapshot of a real company is captured yet). Each company named
// below only says which shape the table copies.

// Fact ids are time-ordered, as uuidv7s are: a line's facts written first
// sort first (research's order).
let factCount = 0;
const factId = () =>
  `00000000-0000-7000-8000-${String((factCount += 1)).padStart(12, '0')}`;
const fact = <Value>(value: Value, entity?: { kind: string; key: string }) => ({
  id: factId(),
  status: 'accepted' as const,
  value,
  ...(entity === undefined ? {} : { entity }),
});

function surface(
  kind: SnapshotSurface['kind'],
  key: string,
  belongsTo?: string,
): SnapshotSurface {
  return {
    kind,
    key,
    facts:
      belongsTo === undefined
        ? {}
        : { belongs_to: [fact({}, { kind: 'product', key: belongsTo })] },
  } as SnapshotSurface;
}

function job(
  key: string,
  importance: number,
  doneOn: readonly [SnapshotSurface['kind'], string][] = [],
  serves: readonly string[] = [],
) {
  return {
    key,
    facts: {
      job: [fact({ text: key })],
      importance: [fact({ level: importance })],
      done_on: doneOn.map(([kind, surfaceKey]) =>
        fact({}, { kind, key: surfaceKey }),
      ),
      serves: serves.map((situation) =>
        fact({}, { kind: 'situation', key: situation }),
      ),
    },
  };
}

function line(
  key: string,
  importance: number,
  extra: Partial<SnapshotProduct> = {},
): SnapshotProduct {
  return {
    key,
    facts: {
      name: [fact({ text: key })],
      importance: [fact({ level: importance })],
    },
    surfaces: [],
    capabilities: [],
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
    ...extra,
  } as SnapshotProduct;
}

function snapshot(
  products: readonly SnapshotProduct[],
  input: {
    companySurfaces?: readonly SnapshotSurface[];
    competitors?: readonly { key: string; line: string }[];
  } = {},
): BrandVaultSnapshot {
  return {
    schemaVersion: 2,
    workspaceId: randomUUID(),
    versionId: randomUUID(),
    company: {
      ...line('company', 0),
      surfaces: [...(input.companySurfaces ?? [])],
    },
    products: [...products],
    competitors: (input.competitors ?? []).map(({ key, line: of }) => ({
      key,
      competes_with: [fact({ why: 'same need' }, { kind: 'product', key: of })],
      facts: { name: [fact({ text: key })] },
      surfaces: [],
    })),
  } as BrandVaultSnapshot;
}

const situation = (key: string) => ({ key, facts: {} });

// Mailer's shape: one line, jobs on the API, the dashboard and the CLI, two
// situations and one alternative, one account under the company.
const mailer = snapshot(
  [
    line('transactional-email', 4, {
      capabilities: [
        job(
          'send-an-email',
          4,
          [
            ['api', 'api.mailer.test'],
            ['web_app', 'mailer.test'],
          ],
          ['spam'],
        ),
        job(
          'verify-a-domain',
          3,
          [
            ['api', 'api.mailer.test'],
            ['cli', 'mailer-cli'],
            ['web_app', 'mailer.test'],
          ],
          ['domain'],
        ),
        job('read-logs', 2, [
          ['api', 'api.mailer.test'],
          ['cli', 'mailer-cli'],
        ]),
      ] as SnapshotProduct['capabilities'],
      situations: [situation('spam'), situation('domain')],
    }),
  ],
  {
    companySurfaces: [surface('web_app', 'mailer.test')],
    competitors: [{ key: 'postmark', line: 'transactional-email' }],
  },
);

const noJobs = {
  pendingJobs: [],
  personWorkflows: [],
  accountOrder: [],
  removed: new Set<string>(),
  gettingStartedWorkflows: [],
};

describe('mixOrder', () => {
  it('leaves head-to-head out of round one', () => {
    // Fails if someone takes the head-to-head queue in round one.
    const order = mixOrder({ snapshot: mailer, ...noJobs });
    expect(order.slice(0, 3).map(({ kind }) => kind)).toEqual([
      'getting_started',
      'standalone',
      'workflow',
    ]);
    expect(order.findIndex(({ kind }) => kind === 'head_to_head')).toBe(6);
  });

  it("starts each job one surface further along the line's surfaces", () => {
    // Fails if someone stops rotating a job's surfaces: every job's first
    // pass would land on the line's first surface (api.mailer.test sorts first).
    const order = mixOrder({ snapshot: mailer, ...noJobs });
    const firstPass = order
      .filter(
        (slot): slot is Extract<MixSlot, { kind: 'workflow' }> =>
          slot.kind === 'workflow' && slot.ask === 'named',
      )
      .slice(0, 3)
      .map(({ capabilityKey, surface }) => `${capabilityKey}@${surface}`);
    expect(firstPass).toEqual([
      'send-an-email@api',
      'verify-a-domain@cli',
      'read-logs@api',
    ]);
  });

  it("puts a person's workflows first, newest last, whether or not they name a job", () => {
    // Fails if someone drops a person's workflow from the front, drops one
    // added in the product (it names no job and may have no surface), or
    // also keeps the generated place of a job a person's workflow does.
    const order = mixOrder({
      snapshot: mailer,
      pendingJobs: [],
      accountOrder: [],
      removed: new Set<string>(),
      gettingStartedWorkflows: [],
      personWorkflows: [
        {
          workflowId: 'w-older',
          productKey: 'transactional-email',
          capabilityKey: 'send-an-email',
          surface: 'api',
        },
        {
          workflowId: 'w-newer',
          productKey: 'transactional-email',
          capabilityKey: null,
          surface: null,
        },
      ],
    });
    expect(order.map(slotKeyOf)).not.toContain(
      'workflow:transactional-email:send-an-email:api:named',
    );
    expect(order.slice(0, 4).map(slotKeyOf)).toEqual([
      'person_workflow:w-older:named',
      'person_workflow:w-older:not_named',
      'person_workflow:w-newer:named',
      'person_workflow:w-newer:not_named',
    ]);
  });

  it('writes getting started once per account, under the line it serves', () => {
    // Fails if someone files getting started per line, or keys it by line alone.
    // Buildrunner's shape: three lines share one account under the company,
    // filed under research's first line.
    const buildrunner = snapshot(
      [line('ci', 4), line('cache', 3), line('proof', 2)],
      { companySurfaces: [surface('web_app', 'app.buildrunner.test')] },
    );
    const started = mixOrder({ snapshot: buildrunner, ...noJobs }).filter(
      ({ kind }) => kind === 'getting_started',
    );
    expect(started.map(slotKeyOf)).toEqual([
      'getting_started:ci:app.buildrunner.test:named',
      'getting_started:ci:app.buildrunner.test:not_named',
    ]);
    // Patchy's shape: two web apps, both belonging to one line.
    const patchy = snapshot([line('cloud', 4), line('page', 2)], {
      companySurfaces: [
        surface('web_app', 'cloud.patchy.test', 'cloud'),
        surface('web_app', 'console.patchy.test', 'cloud'),
      ],
    });
    const accounts = mixOrder({ snapshot: patchy, ...noJobs })
      .filter(({ kind }) => kind === 'getting_started')
      .map(slotKeyOf);
    expect(accounts).toHaveLength(4);
    expect(new Set(accounts).size).toBe(4);
  });

  // Mailer's real lines on checkpoint 5 (argus-d1), in research's order and
  // all of importance 4. Fails if someone files a company-wide account
  // under the most important line again: the key order between equals put
  // Getting started under Automations, not Emails, Mailer's sending line.
  it("files a company-wide account under research's first line", () => {
    const mailer = snapshot(
      ['emails', 'broadcasts', 'automations', 'inboxes', 'inbound'].map((key) =>
        line(key, 4),
      ),
      { companySurfaces: [surface('web_app', 'mailer.test')] },
    );
    const [account] = gettingStartedAccounts(mailer, [], []);
    expect(account?.productKey).toBe('emails');
  });

  // Fails if someone gives an account a getting started by its key alone:
  // with two web apps, a person's edit to the company's
  // `emails/getting-started` would pull Automations' own account onto it
  // too; and the company's old `automations/getting-started`, which a
  // person edited, would be lost once Emails' own older account holds
  // `emails/getting-started`.
  it('keeps each account on the getting started that is its own', () => {
    const lines = ['emails', 'automations'].map((key) => line(key, 4));
    const twoApps = snapshot(lines, {
      companySurfaces: [
        surface('web_app', 'mailer.test'),
        surface('web_app', 'automations.mailer.test', 'automations'),
      ],
    });
    const workflow = (productKey: string, personEdited: boolean) => ({
      productKey,
      capabilityKey: `${productKey}/getting-started`,
      surface: 'web_app' as const,
      personEdited,
    });
    // The person edited `edited`'s getting started; the other line's is
    // generated.
    const filed = (
      vault: BrandVaultSnapshot,
      order: string[],
      edited: string,
      generated: string,
    ) =>
      gettingStartedAccounts(vault, order, [
        workflow(edited, true),
        workflow(generated, false),
      ]).map(
        ({ accountKey, capabilityKey }) => `${accountKey} ${capabilityKey}`,
      );
    expect(filed(twoApps, [], 'emails', 'automations')).toEqual([
      'automations.mailer.test automations/getting-started',
      'mailer.test emails/getting-started',
    ]);
    const emailsFirst = snapshot(lines, {
      companySurfaces: [
        surface('web_app', 'emails.mailer.test', 'emails'),
        surface('web_app', 'mailer.test'),
      ],
    });
    expect(
      filed(
        emailsFirst,
        ['web_app:emails.mailer.test', 'web_app:mailer.test'],
        'automations',
        'emails',
      ),
    ).toEqual([
      'emails.mailer.test emails/getting-started',
      'mailer.test automations/getting-started',
    ]);
    // Before the main line, the company's web app and Automations' own
    // shared Automations: the company's, older, held the plain key. Moved
    // to Emails, it keeps that workflow; Automations' own keeps the one
    // its key names, though it now sits first on Automations.
    const shared = snapshot(lines, {
      companySurfaces: [
        surface('web_app', 'mailer.test'),
        surface('web_app', 'automations.mailer.test', 'automations'),
      ],
    });
    const accounts = gettingStartedAccounts(
      shared,
      ['web_app:mailer.test', 'web_app:automations.mailer.test'],
      [],
    );
    const owned = ownedGettingStarted(accounts, [
      workflow('automations', false),
      {
        ...workflow('automations', false),
        capabilityKey: 'automations/getting-started-automations.mailer.test',
      },
    ]);
    expect(
      [...owned]
        .map(
          ([account, own]) =>
            `${account.accountKey} ${account.capabilityKey} <- ${own.capabilityKey}`,
        )
        .sort(),
    ).toEqual([
      'automations.mailer.test automations/getting-started <- automations/getting-started-automations.mailer.test',
      'mailer.test emails/getting-started <- automations/getting-started',
    ]);
    // The same, but a person edited the company's old one: it stays on
    // Automations with the company's account, Automations' own keeps the
    // key naming it, and nothing moves or is written.
    const bOwn = {
      ...workflow('automations', false),
      capabilityKey: 'automations/getting-started-automations.mailer.test',
    };
    const personsShared = gettingStartedAccounts(
      shared,
      ['web_app:mailer.test', 'web_app:automations.mailer.test'],
      [workflow('automations', true), bOwn],
    );
    expect(
      personsShared.map(
        ({ accountKey, capabilityKey }) => `${accountKey} ${capabilityKey}`,
      ),
    ).toEqual([
      'mailer.test automations/getting-started',
      'automations.mailer.test automations/getting-started-automations.mailer.test',
    ]);
    expect([
      ...ownedGettingStarted(personsShared, [
        workflow('automations', true),
        bOwn,
      ]),
    ]).toEqual([]);
    // Nothing moves, yet the Workflows list still names each one's sign-up:
    // it reads every owner, not only the moves (fails if the list reads
    // ownedGettingStarted, which leaves both rows unnamed).
    expect(
      [
        ...gettingStartedOwners(personsShared, [
          workflow('automations', true),
          bOwn,
        ]),
      ]
        .map(
          ([own, account]) => `${own.capabilityKey} -> ${account.accountKey}`,
        )
        .sort(),
    ).toEqual([
      'automations/getting-started -> mailer.test',
      'automations/getting-started-automations.mailer.test -> automations.mailer.test',
    ]);
  });

  // Fails if someone files a company-wide account by research's order alone:
  // a line named for the company is its main line, wherever it was written.
  it('files a company-wide account under the line named for the company', () => {
    // Widgets is written first and is more important; the line named Acme
    // is the company's own.
    const acme = snapshot([line('widgets', 4), line('acme-cloud', 2)], {
      companySurfaces: [surface('web_app', 'app.acme.test')],
    });
    const [account] = gettingStartedAccounts(
      {
        ...acme,
        company: { ...acme.company, facts: { name: [fact({ text: 'Acme' })] } },
        products: acme.products.map((product) =>
          product.key === 'acme-cloud'
            ? {
                ...product,
                facts: { ...product.facts, name: [fact({ text: 'Acme' })] },
              }
            : product,
        ),
      } as BrandVaultSnapshot,
      [],
      [],
    );
    expect(account?.productKey).toBe('acme-cloud');
  });

  // Fails if someone moves a line's own sign-up to the main line: it serves
  // only the line it belongs to.
  it("keeps a line's own sign-up on its line", () => {
    const mailer = snapshot([line('emails', 4), line('automations', 4)], {
      companySurfaces: [
        surface('sign_up', 'mailer.test/automations/signup', 'automations'),
      ],
    });
    const [account] = gettingStartedAccounts(mailer, [], []);
    expect(account?.productKey).toBe('automations');
  });

  it('keeps the first key for the account found first, whatever a later key sorts as', () => {
    // Fails if someone orders accounts by key: Patchy's later web app
    // "app.patchy.test" sorts before "cloud.patchy.test" and would take
    // `cloud/getting-started` from the account that already has it.
    const patchy = snapshot([line('cloud', 4)], {
      companySurfaces: [
        surface('web_app', 'cloud.patchy.test', 'cloud'),
        surface('web_app', 'app.patchy.test', 'cloud'),
      ],
    });
    const [first, later] = gettingStartedAccounts(
      patchy,
      ['web_app:cloud.patchy.test', 'web_app:app.patchy.test'],
      [],
    );
    expect(
      [first, later].map((account) =>
        account === undefined
          ? undefined
          : gettingStartedKeyOf(
              account.productKey,
              account.accountKey,
              account.firstAccountKey,
            ),
      ),
    ).toEqual([
      'cloud/getting-started',
      'cloud/getting-started-app.patchy.test',
    ]);
  });

  it("ranks a pending job among the line's jobs by importance", () => {
    // Fails if someone appends pending jobs after the five instead of ranking them in.
    const order = mixOrder({
      snapshot: mailer,
      pendingJobs: [
        {
          productKey: 'transactional-email',
          capabilityKey: 'schedule-an-email',
          importance: 4,
          surfaces: ['api'],
          serves: null,
        },
      ],
      personWorkflows: [],
      accountOrder: [],
      removed: new Set<string>(),
      gettingStartedWorkflows: [],
    });
    const named = order.filter(
      (slot): slot is Extract<MixSlot, { kind: 'workflow' }> =>
        slot.kind === 'workflow' && slot.ask === 'named',
    );
    expect(named.slice(0, 2).map(({ capabilityKey }) => capabilityKey)).toEqual(
      ['schedule-an-email', 'send-an-email'],
    );
  });
});

// Stripe's shape: one line, five jobs each done on the API, the CLI and the
// dashboard, so the mix holds more than twenty places.
const stripe = snapshot(
  [
    line('payments', 4, {
      capabilities: [
        'accept-a-payment',
        'issue-a-refund',
        'create-a-subscription',
        'send-an-invoice',
        'handle-a-webhook',
      ].map((key, index) =>
        job(key, 5 - index, [
          ['api', 'api.stripe.com'],
          ['cli', 'stripe-cli'],
          ['web_app', 'dashboard.stripe-com.test'],
        ]),
      ) as SnapshotProduct['capabilities'],
      situations: [situation('checkout')],
    }),
  ],
  { companySurfaces: [surface('web_app', 'dashboard.stripe-com.test')] },
);

describe('attemptOrder', () => {
  it('attempts every job in the mix, however many places it holds', () => {
    // Fails if someone puts a cap back on the running places: the jobs whose
    // places come after the cap would be held out and never attempted.
    expect(mixOrder({ snapshot: stripe, ...noJobs }).length).toBeGreaterThan(
      20,
    );
    const pairs = attemptOrder({
      snapshot: stripe,
      ...noJobs,
      covered: [],
    });
    expect(pairs).toHaveLength(15);
    expect(pairs.every(({ asks }) => asks === 'running')).toBe(true);
  });

  it('holds out a pair only when a person held out every ask it has', () => {
    // Fails if someone ignores a person's held-out switch, or lets one
    // held-out ask hold out a pair whose other ask still runs.
    const pairs = attemptOrder({
      snapshot: mailer,
      ...noJobs,
      covered: [
        {
          slotKey: 'workflow:transactional-email:read-logs:cli:named',
          heldOut: true,
        },
        {
          slotKey: 'workflow:transactional-email:read-logs:cli:not_named',
          heldOut: true,
        },
        {
          slotKey: 'workflow:transactional-email:read-logs:api:named',
          heldOut: true,
        },
      ],
    });
    const of = (capabilityKey: string, surface: string) =>
      pairs.find(
        (pair) =>
          pair.capabilityKey === capabilityKey && pair.surface === surface,
      )?.asks;
    expect(of('read-logs', 'cli')).toBe('held_out');
    expect(of('read-logs', 'api')).toBe('running');
  });
});

describe('a person’s choice of surface', () => {
  // Fails if the mix keeps placing, and so attempting, a job on a surface a
  // person removed it from (unticked, moved off or archived there): it would
  // hold two running places nothing can cover, and be attempted again.
  it('gives a removed job and surface no place and no attempt', () => {
    const removed = new Set([
      removedKeyOf('transactional-email', 'send-an-email', 'api'),
    ]);
    const order = mixOrder({ snapshot: mailer, ...noJobs, removed });
    expect(
      order.filter(
        (slot) =>
          slot.kind === 'workflow' &&
          slot.capabilityKey === 'send-an-email' &&
          slot.surface === 'api',
      ),
    ).toEqual([]);
    const pairs = attemptOrder({
      snapshot: mailer,
      ...noJobs,
      removed,
      covered: [],
    });
    expect(
      pairs.some(
        (pair) =>
          pair.capabilityKey === 'send-an-email' && pair.surface === 'api',
      ),
    ).toBe(false);
  });

  // Fails if an archived Getting started keeps its places: its two slots
  // would take running places no ask can ever cover.
  it('gives a removed Getting started no place', () => {
    const before = mixOrder({ snapshot: mailer, ...noJobs }).filter(
      ({ kind }) => kind === 'getting_started',
    );
    expect(before).toHaveLength(2);
    const removed = new Set([
      removedKeyOf(
        'transactional-email',
        gettingStartedKeyOf(
          'transactional-email',
          'mailer.test',
          'mailer.test',
        ),
        'web_app',
      ),
    ]);
    expect(
      mixOrder({ snapshot: mailer, ...noJobs, removed }).filter(
        ({ kind }) => kind === 'getting_started',
      ),
    ).toEqual([]);
  });

  // Fails if someone treats agent_skill (or other non-executable kinds) as a
  // job surface in the mix: Lumora's workflows landed on agent_skill and could
  // never be attempted.
  it('ignores non-executable surfaces such as agent_skill on job done_on', () => {
    const lumora = snapshot([
      line('lumora', 5, {
        capabilities: [
          job('lumora/find-tool', 5, [
            ['agent_skill', 'lumora.test/SKILL.md'],
            ['cli', 'npm:@lumora-ai/cli'],
          ]),
        ] as SnapshotProduct['capabilities'],
      }),
    ]);
    const order = mixOrder({
      snapshot: lumora,
      ...noJobs,
    });
    const surfaces = order
      .filter((slot) => slot.kind === 'workflow')
      .map((slot) => slot.surface);
    expect(surfaces).toContain('cli');
    expect(surfaces).not.toContain('agent_skill');
  });

  // Fails if a product with a discovered real surface (such as Lumora's CLI
  // from SKILL.md) falls back to website when capabilities have no done_on.
  it('falls back to the product’s discovered executable surface when jobs have no done_on', () => {
    const lumora = snapshot([
      line('lumora', 5, {
        surfaces: [surface('cli', 'npm:@lumora-ai/cli')],
        capabilities: [
          job('lumora/get-external-data', 4, []),
        ] as SnapshotProduct['capabilities'],
      }),
    ]);
    const order = mixOrder({
      snapshot: lumora,
      ...noJobs,
    });
    const surfaces = order
      .filter((slot) => slot.kind === 'workflow')
      .map((slot) => slot.surface);
    expect(surfaces).toEqual(['cli', 'cli']);
  });
});
