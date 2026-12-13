import type { BrandVaultSnapshot } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import type {
  CurrentFact,
  EntityRef,
} from '../../../src/modules/brand-vaults/research/candidate.js';
import {
  buildSnapshot,
  sameSnapshot,
  type SnapshotEntity,
} from '../../../src/modules/brand-vaults/snapshot.js';

// Dbcloud as the BV22 test found it: two products, a docs host they share,
// and Firebase as a competitor.
const WORKSPACE = '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c00';
const VERSION = '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c01';

const COMPANY: EntityRef = { kind: 'company', key: 'dbcloud.example' };
const DATABASE: EntityRef = { kind: 'product', key: 'database' };
const AUTH: EntityRef = { kind: 'product', key: 'auth' };
const DOCS: EntityRef = { kind: 'docs', key: 'dbcloud.example/docs' };
const AUTH_API: EntityRef = { kind: 'api', key: 'dbcloud.example/auth/v1' };
const FIREBASE: EntityRef = { kind: 'competitor', key: 'firebase.google.test' };

const ENTITIES: SnapshotEntity[] = [
  COMPANY,
  DATABASE,
  AUTH,
  DOCS,
  AUTH_API,
  FIREBASE,
].map((entity, index) => ({
  id: `0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0f${String(index).padStart(2, '0')}`,
  ...entity,
}));

let next = 0;
function fact(
  entity: EntityRef,
  attribute: CurrentFact['attribute'],
  value: CurrentFact['value'],
  overrides: Partial<CurrentFact> = {},
): CurrentFact {
  next += 1;
  return {
    id: `0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e${String(next).padStart(2, '0')}`,
    entity,
    attribute,
    value,
    link: null,
    status: 'live',
    statusChangedBy: null,
    evidence: [],
    ...overrides,
  };
}

const companyName = fact(COMPANY, 'name', { text: 'Dbcloud' });
const databaseName = fact(DATABASE, 'name', { text: 'Database' });
const authName = fact(AUTH, 'name', { text: 'Auth' });
const deletedAlias = fact(
  AUTH,
  'alias',
  { text: 'Dbcloud Auth', scope: 'product' },
  { status: 'deleted' },
);
const authApiBelongs = fact(AUTH_API, 'belongs_to', {}, { link: AUTH });
const authApiHost = fact(AUTH_API, 'host', {
  host: 'dbcloud.example',
  path: '/auth/v1',
});
const docsToDatabase = fact(DOCS, 'belongs_to', {}, { link: DATABASE });
const docsToAuth = fact(DOCS, 'belongs_to', {}, { link: AUTH });
const docsHost = fact(DOCS, 'host', { host: 'dbcloud.example', path: '/docs' });
const firebaseName = fact(FIREBASE, 'name', { text: 'Firebase' });
const firebaseCompetes = fact(
  FIREBASE,
  'competes_with',
  { why: 'A backend for apps with a database and auth' },
  { link: DATABASE },
);

const FACTS = [
  companyName,
  databaseName,
  authName,
  deletedAlias,
  authApiBelongs,
  authApiHost,
  docsToDatabase,
  docsToAuth,
  docsHost,
  firebaseName,
  firebaseCompetes,
];

function build(
  facts: readonly CurrentFact[],
  versionId = VERSION,
): BrandVaultSnapshot {
  return buildSnapshot({
    workspaceId: WORKSPACE,
    versionId,
    entities: ENTITIES,
    facts,
  });
}

describe('buildSnapshot', () => {
  // Fails if someone lets a deleted fact into a version again: generation
  // and judging would read what the Brand Vault page no longer shows.
  it('holds only live facts, each accepted', () => {
    const auth = build(FACTS).products.find(({ key }) => key === 'auth');
    expect(auth?.facts.alias).toBeUndefined();
    expect(auth?.facts.name).toEqual([
      { id: authName.id, status: 'accepted', value: { text: 'Auth' } },
    ]);
  });

  it.each<{ name: string; facts: CurrentFact[]; competitors: string[] }>([
    {
      name: 'a live competes_with keeps the competitor',
      facts: FACTS,
      competitors: ['firebase.google.test'],
    },
    {
      name: 'a deleted competes_with drops the competitor',
      facts: FACTS.map((each) =>
        each === firebaseCompetes
          ? { ...each, status: 'deleted' as const }
          : each,
      ),
      competitors: [],
    },
  ])('$name', ({ facts, competitors }) => {
    expect(build(facts).competitors.map(({ key }) => key)).toEqual(competitors);
  });

  // Greptile on #427: a capability read from Dbcloud's OpenAPI belongs to
  // a product no page named. Fails if someone keeps a product only when it
  // has facts of its own again: the product and its capabilities would
  // leave the snapshot, and generation would never see them.
  it('keeps a product with no facts of its own while something belongs to it', () => {
    const capability: EntityRef = { kind: 'capability', key: 'create-a-user' };
    const snapshot = buildSnapshot({
      workspaceId: WORKSPACE,
      versionId: VERSION,
      entities: [
        ...ENTITIES,
        { id: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0f99', ...capability },
      ],
      facts: [
        fact(COMPANY, 'name', { text: 'Dbcloud' }),
        fact(capability, 'job', { text: 'Create a user' }),
        fact(capability, 'belongs_to', {}, { link: AUTH }),
      ],
    });

    expect(
      snapshot.products.map(({ key, facts, capabilities }) => ({
        key,
        facts,
        capabilities: capabilities.map((c) => c.key),
      })),
    ).toEqual([{ key: 'auth', facts: {}, capabilities: ['create-a-user'] }]);
  });

  // The shared-platform workspace: its company was keyed
  // `googleapis.com` before the private suffixes counted, and is
  // `fonts.googleapis.com` now; research moves the facts onto the key the
  // site has, which may be the older entity when a site moves back. Fails if
  // someone counts every company entity again (the publish throws "2
  // company entities"), takes the newest over the one a fact names, or the
  // oldest while no fact names either.
  it.each([
    {
      case: 'the key a live fact names, though older',
      facts: [
        fact({ kind: 'company', key: 'googleapis.com' }, 'name', {
          text: 'Example Product',
        }),
      ],
      key: 'googleapis.com',
    },
    {
      case: 'the newest key while no fact names one',
      facts: [
        fact(
          { kind: 'company', key: 'googleapis.com' },
          'name',
          { text: 'Example Product' },
          { status: 'deleted' },
        ),
      ],
      key: 'fonts.googleapis.com',
    },
  ])('takes the company as $case', ({ facts, key }) => {
    const snapshot = buildSnapshot({
      workspaceId: WORKSPACE,
      versionId: VERSION,
      entities: [
        {
          id: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0f00',
          kind: 'company',
          key: 'googleapis.com',
        },
        {
          id: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0f01',
          kind: 'company',
          key: 'fonts.googleapis.com',
        },
      ],
      facts,
    });

    expect(snapshot.company.key).toBe(key);
  });

  it('places each entity once: under its one product, or the company when shared', () => {
    const snapshot = build(FACTS);
    const owners = [
      { owner: 'company', surfaces: snapshot.company.surfaces },
      ...snapshot.products.map(({ key, surfaces }) => ({
        owner: key,
        surfaces,
      })),
    ];
    const placements = owners.flatMap(({ owner, surfaces }) =>
      surfaces.map(({ key }) => `${owner}:${key}`),
    );
    expect(placements.sort()).toEqual([
      'auth:dbcloud.example/auth/v1',
      'company:dbcloud.example/docs',
    ]);
  });
});

describe('sameSnapshot', () => {
  it.each<{ name: string; other: BrandVaultSnapshot; same: boolean }>([
    {
      name: 'only the version id differs',
      other: build(FACTS, '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c02'),
      same: true,
    },
    {
      name: 'a fact changed',
      other: build(
        FACTS.map((each) =>
          each === authName
            ? { ...each, value: { text: 'Dbcloud Auth' } }
            : each,
        ),
      ),
      same: false,
    },
  ])('$name', ({ other, same }) => {
    expect(sameSnapshot(build(FACTS), other)).toBe(same);
  });
});

describe('a situation in version 2', () => {
  // Dbcloud's Auth line with one situation its site states, and a wording
  // read on two pages. Fails if someone drops situations from a product,
  // files one under the company, or stops carrying a wording's sources.
  const SITUATION: EntityRef = {
    kind: 'situation',
    key: 'auth/users-sign-in-with-a-password-we-have-to-store-ourselves',
  };
  const situationEntity: SnapshotEntity = {
    id: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0f99',
    ...SITUATION,
  };
  const page = (url: string) => ({
    origin: 'research' as const,
    url,
    captureId: null,
    privateUrl: null,
    privateSha256: null,
    simulationRunId: null,
    attemptId: null,
    attemptScope: null,
    provider: 'exa',
    confidence: null,
    excerpt: null,
  });
  const facts = [
    ...FACTS,
    fact(SITUATION, 'belongs_to', {}, { link: AUTH }),
    fact(SITUATION, 'situation', {
      text: 'users sign in with a password we have to store ourselves',
      wants: 'sign-in without keeping passwords',
    }),
    fact(
      SITUATION,
      'wording',
      { text: 'we do not want to roll our own auth' },
      {
        evidence: [
          page('https://www.reddit.test/r/webdev/b'),
          page('https://www.reddit.test/r/webdev/a'),
          page('https://www.reddit.test/r/webdev/a'),
        ],
      },
    ),
  ];
  const snapshot = buildSnapshot({
    workspaceId: WORKSPACE,
    versionId: VERSION,
    entities: [...ENTITIES, situationEntity],
    facts,
  });

  it('sits under the line its belongs_to names, with its wording sources', () => {
    expect(snapshot.company.situations).toEqual([]);
    const auth = snapshot.products.find(({ key }) => key === AUTH.key);
    expect(auth?.situations.map(({ key }) => key)).toEqual([SITUATION.key]);
    expect(
      auth?.situations[0]?.facts.wording?.map(({ sources }) => sources),
    ).toEqual([
      [
        'https://www.reddit.test/r/webdev/a',
        'https://www.reddit.test/r/webdev/b',
      ],
    ]);
  });
});

// Buildrunner's record at checkpoint 3 (2026-11-21): its homepage tagline
// named "GitHub", keyed github.com and linked to the company, while outside
// research gave "GitHub-hosted runners" on a docs.github.com page, linked to
// the runners line. Both are github.com; both stay stored.
describe('one competitor per site', () => {
  const BUILDRUNNER: EntityRef = { kind: 'company', key: 'buildrunner.test' };
  const RUNNERS: EntityRef = { kind: 'product', key: 'buildrunner-runners' };
  const GITHUB: EntityRef = { kind: 'competitor', key: 'github.com' };
  const HOSTED: EntityRef = {
    kind: 'competitor',
    key: 'docs.github.com/en/actions/how-tos/manage-runners/github-hosted-runners/use-github-hosted-runners',
  };
  const entities: SnapshotEntity[] = [BUILDRUNNER, RUNNERS, GITHUB, HOSTED].map(
    (entity, index) => ({
      id: `0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0f2${String(index)}`,
      ...entity,
    }),
  );
  const from = (origin: 'model' | 'research', url: string) => ({
    origin,
    url,
    captureId: 'c-1',
    privateUrl: null,
    privateSha256: null,
    simulationRunId: null,
    attemptId: null,
    attemptScope: null,
    provider: origin === 'research' ? 'parallel' : null,
    confidence: null,
    excerpt: null,
  });
  const homepage = from('model', 'https://www.buildrunner.test/');
  const researched = from(
    'research',
    'https://docs.github.com/en/actions/how-tos/manage-runners/github-hosted-runners/use-github-hosted-runners',
  );
  const buildrunner = fact(BUILDRUNNER, 'name', { text: 'Buildrunner' });
  const runners = fact(RUNNERS, 'name', { text: 'Buildrunner runners' });
  const tagline = [
    fact(GITHUB, 'name', { text: 'GitHub' }, { evidence: [homepage] }),
    fact(
      GITHUB,
      'competes_with',
      {
        why: 'A dead simple, drop-in replacement that costs 60% less than GitHub runners',
      },
      { link: BUILDRUNNER, evidence: [homepage] },
    ),
  ];
  const research = (status: CurrentFact['status']) => [
    fact(
      HOSTED,
      'name',
      { text: 'GitHub-hosted runners' },
      { evidence: [researched], status },
    ),
    fact(
      HOSTED,
      'competes_with',
      {
        why: "Buyers compare GitHub-hosted runners' published per-minute prices with Buildrunner's lower listed prices at equivalent vCPU counts.",
      },
      { link: RUNNERS, evidence: [researched], status },
    ),
  ];
  const keys = (facts: readonly CurrentFact[]) =>
    buildSnapshot({
      workspaceId: WORKSPACE,
      versionId: VERSION,
      entities,
      facts: [buildrunner, runners, ...facts],
    }).competitors.map(({ key }) => key);

  // Fails if someone drops the rule: Buildrunner's record lists GitHub twice,
  // once from its own tagline and once from research, after every run.
  it("shows research's competitor and not the tagline's on the same site", () => {
    expect(keys([...tagline, ...research('live')])).toEqual([HOSTED.key]);
  });

  // Fails if someone deletes the tagline's facts instead of leaving them
  // out, or counts research's deleted facts: once research's is gone (a
  // weekly run no longer gives it, or a person deleted it) Buildrunner would
  // show no GitHub at all.
  it("shows the tagline's competitor again once research's is gone", () => {
    expect(keys([...tagline, ...research('deleted')])).toEqual([GITHUB.key]);
  });

  // Fails if someone lets only research-evidenced competitors stand: once an
  // Admin edits research's GitHub-hosted runners (its evidence is then the
  // person's), the tagline's GitHub would come back beside it.
  it("keeps the tagline's competitor out after a person edits research's", () => {
    const edited = research('live').map((one) => ({
      ...one,
      statusChangedBy: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e98',
      evidence: [{ ...researched, origin: 'person' as const, url: null }],
    }));
    expect(keys([...tagline, ...edited])).toEqual([HOSTED.key]);
  });

  // Fails if someone hides every competitor without research evidence: an
  // Admin who edited GitHub's competes_with would see it on the page and in
  // no version.
  it('shows a competitor a person edited beside research', () => {
    const edited = tagline.map((one) => ({
      ...one,
      statusChangedBy: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e99',
      evidence: [{ ...homepage, origin: 'person' as const, url: null }],
    }));
    expect(keys([...edited, ...research('live')])).toEqual([
      HOSTED.key,
      GITHUB.key,
    ]);
  });
});
