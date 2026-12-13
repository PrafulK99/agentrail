import { describe, expect, it } from 'vitest';

import type {
  Candidate,
  CandidateSource,
  CurrentEvidence,
  CurrentFact,
  EntityRef,
  Finding,
} from '../../../src/modules/brand-vaults/research/candidate.js';
import {
  attemptChecked,
  codeChecked,
  decide,
  modelChecked,
  modelCheckedFor,
  readsDocument,
  readsPage,
  readsProvider,
  readsProviderFor,
  researchCheckedFor,
  resolvedReads,
  unread,
  unreached,
  type DecideInput,
  type DeciderWrites,
} from '../../../src/modules/brand-vaults/research/decider.js';
import { ownSiteName } from '../../../src/modules/brand-vaults/research/names.js';
import { outsideChecked } from '../../../src/modules/brand-vaults/research/outside.js';

// Buildrunner's vault as prod research wrote it on 2026-11-07: the names, the
// company and the pages are the ones its 304 facts waiting for review
// carried.
const HOME = 'https://www.buildrunner.test/';
const PRICING = 'https://www.buildrunner.test/pricing';
const DOCS = 'https://docs.buildrunner.test/introduction';
const COMPANY: EntityRef = { kind: 'company', key: 'buildrunner.test' };
const PRODUCT: EntityRef = { kind: 'product', key: 'buildrunner' };
const DOCKYARD: EntityRef = { kind: 'competitor', key: 'dockyard-dev.test' };
const FACT_ID = '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e11';
const OTHER_ID = '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e12';
const PERSON = '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e99';

const named = (entity: EntityRef, text: string): Finding => ({
  entity,
  attribute: 'name',
  value: { text },
  link: null,
});
const alias = (entity: EntityRef, text: string): Finding => ({
  entity,
  attribute: 'alias',
  value: { text, scope: /\s/.test(text) ? 'product' : 'ambiguous' },
  link: null,
});
const PRO_PLAN: Finding = named({ kind: 'plan', key: 'pro' }, 'Pro');

function model(url: string, captureId: string, text = ''): CandidateSource {
  return {
    kind: 'capture',
    captureId,
    url,
    origin: 'model',
    excerpt: { text, located: true },
  };
}

function evidenceFrom(url: string, captureId: string): CurrentEvidence {
  return {
    origin: 'model',
    url,
    captureId,
    privateUrl: null,
    privateSha256: null,
    simulationRunId: null,
    attemptId: null,
    attemptScope: null,
    provider: null,
    confidence: null,
    excerpt: null,
  };
}

function current(
  finding: Finding,
  overrides: Partial<CurrentFact> = {},
): CurrentFact {
  return {
    id: FACT_ID,
    ...finding,
    status: 'live',
    statusChangedBy: null,
    evidence: [evidenceFrom(PRICING, 'c-old')],
    ...overrides,
  };
}

const passing = (finding: Finding, source: CandidateSource) => ({
  candidate: { ...finding, source } satisfies Candidate,
  rejection: null,
});

function input(partial: Partial<DecideInput>): DecideInput {
  return {
    candidates: [],
    current: [],
    checked: new Set(),
    reads: null,
    failing: new Set(),
    workflowProductKeys: new Set(),
    ownSiteNames: new Set(),
    ...partial,
  };
}

type Expected = Partial<Omit<DeciderWrites, 'entities'>>;
const NOTHING: Expected = { inserts: [], moves: [], evidence: [] };

describe('product keys referenced across a refresh', () => {
  const name = current(named(PRODUCT, 'Buildrunner'));
  const refreshed = {
    checked: new Set([modelChecked(PRICING, 'product:name')]),
  };

  // Fails if a fresh product key can retire the key a live workflow uses.
  it('retains the old product name while a live workflow still uses its key', () => {
    const candidate = named(
      { kind: 'product', key: 'managed-runners' },
      'Managed runners',
    );
    const writes = decide(
      input({
        ...refreshed,
        candidates: [passing(candidate, model(PRICING, 'c-new'))],
        current: [name],
        workflowProductKeys: new Set([PRODUCT.key]),
      }),
    );
    expect(writes.moves).toEqual([]);
    expect(writes.inserts.map(({ finding }) => finding)).toEqual([candidate]);
  });

  // Fails if the decision ignores an ownership link that survives the refresh.
  it('retains the product name while a live surface still belongs to it', () => {
    const surface = current(
      {
        entity: { kind: 'api', key: 'api.buildrunner.test' },
        attribute: 'belongs_to',
        value: {},
        link: PRODUCT,
      },
      { id: OTHER_ID },
    );
    expect(
      decide(input({ ...refreshed, current: [name, surface] })).moves,
    ).toEqual([]);
  });

  // Fails if the protection keeps a product even after its last dependency goes away.
  it('retires the product fact when no live workflow or surface uses it', () => {
    expect(decide(input({ ...refreshed, current: [name] })).moves).toEqual([
      { factId: name.id, to: 'deleted' },
    ]);
  });
});

describe('decide: live or deleted', () => {
  it.each<{ name: string; input: DecideInput; expected: Expected }>([
    {
      // 683 rows on Buildrunner: 304 proposed waited for a person. Fails if
      // someone brings back an approval step for a value found once.
      name: 'a value found on one page goes live at once',
      input: input({
        candidates: [passing(PRO_PLAN, model(PRICING, 'c-1'))],
      }),
      expected: {
        inserts: [{ finding: PRO_PLAN, sources: [model(PRICING, 'c-1')] }],
        moves: [],
      },
    },
    {
      // 378 rejected rows (strangers' npm packages) were visible on
      // Buildrunner. Fails if someone writes a check's reject again.
      name: "research's own reject is never written",
      input: input({
        candidates: [
          {
            candidate: {
              entity: { kind: 'cli', key: 'npm:buildrunner-cli' },
              attribute: 'registry_package',
              value: { registry: 'npm', name: 'buildrunner-cli' },
              link: null,
              source: model(DOCS, 'c-1'),
            },
            rejection: 'no_link_back',
          },
        ],
      }),
      expected: NOTHING,
    },
    {
      // parcelbox.test's local vault (ibxsh3, 2026-11-09) kept four sdk
      // entities holding only a link to the product: research providers'
      // identifiers whose registry packages failed the link-back check.
      // Fails if someone writes a surface's link with nothing that says what
      // the surface is.
      name: "a rejected package's link to its product is not written either",
      input: input({
        candidates: [
          'cli:parcelbox',
          'mcp:https://api.parcelbox.test/mcp',
          'mcp:https://parcelbox.test/mcp',
          'mcp:https://parcelbox.test/docs/mcp',
        ].flatMap((key) => {
          const entity: EntityRef = { kind: 'sdk', key };
          return [
            {
              candidate: {
                entity,
                attribute: 'registry_package' as const,
                value: { registry: 'npm', name: key },
                link: null,
                source: model(DOCS, 'c-1'),
              },
              rejection: 'no_link_back' as const,
            },
            passing(
              {
                entity,
                attribute: 'belongs_to',
                value: {},
                link: { kind: 'product', key: 'parcelbox' },
              },
              model(DOCS, 'c-1'),
            ),
          ];
        }),
      }),
      expected: NOTHING,
    },
    {
      // Research that finds a value a person deleted writes nothing.
      name: 'a value a person deleted is never brought back',
      input: input({
        candidates: [passing(PRO_PLAN, model(PRICING, 'c-1'))],
        current: [
          current(PRO_PLAN, { status: 'deleted', statusChangedBy: PERSON }),
        ],
      }),
      expected: NOTHING,
    },
    {
      name: 'a value research deleted and finds again is live on its row',
      input: input({
        candidates: [passing(PRO_PLAN, model(PRICING, 'c-1'))],
        current: [current(PRO_PLAN, { status: 'deleted' })],
      }),
      expected: {
        inserts: [],
        moves: [{ factId: FACT_ID, to: 'live' }],
        evidence: [{ factId: FACT_ID, source: model(PRICING, 'c-1') }],
      },
    },
    {
      name: 'a live fact its read source no longer states is deleted',
      input: input({
        current: [current(PRO_PLAN)],
        checked: new Set([modelChecked(PRICING, 'plan:name')]),
      }),
      expected: { inserts: [], moves: [{ factId: FACT_ID, to: 'deleted' }] },
    },
    {
      // Fails if someone lets research delete what a person added.
      name: "a person's fact is never deleted by research",
      input: input({
        current: [current(PRO_PLAN, { statusChangedBy: PERSON })],
        checked: new Set([modelChecked(PRICING, 'plan:name')]),
      }),
      expected: NOTHING,
    },
    {
      // A source that couldn't be read deletes nothing.
      name: 'a fact whose source was blocked is not deleted',
      input: input({ current: [current(PRO_PLAN)] }),
      expected: NOTHING,
    },
    {
      // Re-reading the page a provider cited is not asking the provider.
      name: "a research fact whose page was re-read but whose kind wasn't asked is not deleted",
      input: input({
        current: [
          current(PRO_PLAN, {
            evidence: [
              {
                ...evidenceFrom(PRICING, 'c-old'),
                origin: 'research',
                provider: 'exa',
                confidence: 'high',
              },
            ],
          }),
        ],
        checked: new Set([
          codeChecked('page', PRICING),
          modelChecked(PRICING, 'plan:name'),
        ]),
      }),
      expected: NOTHING,
    },
    {
      // Parallel answered for the line citing a page that was blocked.
      name: 'a research fact whose provider cited an unread page is not deleted',
      input: input({
        current: [
          current(PRO_PLAN, {
            evidence: [
              {
                ...evidenceFrom(PRICING, 'c-old'),
                origin: 'research',
                provider: 'exa',
                confidence: 'high',
              },
            ],
          }),
        ],
        // Outside research counts as asking only once a cited page was read.
        checked: new Set(
          outsideChecked({
            alternatives: [
              {
                line: PRODUCT,
                values: [
                  {
                    name: 'Pro',
                    domain: 'dockyard-dev.test',
                    page: null,
                    why: 'Both run GitHub Actions jobs.',
                    line: null,
                    sources: [{ url: PRICING, excerpts: ['Pro'] }],
                    confidence: 'high',
                  },
                ],
              },
            ],
            wordings: [],
            pages: new Map(),
            copies: new Map(),
          }),
        ),
      }),
      expected: NOTHING,
    },
  ])('$name', ({ input: given, expected }) => {
    expect(decide(given)).toMatchObject(expected);
  });
});

describe('decide: one name per product, competitor and company', () => {
  // Buildrunner's main product had four names, each waiting for a person.
  // The homepage says "Managed runners for GitHub Actions". Fails if
  // someone keeps more than one name, or lets the name a page repeats most
  // beat the one the homepage uses.
  it("keeps the homepage's name and makes every other name an alias", () => {
    const writes = decide(
      input({
        candidates: [
          passing(
            named(PRODUCT, 'Managed runners for GitHub Actions'),
            model(HOME, 'c-home'),
          ),
          passing(named(PRODUCT, 'Runners'), model(PRICING, 'c-2')),
          passing(named(PRODUCT, 'Runners'), model(DOCS, 'c-3')),
          passing(
            named(PRODUCT, 'Buildrunner Managed Runners'),
            model(DOCS, 'c-3'),
          ),
          passing(named(PRODUCT, 'Managed runners'), model(PRICING, 'c-2')),
        ],
        ownSiteNames: new Set([
          ownSiteName(PRODUCT, 'Managed runners for GitHub Actions'),
        ]),
      }),
    );

    const facts = writes.inserts.map(
      ({ finding }) => `${finding.attribute}:${String(finding.value.text)}`,
    );
    expect(facts.filter((fact) => fact.startsWith('name:'))).toEqual([
      'name:Managed runners for GitHub Actions',
    ]);
    expect(facts.filter((fact) => fact.startsWith('alias:')).sort()).toEqual([
      'alias:Buildrunner Managed Runners',
      'alias:Managed runners',
      'alias:Runners',
    ]);
    // Both pages that said "Runners" are sources of the one alias.
    expect(
      writes.inserts.find(({ finding }) => finding.value.text === 'Runners')
        ?.sources,
    ).toEqual([model(PRICING, 'c-2'), model(DOCS, 'c-3')]);
  });

  // Mailer's live first fill (card 4, 2026-11-04): "Mailer" from its
  // homepage's JSON-LD, "mailer" from a Wikidata item. Fails if someone
  // treats names that differ only in case as two.
  it('treats names that differ only in case as one name', () => {
    const mailer: EntityRef = { kind: 'company', key: 'mailer.test' };
    const homepage: CandidateSource = {
      kind: 'capture',
      captureId: 'c-1',
      url: 'https://mailer.test/',
      origin: 'page',
      excerpt: null,
    };
    const wikidata: CandidateSource = {
      kind: 'private',
      url: 'https://www.wikidata.org/w/api.php',
      sha256: 'e'.repeat(64),
      fetchedAt: '2026-11-04T20:27:41.000Z',
      origin: 'file',
      excerpt: null,
    };
    const writes = decide(
      input({
        candidates: [
          passing(named(mailer, 'Mailer'), homepage),
          passing(named(mailer, 'mailer'), wikidata),
        ],
        ownSiteNames: new Set([ownSiteName(mailer, 'Mailer')]),
      }),
    );

    expect(writes.inserts).toEqual([
      { finding: named(mailer, 'Mailer'), sources: [homepage, wikidata] },
    ]);
  });

  // Buildrunner's company had "Buildrunner" and "Buildrunner Software Inc",
  // both live after the status migration. Fails if someone leaves the
  // losing name live beside the winner.
  it('deletes a live research name that lost, and keeps it as an alias', () => {
    const writes = decide(
      input({
        candidates: [
          passing(named(COMPANY, 'Buildrunner'), model(HOME, 'c-home')),
          passing(
            named(COMPANY, 'Buildrunner Software Inc'),
            model(HOME, 'c-home'),
          ),
          passing(named(COMPANY, 'Buildrunner'), model(PRICING, 'c-2')),
        ],
        current: [
          current(named(COMPANY, 'Buildrunner'), { id: OTHER_ID }),
          current(named(COMPANY, 'Buildrunner Software Inc')),
        ],
        ownSiteNames: new Set([
          ownSiteName(COMPANY, 'Buildrunner'),
          ownSiteName(COMPANY, 'Buildrunner Software Inc'),
        ]),
      }),
    );

    expect(writes.moves).toEqual([{ factId: FACT_ID, to: 'deleted' }]);
    expect(writes.inserts.map(({ finding }) => finding)).toEqual([
      alias(COMPANY, 'Buildrunner Software Inc'),
    ]);
  });

  // Dockyard had "Dockyard GitHub Actions Runners" and "... runners". Fails if
  // someone lets the competitor page's spelling beat the competitor's own
  // homepage.
  it("spells a competitor's name as its own homepage does", () => {
    const writes = decide(
      input({
        candidates: [
          passing(
            named(DOCKYARD, 'Dockyard GitHub Actions runners'),
            model(PRICING, 'c-2'),
          ),
          passing(
            named(DOCKYARD, 'Dockyard GitHub Actions runners'),
            model(DOCS, 'c-3'),
          ),
          passing(
            named(DOCKYARD, 'Dockyard GitHub Actions Runners'),
            model(HOME, 'c-home'),
          ),
        ],
        ownSiteNames: new Set([
          ownSiteName(DOCKYARD, 'Dockyard GitHub Actions Runners'),
        ]),
      }),
    );

    expect(writes.inserts.map(({ finding }) => finding)).toEqual([
      named(DOCKYARD, 'Dockyard GitHub Actions Runners'),
    ]);
  });

  // Fails if someone lets research's name replace the one a person set.
  it("keeps a person's name and makes research's names aliases", () => {
    const writes = decide(
      input({
        candidates: [
          passing(
            named(PRODUCT, 'Managed runners for GitHub Actions'),
            model(HOME, 'c-home'),
          ),
        ],
        current: [
          current(named(PRODUCT, 'Buildrunner'), {
            statusChangedBy: PERSON,
            evidence: [],
          }),
        ],
        ownSiteNames: new Set([
          ownSiteName(PRODUCT, 'Managed runners for GitHub Actions'),
        ]),
      }),
    );

    expect(writes.moves).toEqual([]);
    expect(writes.inserts.map(({ finding }) => finding)).toEqual([
      alias(PRODUCT, 'Managed runners for GitHub Actions'),
    ]);
  });
});

describe('decide: names a person or a re-read changed', () => {
  // Greptile on #528: an Admin edited Buildrunner's product name, which
  // deleted research's "Managed runners". Fails if someone lets the next run
  // bring the deleted name back as an alias.
  it('never brings back a name a person deleted, not even as an alias', () => {
    const writes = decide(
      input({
        candidates: [
          passing(named(PRODUCT, 'Managed runners'), model(PRICING, 'c-2')),
        ],
        current: [
          current(named(PRODUCT, 'Buildrunner'), {
            statusChangedBy: PERSON,
            evidence: [],
          }),
          current(named(PRODUCT, 'Managed runners'), {
            id: OTHER_ID,
            status: 'deleted',
            statusChangedBy: PERSON,
          }),
        ],
      }),
    );

    expect(writes).toMatchObject(NOTHING);
  });

  // Greptile on #528: the pricing page no longer says "Managed runners"
  // and the docs now say "Buildrunner Managed Runners". Fails if someone lets
  // the old name win while it is being deleted: the product would be left
  // with only an alias.
  it('names the product with what this run found when its old name is no longer stated', () => {
    const writes = decide(
      input({
        candidates: [
          passing(
            named(PRODUCT, 'Buildrunner Managed Runners'),
            model(DOCS, 'c-3'),
          ),
        ],
        current: [current(named(PRODUCT, 'Managed runners'))],
        checked: new Set([modelChecked(PRICING, 'product:name')]),
      }),
    );

    expect(writes.moves).toEqual([{ factId: FACT_ID, to: 'deleted' }]);
    expect(writes.inserts.map(({ finding }) => finding)).toEqual([
      named(PRODUCT, 'Buildrunner Managed Runners'),
    ]);
  });
});

describe('decide: repeats across pages', () => {
  // A claim's value carries the page it was read on, so one sentence on
  // several of Buildrunner's pages was one claim per page. Fails if someone
  // keys a claim's value by its page again.
  it('writes a claim stated on several pages once, with every page as a source', () => {
    const claim: EntityRef = {
      kind: 'claim',
      key: '3-000-free-minutes-per-month',
    };
    const onPage = (url: string): Finding => ({
      entity: claim,
      attribute: 'claim_text',
      value: { text: '3,000 free minutes per month', url },
      link: null,
    });
    const writes = decide(
      input({
        candidates: [
          passing(onPage(HOME), model(HOME, 'c-home')),
          passing(onPage(PRICING), model(PRICING, 'c-2')),
          passing(onPage(DOCS), model(DOCS, 'c-3')),
        ],
      }),
    );

    expect(writes.inserts).toEqual([
      {
        finding: onPage(HOME),
        sources: [
          model(HOME, 'c-home'),
          model(PRICING, 'c-2'),
          model(DOCS, 'c-3'),
        ],
      },
    ]);
  });
});

describe('decide: a page several products or jobs share', () => {
  // Fails if someone checks a shared page for every fact on it: a refresh
  // that kept one product's stored jobs and asked the other's jobs again
  // over the same docs index deleted the kept product's jobs, their links
  // and its importance as unstated.
  it("deletes only the asked product's unstated jobs", () => {
    const index = 'https://docs.buildrunner.test/llms.txt';
    const kept: EntityRef = { kind: 'product', key: 'buildrunner' };
    const asked: EntityRef = { kind: 'product', key: 'sticky-disks' };
    const job = (key: string, product: EntityRef, id: string) => {
      const capability: EntityRef = { kind: 'capability', key };
      const on = { evidence: [evidenceFrom(index, 'c-index')] };
      return [
        current(
          {
            entity: capability,
            attribute: 'job',
            value: { text: key },
            link: null,
          },
          { id: `${id}1`, ...on },
        ),
        current(
          {
            entity: capability,
            attribute: 'belongs_to',
            value: {},
            link: product,
          },
          { id: `${id}2`, ...on },
        ),
      ];
    };
    const facts = [
      ...job('run-ci-jobs', kept, 'kept-'),
      current(
        {
          entity: kept,
          attribute: 'importance',
          value: { level: 4 },
          link: null,
        },
        { id: 'kept-3', evidence: [evidenceFrom(index, 'c-index')] },
      ),
      ...job('cache-docker-layers', asked, 'asked-'),
    ];

    const writes = decide(
      input({
        current: facts,
        checked: new Set(
          (
            [
              'capability:job',
              'capability:belongs_to',
              'capability:importance',
              'product:importance',
            ] as const
          ).map((held) => modelCheckedFor(index, held, asked)),
        ),
      }),
    );

    expect(writes.moves).toEqual([
      { factId: 'asked-1', to: 'deleted' },
      { factId: 'asked-2', to: 'deleted' },
    ]);
  });
});

describe("decide: a research fact stands only while today's research would produce it", () => {
  const BLOG = 'https://www.buildrunner.test/blog/cache';
  const exaPlan = current(PRO_PLAN, {
    evidence: [
      {
        ...evidenceFrom(PRICING, 'c-old'),
        origin: 'research',
        provider: 'exa',
        confidence: 'high',
      },
    ],
  });
  // A claim the pre-2026-11-08 per-page question read on a blog page no job
  // cites: no question reads that page any more.
  const blogClaim = current(
    {
      entity: { kind: 'claim', key: 'fast-builds' },
      attribute: 'claim_text',
      value: { text: 'Fast builds', url: BLOG },
      link: null,
    },
    { evidence: [evidenceFrom(BLOG, 'c-blog')] },
  );
  const npmLanguage = current(
    {
      entity: { kind: 'sdk', key: 'npm:buildrunner' },
      attribute: 'language',
      value: { language: 'javascript' },
      link: null,
    },
    {
      evidence: [
        {
          ...evidenceFrom('https://registry.npmjs.org/buildrunner', 'c-npm'),
          origin: 'registry',
        },
      ],
    },
  );
  const deleted: Expected = {
    inserts: [],
    moves: [{ factId: FACT_ID, to: 'deleted' }],
  };

  it.each<{ name: string; input: DecideInput; expected: Expected }>([
    {
      // Fails if someone lets a provider's fact stand when its kind's
      // question is no longer asked (our own pages hold plans now): it could
      // never be checked again.
      name: "a provider's fact whose question a full run no longer asks is deleted",
      input: input({ current: [exaPlan], reads: new Set() }),
      expected: deleted,
    },
    {
      // Fails if someone deletes what a provider that was asked but failed
      // stated: a provider that failed deletes nothing.
      name: "a provider's fact whose question was asked but not answered stands",
      input: input({
        current: [exaPlan],
        reads: new Set([readsProvider('exa', 'plan:name')]),
      }),
      expected: NOTHING,
    },
    {
      // Fails if someone keeps a model's fact on a page no question reads:
      // Buildrunner's blog-page claims stood for good after 2026-11-08.
      name: "a model's fact on a page no question reads any more is deleted",
      input: input({
        current: [blogClaim],
        reads: new Set([
          readsPage(HOME, 'claim:claim_text'),
          // The weekly run read the page again, for its code readers.
          readsDocument(BLOG),
        ]),
      }),
      expected: deleted,
    },
    {
      // Fails if someone deletes a fact whose page this run couldn't read.
      name: "a model's fact on a page this run couldn't read stands",
      input: input({
        current: [blogClaim],
        reads: new Set([readsDocument(BLOG), unread(BLOG)]),
      }),
      expected: NOTHING,
    },
    {
      // Fails if someone deletes facts a question that could not run (its
      // profile question was dropped) would have read.
      name: "a model's fact whose question could not run stands",
      input: input({
        current: [blogClaim],
        reads: new Set([unreached('claim:claim_text')]),
      }),
      expected: NOTHING,
    },
    {
      // Fails if someone retires sources on a run that reads only some
      // (a connection, change or known-good run).
      name: 'a run that is not full retires no source',
      input: input({ current: [blogClaim, exaPlan], reads: null }),
      expected: NOTHING,
    },
    {
      // Fails if someone keeps a registry's fact once no run asks for that
      // registry document.
      name: "a code reader's fact whose document a full run no longer asks for is deleted",
      input: input({ current: [npmLanguage], reads: new Set() }),
      expected: deleted,
    },
    {
      // Fails if someone ignores today's checks for a stored fact: a package
      // that no longer links back keeps its language.
      name: "a live fact that fails today's checks is deleted",
      input: input({
        current: [npmLanguage],
        reads: new Set([
          readsDocument('https://registry.npmjs.org/buildrunner'),
        ]),
        failing: new Set([FACT_ID]),
      }),
      expected: deleted,
    },
  ])('$name', ({ input: given, expected }) => {
    expect(decide(given)).toMatchObject(expected);
  });
});

describe("decide: the understanding's situations and job links", () => {
  // Mailer's email-sending line as the understanding writes it (LLD §7).
  const LLMS = 'https://mailer.test/llms.txt';
  const JOB: EntityRef = {
    kind: 'capability',
    key: 'transactional-email/send-an-email',
  };
  const SDK: EntityRef = { kind: 'sdk', key: 'npm:mailer' };
  const SITUATION: EntityRef = {
    kind: 'situation',
    key: 'transactional-email/an-application-sends-its-email-through-a-provider-the-team-wants-to-leave',
  };
  const link = (
    attribute: 'done_on' | 'serves',
    target: EntityRef,
  ): Finding => ({ entity: JOB, attribute, value: {}, link: target });
  const job: Finding = {
    entity: JOB,
    attribute: 'job',
    value: { text: 'send an email' },
    link: null,
  };
  const situation = (text: string): Finding => ({
    entity: SITUATION,
    attribute: 'situation',
    value: { text, wants: 'the application sending through a new provider' },
    link: null,
  });

  // Fails if someone writes a job's link to a surface the verifier rejected,
  // or to a situation nothing describes.
  it.each<{ name: string; withSituation: boolean; links: string[] }>([
    {
      name: 'drops done_on to a rejected surface and serves to an undescribed situation',
      withSituation: false,
      links: [],
    },
    {
      name: 'keeps serves when the situation is described',
      withSituation: true,
      links: ['serves'],
    },
  ])('$name', ({ withSituation, links }) => {
    const writes = decide(
      input({
        candidates: [
          passing(job, model(LLMS, 'c-1')),
          passing(link('done_on', SDK), model(LLMS, 'c-1')),
          passing(link('serves', SITUATION), model(LLMS, 'c-1')),
          {
            candidate: {
              entity: SDK,
              attribute: 'registry_package',
              value: { registry: 'npm', name: 'mailer' },
              link: null,
              source: model(LLMS, 'c-1'),
            },
            rejection: 'no_link_back',
          },
          ...(withSituation
            ? [
                passing(
                  situation(
                    'an application sends its email through a provider the team wants to leave',
                  ),
                  model(LLMS, 'c-1'),
                ),
              ]
            : []),
        ],
      }),
    );
    expect(
      writes.inserts
        .map(({ finding }) => finding.attribute)
        .filter(
          (attribute) => attribute === 'done_on' || attribute === 'serves',
        ),
    ).toEqual(links);
  });

  // Fails if someone takes situations out of the one-statement rule: a
  // reworded situation would replace the stored sentence each run instead of
  // adding a source to it (LLD §8, R4).
  it('keeps the stored sentence of a reworded situation and adds the page', () => {
    const stored = situation(
      'an application sends its email through a provider the team wants to leave',
    );
    const writes = decide(
      input({
        candidates: [
          passing(
            situation(
              'the team wants to move its app off its current email provider',
            ),
            model(LLMS, 'c-2'),
          ),
        ],
        current: [current(stored, { evidence: [evidenceFrom(LLMS, 'c-1')] })],
        checked: new Set([modelChecked(LLMS, 'situation:situation')]),
      }),
    );
    expect(writes.inserts).toEqual([]);
    expect(writes.moves).toEqual([]);
    expect(writes.evidence).toEqual([
      { factId: FACT_ID, source: model(LLMS, 'c-2') },
    ]);
  });
});

describe("decide: outside research's scope", () => {
  // Buildrunner's lines as its site names them (outside research LLD §2):
  // the runners and [code]forge, each asked its own alternatives question.
  const RUNNERS: EntityRef = { kind: 'product', key: 'buildrunner-runners' };
  const CODEFORGE: EntityRef = { kind: 'product', key: 'codeforge' };
  const DEVIN: EntityRef = { kind: 'competitor', key: 'devin.test' };
  const research: CurrentEvidence = {
    ...evidenceFrom(
      'https://www.buildrunner.test/compare/dockyard',
      'c-compare',
    ),
    origin: 'research',
    provider: 'parallel',
    confidence: 'high',
  };
  const fact = (
    id: string,
    entity: EntityRef,
    attribute: CurrentFact['attribute'],
    value: CurrentFact['value'],
    link: EntityRef | null,
  ): CurrentFact => ({
    id,
    entity,
    attribute,
    value,
    link,
    status: 'live',
    statusChangedBy: null,
    evidence: [research],
  });
  const answered = (line: EntityRef) =>
    (
      [
        'competitor:name',
        'competitor:alias',
        'competitor:competes_with',
      ] as const
    ).map((held) => researchCheckedFor('parallel', held, line));
  const put = (line: EntityRef) =>
    (
      [
        'competitor:name',
        'competitor:alias',
        'competitor:competes_with',
      ] as const
    ).map((held) => readsProviderFor('parallel', held, line));

  // Fails if someone makes a line's answer check every line's
  // alternatives: [code]forge's question failed, so Devin stands.
  it("deletes only the answered line's unstated alternatives", () => {
    const dockyardName = fact(
      FACT_ID,
      DOCKYARD,
      'name',
      { text: 'Dockyard' },
      null,
    );
    const dockyardLink = fact(
      OTHER_ID,
      DOCKYARD,
      'competes_with',
      { why: 'Faster runners.' },
      RUNNERS,
    );
    const devinName = fact(
      `${FACT_ID.slice(0, -2)}21`,
      DEVIN,
      'name',
      { text: 'Devin' },
      null,
    );
    const devinLink = fact(
      `${FACT_ID.slice(0, -2)}22`,
      DEVIN,
      'competes_with',
      { why: 'Coding agents.' },
      CODEFORGE,
    );
    const writes = decide(
      input({
        current: [dockyardName, dockyardLink, devinName, devinLink],
        checked: new Set(answered(RUNNERS)),
        reads: new Set([...put(RUNNERS), ...put(CODEFORGE)]),
      }),
    );
    expect(writes.moves).toEqual(
      expect.arrayContaining([
        { factId: dockyardName.id, to: 'deleted' },
        { factId: dockyardLink.id, to: 'deleted' },
      ]),
    );
    expect(writes.moves).toHaveLength(2);
  });

  // Fails if someone lets one line's answer check a competitor's name: the
  // runners answered without Dockyard, [code]forge failed, and Dockyard's link to
  // [code]forge stands, so its name must too (LLD §10.4).
  it("keeps a competitor's name while a link whose line failed stands", () => {
    const name = fact(FACT_ID, DOCKYARD, 'name', { text: 'Dockyard' }, null);
    const toRunners = fact(
      OTHER_ID,
      DOCKYARD,
      'competes_with',
      { why: 'Faster runners.' },
      RUNNERS,
    );
    const toCodeforge = fact(
      `${FACT_ID.slice(0, -2)}23`,
      DOCKYARD,
      'competes_with',
      { why: 'Builds.' },
      CODEFORGE,
    );
    const writes = decide(
      input({
        current: [name, toRunners, toCodeforge],
        checked: new Set(answered(RUNNERS)),
        reads: new Set([...put(RUNNERS), ...put(CODEFORGE)]),
      }),
    );
    expect(writes.moves).toEqual([{ factId: toRunners.id, to: 'deleted' }]);
  });

  // Fails if someone leaves the reads keys unrenamed after resolve: a line
  // the run named afresh and resolve matched to the stored one would have
  // its stored alternatives retired as no longer asked.
  it("names a resolved line's reads keys as the stored line", () => {
    const fresh: EntityRef = { kind: 'product', key: 'runners' };
    expect(
      resolvedReads(
        [
          readsProviderFor('parallel', 'competitor:name', fresh),
          readsPage(HOME, 'plan:name'),
        ],
        new Map([['product:runners', RUNNERS]]),
      ),
    ).toEqual([
      readsProviderFor('parallel', 'competitor:name', RUNNERS),
      readsPage(HOME, 'plan:name'),
    ]);
  });
});

describe('decide: what an attempt reported', () => {
  // Mailer's "send an email" on its API, as an earlier attempt found it
  // (explore-attempts LLD D8, edge case "Mailer renames POST /emails").
  const SEND: EntityRef = {
    kind: 'capability',
    key: 'transactional-email/send-an-email',
  };
  const API: EntityRef = { kind: 'api', key: 'api.mailer.test' };
  const OPERATION: Finding = {
    entity: SEND,
    attribute: 'operation',
    value: { op: 'POST /emails' },
    link: API,
  };
  const scope = {
    kind: 'job' as const,
    productKey: 'transactional-email',
    capabilityKey: 'transactional-email/send-an-email',
    surface: 'api' as const,
  };
  const fromAttempt: CurrentEvidence = {
    ...evidenceFrom(PRICING, 'unused'),
    origin: 'attempt',
    url: null,
    captureId: null,
    attemptId: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e31',
    attemptScope: scope,
  };
  const deleted: Expected = {
    inserts: [],
    moves: [{ factId: FACT_ID, to: 'deleted' }],
  };

  it.each<{ name: string; input: DecideInput; expected: Expected }>([
    {
      // Fails if someone drops the attempt branch: an operation only an
      // attempt found would stand for ever after the product changed it.
      name: 'a value only an attempt reported goes when a later attempt of its scope does not state it',
      input: input({
        current: [current(OPERATION, { evidence: [fromAttempt] })],
        checked: new Set([attemptChecked(scope)]),
      }),
      expected: deleted,
    },
    {
      // Fails if someone lets an attempt delete what the public pages state.
      name: 'a value a public page also states stands',
      input: input({
        current: [
          current(OPERATION, {
            evidence: [fromAttempt, evidenceFrom(DOCS, 'c-docs')],
          }),
        ],
        checked: new Set([attemptChecked(scope)]),
      }),
      expected: NOTHING,
    },
    {
      // A stopped attempt puts no key in checked. Fails if someone lets an
      // attempt that never had the chance to see the value retire it.
      name: 'an attempt that checked nothing deletes nothing',
      input: input({
        current: [current(OPERATION, { evidence: [fromAttempt] })],
      }),
      expected: NOTHING,
    },
    {
      // Fails if someone checks attempts by kind or job alone: the web app's
      // attempt says nothing about the API's operation.
      name: "another surface's attempt does not check this one's value",
      input: input({
        current: [current(OPERATION, { evidence: [fromAttempt] })],
        checked: new Set([attemptChecked({ ...scope, surface: 'web_app' })]),
      }),
      expected: NOTHING,
    },
  ])('$name', ({ input: given, expected }) => {
    expect(decide(given)).toMatchObject(expected);
  });
});

// Buildrunner at checkpoint 5 (2026-11-21): thirteen of its jobs ([code]forge,
// Proof, Testpods) were filed on a line's docs page, such as
// docs.buildrunner.test/codeforge/why.md. Fails if someone lets research write
// a job's done_on to documentation (the new job), keep one it wrote (the
// stored one), or delete a person's: the workflows and asks built on such a
// link ask an agent to do a job on a docs page.
describe('decide: no job is done on documentation', () => {
  const job: EntityRef = {
    kind: 'capability',
    key: 'codeforge/send-a-task-to-an-agent',
  };
  const whyPage: EntityRef = {
    kind: 'docs',
    key: 'docs.buildrunner.test/codeforge/why.md',
  };
  const doneOnDocs: Finding = {
    entity: job,
    attribute: 'done_on',
    value: {},
    link: whyPage,
  };

  it('deletes research’s link to a docs page, keeps a person’s, and writes none', () => {
    // The docs page is described, as research stores it, so only the rule
    // keeps a new link to it from being written.
    const host: Finding = {
      entity: whyPage,
      attribute: 'host',
      value: { host: 'docs.buildrunner.test', path: '/codeforge/why.md' },
      link: null,
    };
    const newJob: Finding = {
      ...doneOnDocs,
      entity: { ...job, key: 'codeforge/run-tests-before-opening-a-pr' },
    };
    const writes = decide(
      input({
        candidates: [
          passing(doneOnDocs, model(DOCS, 'c-1')),
          passing(newJob, model(DOCS, 'c-1')),
        ],
        current: [
          current(doneOnDocs),
          current(
            { ...doneOnDocs, entity: { ...job, key: 'codeforge/run-tests' } },
            { id: OTHER_ID, statusChangedBy: PERSON },
          ),
          current(host, { id: '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e13' }),
        ],
      }),
    );
    expect(writes.inserts).toEqual([]);
    expect(writes.moves).toEqual([{ factId: FACT_ID, to: 'deleted' }]);
  });
});

// JobBoard at checkpoint 5 (2026-11-21): a second sign-up surface keyed on
// its getting-started docs, jobboard.test/docs/getting-started, beside
// jobboard.test/api/members, gave it two getting-started workflows and two
// asks. Fails if someone lets research write a sign-up surface on a docs
// address, keep one it wrote, or delete a person's, or treats the real
// sign-up surface as documentation.
describe('decide: a docs page is never a sign-up surface', () => {
  const docsSignUp: EntityRef = {
    kind: 'sign_up',
    key: 'jobboard.test/docs/getting-started',
  };
  const apiSignUp: EntityRef = {
    kind: 'sign_up',
    key: 'jobboard.test/api/members',
  };
  const url = (entity: EntityRef, href: string): Finding => ({
    entity,
    attribute: 'sign_up_url',
    value: { url: href },
    link: null,
  });

  it('writes and keeps no research sign-up surface on documentation, and leaves the real one and a person’s', () => {
    const onDocs = url(
      docsSignUp,
      'https://jobboard.test/docs/getting-started',
    );
    const onApi = url(apiSignUp, 'https://jobboard.test/api/members');
    const onDocsHost = url(
      { kind: 'sign_up', key: 'docs.jobboard.test/start' },
      'https://docs.jobboard.test/start',
    );
    const writes = decide(
      input({
        candidates: [
          passing(onDocs, model(DOCS, 'c-1')),
          passing(onDocsHost, model(DOCS, 'c-1')),
          passing(onApi, model(DOCS, 'c-1')),
        ],
        current: [
          current(onDocs),
          current(
            url(
              { kind: 'sign_up', key: 'jobboard.test/docs/join' },
              'https://jobboard.test/docs/join',
            ),
            { id: OTHER_ID, statusChangedBy: PERSON },
          ),
        ],
      }),
    );
    expect(writes.inserts.map(({ finding }) => finding.entity)).toEqual([
      apiSignUp,
    ]);
    expect(writes.moves).toEqual([{ factId: FACT_ID, to: 'deleted' }]);
  });
});
