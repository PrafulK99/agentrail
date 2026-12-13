import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  sourceUrl,
  type Candidate,
  type CandidateSource,
  type CurrentFact,
} from '../../../src/modules/brand-vaults/research/candidate.js';
import {
  jobListerCandidates,
  lowerCaseIds,
  namesCompany,
  numberedSources,
  productSection,
  profileCandidates,
  sectionFile,
  siteReaderCandidates,
  stepsCandidates,
  withOwnPackageOwners,
  withStepSurfaces,
  type ListSource,
} from '../../../src/modules/brand-vaults/research/lists.js';
import {
  applyResolution,
  bothPasses,
  linePrefixes,
  readResolveAnswer,
  resolveByCode,
} from '../../../src/modules/brand-vaults/research/resolve.js';
import {
  PROFILE_ANSWER_SCHEMA,
  type ProfileAnswer,
} from '../../../src/prompts/brand-vaults/profile.js';
import {
  pageTextOf,
  resolvedQuestion,
  storedProductsOf,
} from '../../../src/modules/brand-vaults/research/research-service.js';
import type { JobListerAnswer } from '../../../src/prompts/brand-vaults/job-lister.js';
import { siteReaderAnswerSchema } from '../../../src/prompts/brand-vaults/site-reader.js';
import { RESOLVE_ANSWER_SCHEMA } from '../../../src/prompts/brand-vaults/resolve.js';

/**
 * The research-models test's captures and answers (2026-11-08,
 * `outputs/lab/research-models`): Buildrunner's profile documents as the
 * profile question read them (homepage, pricing page, docs llms.txt and
 * sitemap, captured that day), and the answers GPT-6 Luna and Claude Sonnet
 * 5.5 gave to them; parcelbox-com.test's client-rendered homepage and Swedish
 * sitemap as that question quoted them, and GPT-6 Luna's answer; Dbcloud's llms.txt; GPT-6 Luna's resolve answer for
 * parcelbox.test, its id field renamed from `new` to `new_id` (the prompt's
 * one change after that test). The decision F test's Buildrunner docs pages
 * (Firecrawl, 2026-11-07) and the eight checks GPT-6 Luna wrote on them
 * (decision F handoff, section 6).
 */
function fixture(name: string): string {
  return readFileSync(
    new URL(`../../fixtures/brand-vaults/${name}`, import.meta.url),
    'utf8',
  );
}

const buildrunner = { name: 'Buildrunner', domain: 'buildrunner.test' };

function capture(url: string): CandidateSource {
  return {
    kind: 'capture',
    captureId: url,
    url,
    origin: 'model',
    excerpt: null,
  };
}

/** The profile documents as the question quoted them, one source each. */
function profileSources(
  file = 'buildrunner-profile-documents.txt',
): ListSource[] {
  const text = fixture(file);
  return [
    ...text.matchAll(
      /<document source="([^"]+)" kind="([^"]+)">\n([\s\S]*?)\n<\/document>/gu,
    ),
  ].map(([, url = '', label = '', body = '']) => ({
    url,
    finalUrl: url,
    label,
    text: body,
    source: capture(url),
  }));
}

/**
 * A lab answer read by today's schema. The lab's profile prompt had no
 * plan limits, free flag, claims or competitor domain (added for R11 and
 * the competitor key): they are filled empty.
 */
function labProfile(name: string): ProfileAnswer {
  const raw = JSON.parse(fixture(name)) as {
    company: ProfileAnswer['company'];
    products: ProfileAnswer['products'];
    plans: Omit<ProfileAnswer['plans'][number], 'free' | 'limits'>[];
    competitors: Omit<ProfileAnswer['competitors'][number], 'domain'>[];
  };
  return PROFILE_ANSWER_SCHEMA.parse({
    company: raw.company,
    products: raw.products,
    plans: raw.plans.map((plan) => ({ ...plan, free: false, limits: [] })),
    claims: [],
    competitors: raw.competitors.map((competitor) => ({
      ...competitor,
      domain: null,
    })),
  });
}

describe('profileCandidates', () => {
  it('never keeps the company as a product (R2)', () => {
    // GPT-6 Luna listed "Buildrunner" itself as Buildrunner's first product.
    // Fails if someone drops the company-name rule: the company becomes the
    // top product, and every job lands on it.
    const { candidates, products } = profileCandidates({
      answer: labProfile('buildrunner-profile-luna.json'),
      sources: profileSources(),
      company: buildrunner,
    });
    expect(products.map(({ key }) => key)).not.toContain('buildrunner');
    expect(
      candidates.some(
        ({ entity }) =>
          entity.kind === 'product' && entity.key === 'buildrunner',
      ),
    ).toBe(false);
    expect(products.map(({ name }) => name)).toEqual([
      'Testpods',
      '[code]forge',
      'Proof',
    ]);
  });

  it("keeps a company's one line as one product under the site's name (R2)", () => {
    // GPT-6 Luna's answer for parcelbox-com.test lists one product, "Parcelbox",
    // the company's own name. Fails if someone drops it with the company
    // rule: the vault then has no product, so no jobs, topics or scenarios
    // (parcelbox.test, local chain 2026-11-08).
    const { candidates, products } = profileCandidates({
      answer: labProfile('parcelbox-profile-luna.json'),
      sources: profileSources('parcelbox-profile-documents.txt'),
      company: { name: 'Parcelbox', domain: 'parcelbox-com.test' },
    });
    expect(products.map(({ key, name }) => [key, name])).toEqual([
      ['parcelbox', 'Parcelbox'],
    ]);
    expect(
      candidates.filter(
        ({ entity, attribute }) =>
          entity.kind === 'product' && attribute === 'name',
      ),
    ).toHaveLength(1);
  });

  it('never takes a docs page as the address of a surface a step is taken on', () => {
    // Claude Sonnet 5.5's profile answer for parcelbox.test (local chain,
    // 2026-11-09) on its homepage as captured that day: the CLI and the two
    // SDKs at their reference pages (`parcelbox.test/docs/cli.md`). Fails if
    // someone stores those as the surfaces' hosts again: a step is never
    // taken on a docs page, and generation drafted from them in vain.
    const { candidates } = profileCandidates({
      answer: labProfile('parcelboxsh-profile-sonnet.json'),
      sources: profileSources('parcelboxsh-profile-documents.txt'),
      company: { name: 'ParcelBox', domain: 'parcelbox.test' },
    });
    const hosts = candidates
      .filter(({ attribute }) => attribute === 'host')
      .map(({ entity, value }) => [entity.kind, value]);
    expect(hosts).toContainEqual(['api', { host: 'api.parcelbox.test' }]);
    expect(hosts.filter(([kind]) => kind === 'cli' || kind === 'sdk')).toEqual(
      [],
    );
  });

  it("keeps the site's name as the name and the legal name as an alias (R7)", () => {
    // Claude Sonnet 5.5's answer, with its name and alias swapped, as the
    // old company-name question took the footer's legal name. Fails if
    // someone lets the answer's order decide.
    const answer = labProfile('buildrunner-profile-sonnet.json');
    const swapped = {
      ...answer,
      company: {
        ...answer.company,
        name: 'Buildrunner Software Inc',
        aliases: ['Buildrunner'],
      },
    };
    const company = profileCandidates({
      answer: swapped,
      sources: profileSources(),
      company: buildrunner,
    }).candidates.filter(({ entity }) => entity.kind === 'company');
    expect(company.map(({ attribute, value }) => [attribute, value])).toEqual([
      ['alias', { text: 'Buildrunner Software Inc', scope: 'product' }],
      ['name', { text: 'Buildrunner' }],
    ]);
  });
});

describe('product sections', () => {
  const dbcloud = { name: 'Dbcloud', domain: 'dbcloud.example' };
  const products = [
    { key: 'dbcloud-auth', name: 'Dbcloud Auth', line: null, surfaces: [] },
    {
      key: 'dbcloud-database',
      name: 'Dbcloud Database',
      line: null,
      surfaces: [],
    },
  ];

  it("finds a product listed as one page of its own (Dbcloud's auth.md)", () => {
    // Fails if someone stops picking the section file: the jobs question
    // reads only the index line for Dbcloud Auth, not the page its own
    // links are on.
    const section = productSection({
      product: products[0] ?? products[1]!,
      products,
      company: dbcloud,
      index: fixture('dbcloud-llms.txt'),
    });
    expect(
      sectionFile({ section, product: products[0]!, company: dbcloud }),
    ).toBe('https://dbcloud.example/docs/guides/auth.md');
  });
});

describe('siteReaderCandidates', () => {
  // Buildrunner's captured profile documents (homepage d1, pricing d2, docs
  // llms.txt d3, sitemap d4) and answer rows from the site reader's own
  // Buildrunner example, whose quotes are on these pages.
  const sources = numberedSources(profileSources());
  const products = [
    ['buildrunner-runners', 'Buildrunner runners'],
    ['codeforge', '[code]forge'],
    ['proof', 'Proof'],
  ].map(([key = '', name = '']) => ({ key, name, line: null, surfaces: [] }));
  const runnersQueue = {
    document: 'd1',
    quote:
      'We work hard so you never have to see "Waiting for a runner to pick up this job" again.',
    line: 'Buildrunner runners',
    situation: 'CI jobs sit in a queue waiting for a runner before they start',
    wants: 'jobs that start as soon as they are triggered',
  };
  const laptop = {
    document: 'D3',
    quote:
      'You handed the task to an agent. Why does it stop when you close your laptop?',
    line: '[code]forge',
    situation:
      'a coding agent stops working on its task when the laptop it runs on is closed',
    wants: 'an agent that keeps working with the laptop closed',
  };
  const read = (situations: readonly Record<string, string>[]) =>
    siteReaderCandidates({
      answer: siteReaderAnswerSchema(
        products.map(({ name }) => name),
        sources.map(({ id }) => id),
      ).parse(lowerCaseIds({ categories: [], audiences: [], situations })),
      sources,
      products,
      names: new Set(['buildrunner']),
    });
  const situationsOf = (result: ReturnType<typeof read>) =>
    result.candidates
      .filter(({ attribute }) => attribute === 'situation')
      .map(({ entity, source }) => [entity.key, sourceUrl(source)]);

  it.each([
    {
      // Fails if someone stops dropping a row whose quote is not in the
      // document it names: the homepage's sentence cited as the pricing page.
      rule: 'drops a row whose quote is not in its document',
      rows: [{ ...runnersQueue, document: 'd2' }],
      kept: [],
      dropped: 1,
    },
    {
      // Fails if someone maps a document id to the wrong page, or compares
      // ids case-sensitively: the model wrote `D3` for the docs index.
      rule: 'maps each id, in any case, to its own page',
      rows: [runnersQueue, laptop],
      kept: [
        [
          'buildrunner-runners/ci-jobs-sit-in-a-queue-waiting-for-a-runner-before-they-start',
          'https://www.buildrunner.test/',
        ],
        [
          'codeforge/a-coding-agent-stops-working-on-its-task-when-the-laptop-it-runs-on-is-closed',
          'https://docs.buildrunner.test/llms.txt',
        ],
      ],
      dropped: 0,
    },
  ])('$rule', ({ rows, kept, dropped }) => {
    const result = read(rows);
    expect(situationsOf(result)).toEqual(kept);
    expect(result.dropped.quote_not_found).toBe(dropped);
  });

  it("leaves out a situation that uses the company's name, and asks again", () => {
    // Fails if someone keeps a situation that names the company (it is
    // later written as a question by someone who never heard of it), or
    // throws the rows that pass away with it (design failure case 11).
    const result = read([
      runnersQueue,
      {
        ...laptop,
        situation: 'Buildrunner agents stop when the laptop closes',
      },
    ]);
    expect(result.reasons).toHaveLength(1);
    expect(situationsOf(result)).toEqual([
      [
        'buildrunner-runners/ci-jobs-sit-in-a-queue-waiting-for-a-runner-before-they-start',
        'https://www.buildrunner.test/',
      ],
    ]);
  });
});

describe('namesCompany', () => {
  it.each([
    ['teams moving to Mailer from PostBox', ['mailer'], true],
    ["Buildrunner Software's runners are slow", ['buildrunnersoftware'], true],
    // Fails if someone matches a name inside another word: these sentences
    // were left out and asked again for nothing.
    ['emailers retried the failed webhooks', ['mailer'], false],
    ['teams that deploy every day', ['tailspin'], false],
  ])('%s → %s', (sentence, names, named) => {
    expect(namesCompany(sentence, new Set(names))).toBe(named);
  });
});

describe('jobListerCandidates', () => {
  // Mailer's captured llms.txt and rows from the job lister's own Mailer
  // example, whose quotes are on it.
  const sources = numberedSources([
    {
      url: 'https://mailer.test/llms.txt',
      finalUrl: 'https://mailer.test/llms.txt',
      label: 'docs_index',
      text: fixture('mailer-llms.txt'),
      source: capture('https://mailer.test/llms.txt'),
    },
  ]);
  const product = {
    key: 'transactional-email',
    name: 'Transactional email',
    line: null,
    surfaces: [],
  };
  const sendAnEmail = {
    document: 'd1',
    quote:
      'Send transactional email (welcome emails, password resets, receipts, notifications) via `POST https://api.mailer.test/emails` with an API key, or through an official SDK.',
    name: 'send an email',
    importance: 4 as const,
    surfaces: ['u1'],
    serves: null,
    needs_first: 'a verified sending domain',
    pages: [],
  };
  const read = (jobs: JobListerAnswer['jobs']) =>
    jobListerCandidates({
      answer: { jobs },
      sources,
      product,
      surfaces: [
        { id: 'u1', entity: { kind: 'api', key: 'api.mailer.test' } },
        { id: 'u2', entity: { kind: 'sdk', key: 'npm:mailer' } },
      ],
      situations: [],
    });

  it('keys each job under its line', () => {
    // Fails if someone builds a key without the line in front: the same
    // name on two lines would be one job.
    expect(read([sendAnEmail]).jobs.map(({ key }) => key)).toEqual([
      'transactional-email/send-an-email',
    ]);
  });

  it('keeps only the docs pages a document lists', () => {
    // Fails if someone keeps a page no document links: a guessed URL would
    // feed the steps question.
    const { jobs, dropped } = read([
      {
        ...sendAnEmail,
        pages: [
          'https://mailer.test/setup.md',
          'https://mailer.test/docs/send-with-nextjs',
        ],
      },
    ]);
    expect(jobs[0]?.pages).toEqual(['https://mailer.test/setup.md']);
    expect(dropped.page_not_listed).toBe(1);
  });

  it('reads a page an HTML document links by a relative address as its absolute page', () => {
    // Fails if someone matches a job's page against the document's text as
    // written: AcmeBot's homepage links `/docs/getting-started`, so the
    // absolute page would be dropped as unlisted, or the relative one sent
    // to capture as if it were a URL.
    const home = 'https://acmebot.test/';
    const homepage = numberedSources([
      {
        url: home,
        finalUrl: home,
        label: 'homepage',
        text: pageTextOf(fixture('acmebot-homepage.html')),
        source: capture(home),
      },
    ]);
    const { jobs, dropped } = jobListerCandidates({
      answer: {
        jobs: [
          {
            document: 'd1',
            quote: 'AcmeBot',
            name: 'answer repeated questions with a bot',
            importance: 4,
            needs_first: null,
            pages: [
              'https://acmebot.test/docs/getting-started',
              '/docs/mcp',
              'https://acmebot.test/docs/not-linked',
            ],
          },
        ],
      },
      sources: homepage,
      product: { key: 'acmebot', name: 'AcmeBot', line: null, surfaces: [] },
      surfaces: [],
      situations: [],
    });
    expect(jobs[0]?.pages).toEqual([
      'https://acmebot.test/docs/getting-started',
      'https://acmebot.test/docs/mcp',
    ]);
    expect(dropped.page_not_listed).toBe(1);
  });

  it('writes done_on only to the surfaces the job names', () => {
    // Fails if someone links a job to every surface of its line, or to a
    // surface id the question did not give.
    const doneOn = read([{ ...sendAnEmail, surfaces: ['u2', 'u9'] }])
      .candidates.filter(({ attribute }) => attribute === 'done_on')
      .map(({ link }) => link?.key);
    expect(doneOn).toEqual(['npm:mailer']);
  });

  it('merges two rows with the same key', () => {
    // Fails if someone stops merging rows whose names slug alike: the
    // record would state one job twice.
    const { jobs } = read([
      sendAnEmail,
      { ...sendAnEmail, name: 'Send an email' },
    ]);
    expect(jobs).toHaveLength(1);
  });
});

describe('resolve in two passes', () => {
  const mailer = { name: 'Mailer', domain: 'mailer.test' };
  const source = capture('https://mailer.test/llms.txt');
  const fact = (
    kind: 'product' | 'capability',
    key: string,
    attribute: 'name' | 'job',
    value: Readonly<Record<string, unknown>>,
  ): Candidate => ({
    entity: { kind, key },
    attribute,
    value,
    link: null,
    source,
  });
  const stored = (candidate: Candidate): CurrentFact => ({
    id: '019a0000-0000-7000-8000-0000000000f2',
    entity: candidate.entity,
    attribute: candidate.attribute,
    value: candidate.value,
    link: null,
    status: 'live',
    statusChangedBy: null,
    evidence: [],
  });

  it('compares a job only with stored jobs of its own line', () => {
    // Fails if someone compares jobs across lines: Grapecrux's "ask for a
    // quote" is a job of each service line, and merging them leaves one.
    const grapecrux = { name: 'Grapecrux', domain: 'grapecrux.test' };
    const found = resolveByCode({
      credentialSurfaces: [],
      candidates: [
        fact('capability', 'cloud-devops/ask-for-a-quote', 'job', {
          text: 'ask for a quote',
        }),
      ],
      current: [
        stored(
          fact('capability', 'web-app-development/ask-for-a-quote', 'job', {
            text: 'ask for a quote',
          }),
        ),
        // A job stored before jobs had lines is never compared.
        stored(
          fact('capability', 'ask-for-a-quote', 'job', {
            text: 'ask for a quote',
          }),
        ),
      ],
      company: grapecrux,
      pass: 'jobs',
    });
    expect(found).toEqual({ sameAs: [], questions: [] });
  });

  it("compares a job under its line's stored key", () => {
    // Fails if someone compares pass 2 before re-prefixing: this run's
    // "Mailer Inboxes" is the stored `mailer-inboxes`, so its "receive
    // email" is the stored job under that line.
    const candidates = [
      fact('product', 'inboxes', 'name', { text: 'Mailer Inboxes' }),
      fact('capability', 'inboxes/receive-email', 'job', {
        text: 'Receive email',
      }),
    ];
    const current = [
      stored(fact('product', 'mailer-inboxes', 'name', { text: 'Inboxes' })),
      stored(
        fact('capability', 'mailer-inboxes/receive-emails', 'job', {
          text: 'receive email',
        }),
      ),
    ];
    const lines = resolveByCode({
      credentialSurfaces: [],
      candidates,
      current,
      company: mailer,
      pass: 'lines',
    });
    const first = [
      ...lines.sameAs,
      ...linePrefixes(candidates, new Map(lines.sameAs)),
    ];
    const jobs = resolveByCode({
      credentialSurfaces: [],
      candidates: applyResolution(candidates, new Map(first)),
      current,
      company: mailer,
      pass: 'jobs',
    });
    expect(
      new Map(bothPasses(first, jobs.sameAs)).get(
        'capability:inboxes/receive-email',
      ),
    ).toEqual({
      kind: 'capability',
      key: 'mailer-inboxes/receive-emails',
    });
  });

  it('keeps the product a list question names under its resolved key', () => {
    // Fails if someone reads a question key by its first word: `job lister
    // inboxes` would lose its product and never stand on the next run.
    expect(
      resolvedQuestion(
        'job lister inboxes',
        new Map([
          ['product:inboxes', { kind: 'product', key: 'mailer-inboxes' }],
        ]),
      ),
    ).toBe('job lister mailer-inboxes');
  });
});

describe('storedProductsOf', () => {
  it('reads each stored product back with the line its name was quoted from', () => {
    // Fails if someone drops the stored line: a refresh whose profile stands
    // lists the products to the jobs question by name only, where a fresh
    // profile gives each its quoted line.
    const fact: CurrentFact = {
      id: 'product-agent-readiness',
      entity: { kind: 'product', key: 'agent-readiness' },
      attribute: 'name',
      value: { text: 'Agent Readiness' },
      link: null,
      status: 'live',
      statusChangedBy: null,
      evidence: [
        {
          origin: 'model',
          url: 'https://www.agentrail.co/pricing',
          captureId: 'c-pricing',
          privateUrl: null,
          privateSha256: null,
          simulationRunId: null,
          attemptId: null,
          attemptScope: null,
          provider: null,
          confidence: null,
          excerpt: '| Agent Readiness | Scan any site for agent readiness |',
        },
      ],
    };

    expect(storedProductsOf([fact])).toEqual([
      {
        key: 'agent-readiness',
        name: 'Agent Readiness',
        line: '| Agent Readiness | Scan any site for agent readiness |',
        surfaces: [],
      },
    ]);
  });
});

describe('readResolveAnswer', () => {
  it('renames only the names answered "same", by their ids', () => {
    // Fails if someone reads the stored id from the wrong field: parcelbox.test
    // is the company's domain, and nothing else is the company.
    const question = {
      kind: 'company' as const,
      line: null,
      stored: [
        {
          id: 'S1',
          kind: 'company',
          name: 'ParcelBox',
          source: 'https://parcelbox.test/llms.txt',
          entity: { kind: 'company' as const, key: 'parcelbox.test' },
        },
      ],
      fresh: Array.from({ length: 10 }, (_, index) => ({
        id: `N${String(index + 1)}`,
        name: `name ${String(index + 1)}`,
        source: 'https://parcelbox.test/',
        entity: { kind: 'company' as const, key: `n${String(index + 1)}` },
      })),
    };
    const answer = RESOLVE_ANSWER_SCHEMA.parse(
      JSON.parse(fixture('parcelboxsh-resolve-luna.json')),
    );
    expect(readResolveAnswer(question, answer)).toEqual([
      ['company:n1', { kind: 'company', key: 'parcelbox.test' }],
    ]);
  });
});

describe('one API on one host', () => {
  const contextDev = { name: 'context.dev', domain: 'context.dev' };
  const api = (
    key: string,
    attribute: 'base_url' | 'host' | 'api_protocol',
    value: Readonly<Record<string, unknown>>,
  ): Candidate => ({
    entity: { kind: 'api', key },
    attribute,
    value,
    link: null,
    source: capture('https://context.dev/'),
  });
  // context.dev's first fill (2026-11-09): its OpenAPI description's server
  // and the profile's host.
  const fromOpenApi = api('api.context.dev/v1', 'base_url', {
    url: 'https://api.context.dev/v1',
  });
  const fromProfile = api('api.context.dev', 'host', {
    host: 'api.context.dev',
  });
  const stored = (candidate: Candidate): CurrentFact => ({
    id: '019a0000-0000-7000-8000-0000000000f1',
    entity: candidate.entity,
    attribute: candidate.attribute,
    value: candidate.value,
    link: null,
    status: 'live',
    statusChangedBy: null,
    evidence: [],
  });

  // Fails if someone keeps the OpenAPI key and the profile's host apart:
  // context.dev's vault held two API entities for one API.
  it('keeps the host under the base URL’s key when both are new', () => {
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: [fromOpenApi, fromProfile],
        current: [],
        company: contextDev,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      ['api:api.context.dev', { kind: 'api', key: 'api.context.dev/v1' }],
    ]);
  });

  // Fails if someone renames the stored API to a fresh key: its facts and
  // links would move to a new entity on every refresh.
  it('keeps the key the vault already holds', () => {
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: [fromOpenApi, fromProfile],
        current: [stored(fromProfile)],
        company: contextDev,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      ['api:api.context.dev/v1', { kind: 'api', key: 'api.context.dev' }],
    ]);
  });

  // Fails if someone keeps keys apart for stating a base URL at all: after
  // the first merge the stored host key holds the OpenAPI base URL, and the
  // next refresh's reader states the same URL under its path key, so the
  // refreshed operations would land on a second API again (Greptile, #571).
  it('joins the reader’s key to the stored one that states the same base URL', () => {
    const merged = { ...fromOpenApi, entity: fromProfile.entity };
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: [fromOpenApi],
        current: [stored(fromProfile), stored(merged)],
        company: contextDev,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      ['api:api.context.dev/v1', { kind: 'api', key: 'api.context.dev' }],
    ]);
  });

  // Fails if someone compares base URLs as written: the stored key's base URL
  // spelled with `http://` and the reader's with `https://` are one base URL,
  // and two spellings left the refreshed operations on a second API.
  it('joins base URLs that differ only by scheme', () => {
    const merged = api('api.context.dev', 'base_url', {
      url: 'http://api.context.dev/v1/',
    });
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: [fromOpenApi],
        current: [stored(fromProfile), stored(merged)],
        company: contextDev,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      ['api:api.context.dev/v1', { kind: 'api', key: 'api.context.dev' }],
    ]);
  });

  // Fails if someone merges two servers of one OpenAPI description: an
  // operation group on api.example.com/v2 would send its requests to the
  // default server's base URL (Greptile, #571).
  it('leaves two base URLs on one host apart', () => {
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: [
          api('api.example.com', 'base_url', {
            url: 'https://api.example.com',
          }),
          api('api.example.com/v2', 'base_url', {
            url: 'https://api.example.com/v2',
          }),
        ],
        current: [],
        company: { name: 'Example', domain: 'example.com' },
        pass: 'lines',
      }).sameAs,
    ).toEqual([]);
  });

  // Fails if someone merges by host alone: GitHub's REST API and its
  // GraphQL endpoint share api.github.com and are two APIs.
  it('leaves two protocols on one host apart', () => {
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: [
          api('api.github.com', 'api_protocol', { protocol: 'rest' }),
          api('api.github.com/graphql', 'api_protocol', {
            protocol: 'graphql',
          }),
        ],
        current: [],
        company: { name: 'GitHub', domain: 'github.com' },
        pass: 'lines',
      }).sameAs,
    ).toEqual([]);
  });
});

describe('one web app on one host', () => {
  const mailer = { name: 'Mailer', domain: 'mailer.test' };
  // A surface as the profile writes it (`host` from the URL it cited) and
  // as getting in keys it (the host it signed in at).
  const surface = (
    kind: 'web_app' | 'sign_up' | 'mcp_server',
    key: string,
  ): Candidate => {
    const [host = key, ...path] = key.replace(/^https:\/\//u, '').split('/');
    return {
      entity: { kind, key },
      attribute: 'host',
      value:
        path.length === 0 ? { host } : { host, path: `/${path.join('/')}` },
      link: null,
      source: capture('https://mailer.test/'),
    };
  };
  const stored = (candidate: Candidate): CurrentFact => ({
    id: '019a0000-0000-7000-8000-0000000000f2',
    entity: candidate.entity,
    attribute: candidate.attribute,
    value: candidate.value,
    link: null,
    status: 'live',
    statusChangedBy: null,
    evidence: [],
  });

  it.each([
    // Fails if someone drops `sameWebApps`: the login getting in stored on
    // `mailer.test` sits on an entity research's facts never reach.
    {
      rule: 'renames research’s path onto the host getting in stored',
      fresh: [surface('web_app', 'mailer.test/login')],
      held: [surface('web_app', 'mailer.test')],
      sameAs: [
        ['web_app:mailer.test/login', { kind: 'web_app', key: 'mailer.test' }],
      ],
    },
    // Fails if someone keeps the host key over the path's when nothing is
    // stored, which `sameApis` does not do.
    {
      rule: 'keeps the path’s key when both are new',
      fresh: [
        surface('web_app', 'mailer.test'),
        surface('web_app', 'mailer.test/login'),
      ],
      held: [],
      sameAs: [
        ['web_app:mailer.test', { kind: 'web_app', key: 'mailer.test/login' }],
      ],
    },
    // Fails if someone groups keys by their host as written: a model citing
    // `www.mailer.test/login` left a second web app beside the stored
    // `mailer.test`, one site under two spellings.
    {
      rule: 'renames a path on the www. host onto the stored host',
      fresh: [surface('web_app', 'www.mailer.test/login')],
      held: [surface('web_app', 'mailer.test')],
      sameAs: [
        [
          'web_app:www.mailer.test/login',
          { kind: 'web_app', key: 'mailer.test' },
        ],
      ],
    },
    // Fails if someone applies the rule to web apps only.
    {
      rule: 'renames a sign-up page onto the stored host',
      fresh: [surface('sign_up', 'mailer.test/signup')],
      held: [surface('sign_up', 'mailer.test')],
      sameAs: [
        ['sign_up:mailer.test/signup', { kind: 'sign_up', key: 'mailer.test' }],
      ],
    },
    // Fails if someone merges by registrable domain: two hosts are two
    // web apps.
    {
      rule: 'leaves two hosts apart',
      fresh: [surface('web_app', 'app.mailer.test/login')],
      held: [surface('web_app', 'mailer.test')],
      sameAs: [],
    },
    // Fails if someone merges by host and ignores the paths: two web apps
    // under two paths of one host stay two, and the host key stays its own.
    {
      rule: 'leaves two paths on one host apart',
      fresh: [
        surface('web_app', 'mailer.test/emails'),
        surface('web_app', 'mailer.test/audiences'),
      ],
      held: [surface('web_app', 'mailer.test')],
      sameAs: [],
    },
    // Fails if someone groups MCP servers by host alone: a second path on
    // the host made the host give up, and Agentrail's profile key
    // `mcp.agentrail.co/mcp` stood beside the card reader's
    // `https://mcp.agentrail.co/mcp` as a second server (prod).
    {
      rule: 'renames an MCP server’s host-and-path key onto its stored full URL beside a second path',
      fresh: [surface('mcp_server', 'mcp.mailer.test/mcp')],
      held: [
        surface('mcp_server', 'https://mcp.mailer.test/mcp'),
        surface('mcp_server', 'https://mcp.mailer.test/mcp/readonly'),
      ],
      sameAs: [
        [
          'mcp_server:mcp.mailer.test/mcp',
          { kind: 'mcp_server', key: 'https://mcp.mailer.test/mcp' },
        ],
      ],
    },
    // Fails if someone merges an MCP server's paths into one: `/mcp` and
    // `/mcp/readonly` are two servers, each under its own full URL.
    {
      rule: 'keeps each MCP server path on one host its own',
      fresh: [
        surface('mcp_server', 'mcp.mailer.test/mcp'),
        surface('mcp_server', 'mcp.mailer.test/mcp/readonly'),
      ],
      held: [
        surface('mcp_server', 'https://mcp.mailer.test/mcp'),
        surface('mcp_server', 'https://mcp.mailer.test/mcp/readonly'),
      ],
      sameAs: [
        [
          'mcp_server:mcp.mailer.test/mcp',
          { kind: 'mcp_server', key: 'https://mcp.mailer.test/mcp' },
        ],
        [
          'mcp_server:mcp.mailer.test/mcp/readonly',
          { kind: 'mcp_server', key: 'https://mcp.mailer.test/mcp/readonly' },
        ],
      ],
    },
    // Fails if someone leaves a host-only MCP key out of every path group:
    // with one path on the host it is that server.
    {
      rule: 'renames a host-only MCP key onto the host’s one server',
      fresh: [surface('mcp_server', 'mcp.mailer.test')],
      held: [surface('mcp_server', 'https://mcp.mailer.test/mcp')],
      sameAs: [
        [
          'mcp_server:mcp.mailer.test',
          { kind: 'mcp_server', key: 'https://mcp.mailer.test/mcp' },
        ],
      ],
    },
    // Fails if someone puts a host-only MCP key into one of two paths: it
    // cannot say which server it is.
    {
      rule: 'leaves a host-only MCP key its own beside two paths',
      fresh: [surface('mcp_server', 'mcp.mailer.test')],
      held: [
        surface('mcp_server', 'https://mcp.mailer.test/mcp'),
        surface('mcp_server', 'https://mcp.mailer.test/mcp/readonly'),
      ],
      sameAs: [],
    },
  ])('$rule', ({ fresh, held, sameAs }) => {
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: fresh,
        current: held.map(stored),
        company: mailer,
        pass: 'lines',
      }).sameAs,
    ).toEqual(sameAs);
  });
});

describe('a surface holding our login', () => {
  const jobboard = { name: 'JobBoard', domain: 'jobboard.test' };
  const surface = (
    kind: 'sign_up' | 'api' | 'web_app',
    key: string,
  ): Candidate => ({
    entity: { kind, key },
    attribute: 'host',
    value: { host: key.split('/')[0] ?? key },
    link: null,
    source: capture('https://jobboard.test/'),
  });
  const stored = (candidate: Candidate): CurrentFact => ({
    id: '019a0000-0000-7000-8000-0000000000f3',
    entity: candidate.entity,
    attribute: candidate.attribute,
    value: candidate.value,
    link: null,
    status: 'live',
    statusChangedBy: null,
    evidence: [],
  });
  // JobBoard on argus-d1 (checkpoint 2): getting in saved our login on
  // `sign_up:jobboard.test` and keys our key on `api:jobboard.test`, both with
  // no fact yet.
  const held = [
    { kind: 'sign_up' as const, key: 'jobboard.test' },
    { kind: 'api' as const, key: 'jobboard.test' },
  ];

  // Fails if someone counts only entities with live facts as stored:
  // research's keys would stand beside the empty ones holding the login and
  // the key, and attemptAccess would answer none for the record's surface.
  it('renames research’s keys onto the fact-less entities holding the login and the key', () => {
    expect(
      resolveByCode({
        credentialSurfaces: held,
        candidates: [
          surface('sign_up', 'jobboard.test/sign-up'),
          surface('api', 'jobboard.test/api'),
        ],
        current: [],
        company: jobboard,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      ['api:jobboard.test/api', { kind: 'api', key: 'jobboard.test' }],
      [
        'sign_up:jobboard.test/sign-up',
        { kind: 'sign_up', key: 'jobboard.test' },
      ],
    ]);
  });

  // Fails if someone leaves MCP servers out of the merge, or compares keys
  // with their scheme: JobBoard's key sits on `https://mcp.jobboard.test/mcp`
  // (the MCP readers keyed servers by full URL), research's facts on
  // `mcp.jobboard.test/mcp`, and the tool names and the key ended on two
  // entities (the JobBoard re-check, argus-d1).
  it('merges an MCP server research keys by host and path onto the one keyed by full URL that holds our key', () => {
    const research = {
      entity: { kind: 'mcp_server' as const, key: 'mcp.jobboard.test/mcp' },
      attribute: 'tool_name' as const,
      value: { name: 'apply_to_gig' },
      link: null,
      source: capture('https://jobboard.test/'),
    };
    expect(
      resolveByCode({
        credentialSurfaces: [
          { kind: 'mcp_server', key: 'https://mcp.jobboard.test/mcp' },
        ],
        candidates: [research],
        current: [stored(research)],
        company: jobboard,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      [
        'mcp_server:mcp.jobboard.test/mcp',
        { kind: 'mcp_server', key: 'https://mcp.jobboard.test/mcp' },
      ],
    ]);
  });

  // Fails if someone lets a lone stored host-and-path key win over a fresh
  // full URL: a run whose server fetch failed stored only the profile's
  // `mcp.jobboard.test/mcp`, and the next run's full URL would be renamed
  // onto it, leaving plugin connector checks no URL to call.
  it('keeps an MCP server under its full URL when only research’s host-and-path key is stored', () => {
    const fact = (key: string) => ({
      entity: { kind: 'mcp_server' as const, key },
      attribute: 'host' as const,
      value: { host: 'mcp.jobboard.test', path: '/mcp' },
      link: null,
      source: capture('https://jobboard.test/'),
    });
    const profile = fact('mcp.jobboard.test/mcp');
    expect(
      resolveByCode({
        credentialSurfaces: [],
        candidates: [fact('https://mcp.jobboard.test/mcp'), profile],
        current: [stored(profile)],
        company: jobboard,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      [
        'mcp_server:mcp.jobboard.test/mcp',
        { kind: 'mcp_server', key: 'https://mcp.jobboard.test/mcp' },
      ],
    ]);
  });

  // Fails if someone keeps the path's key when research's entity is
  // already stored beside the one holding the login: the vault already
  // holds both, and research re-finding its path must still move onto the
  // login's entity.
  it('prefers the entity holding the login when research’s is stored beside it', () => {
    const research = surface('sign_up', 'jobboard.test/sign-up');
    expect(
      resolveByCode({
        credentialSurfaces: [held[0]!],
        candidates: [research],
        current: [stored(research)],
        company: jobboard,
        pass: 'lines',
      }).sameAs,
    ).toEqual([
      [
        'sign_up:jobboard.test/sign-up',
        { kind: 'sign_up', key: 'jobboard.test' },
      ],
    ]);
  });
});

describe('stepsCandidates', () => {
  const quickstart = 'https://docs.buildrunner.test/introduction/quickstart';
  const caching =
    'https://docs.buildrunner.test/buildrunner-caching/dependencies-actions';
  const pages = fixture('buildrunner-docs-pages.txt');

  it.each([
    // Two marketing sentences, five page blurbs and a promise: every check
    // GPT-6 Luna wrote on Buildrunner's docs, which state no check.
    [
      'uses: actions/cache@v5',
      'all official GitHub and popular third-party cache actions transparently interact with our 4x faster, colocated cache, instead of GitHub’s backend.',
      quickstart,
    ],
    [
      'uses: usebuildrunner/build-push-action@v2',
      'rebuilding only what’s changed and speeding up your builds by up to 40x.',
      quickstart,
    ],
    ['Run History', 'Search, filter, and debug past CI runs', quickstart],
    [
      'Logs',
      'Search and filter logs across your entire CI/CD pipeline',
      quickstart,
    ],
    ['SSH Access', 'Debug running jobs and inspect VM state', quickstart],
    [
      'Test Analytics',
      'Quickly identify test failures and fix them',
      quickstart,
    ],
    [
      'CI Analytics',
      'Monitor your GitHub Actions across your team',
      quickstart,
    ],
    ['opening a support ticket', 'we’ll disable it for you.', caching],
  ])(
    'keeps the step "%s" but refuses its made-up check',
    (action, check, url) => {
      // Fails if someone stops applying the check rule to the steps answer:
      // a marketing sentence becomes the check a gate's run is judged by.
      const [found] = stepsCandidates({
        answer: {
          steps: [
            {
              order: 1,
              kind: 'ui_action',
              action,
              surface: 'Buildrunner docs',
              needs_person: false,
              check: { text: check, expected: check },
              source_url: url,
            },
          ],
          key_variable: null,
          key_location: null,
          access_steps: [],
        },
        job: {
          key: 'run-ci',
          name: 'run CI on Buildrunner',
          importance: 4,
          productKey: 'buildrunner-runners',
          pages: [url],
        },
        product: {
          key: 'buildrunner-runners',
          name: 'Buildrunner runners',
          line: null,
          surfaces: [],
        },
        sources: [
          {
            url,
            finalUrl: url,
            label: 'docs page',
            text: pages,
            source: capture(url),
          },
        ],
        company: buildrunner,
      });
      expect(found?.attribute).toBe('documented_step');
      expect(found?.value).not.toHaveProperty('check');
    },
  );
});

describe("a company surface's products", () => {
  // Buildrunner's local vault (bsm2, 2026-11-09): the profile listed
  // app.buildrunner.test under the runners alone; the steps GPT-6 Luna read
  // from [code]forge's why.md and Proof's pricing.md happen there.
  const app = { kind: 'web_app' as const, key: 'app.buildrunner.test' };
  const product = (key: string) => ({ kind: 'product' as const, key });
  const page = (url: string) => capture(url);
  const step = (
    capability: string,
    surface: string,
    action: string,
    url: string,
  ) => ({
    entity: { kind: 'capability' as const, key: capability },
    attribute: 'documented_step' as const,
    value: { order: 1, kind: 'ui_action', action, surface, needs_person: true },
    link: null,
    source: page(url),
  });
  const belongsTo = (capability: string, owner: string) => ({
    entity: { kind: 'capability' as const, key: capability },
    attribute: 'belongs_to' as const,
    value: {},
    link: product(owner),
    source: page('https://docs.buildrunner.test/llms.txt'),
  });
  const candidates = [
    {
      entity: app,
      attribute: 'host' as const,
      value: { host: 'app.buildrunner.test' },
      link: null,
      source: page('https://www.buildrunner.test/'),
    },
    {
      entity: app,
      attribute: 'belongs_to' as const,
      value: {},
      link: product('buildrunner-runners'),
      source: page('https://www.buildrunner.test/'),
    },
    belongsTo(
      'delegate-coding-tasks-to-an-agent-that-keeps-running-in-the-cloud',
      'codeforge',
    ),
    belongsTo('understand-and-control-proof-costs', 'proof'),
    belongsTo(
      'connect-external-mcp-servers-to-debug-production-systems-and-add-context',
      'codeforge',
    ),
    step(
      'delegate-coding-tasks-to-an-agent-that-keeps-running-in-the-cloud',
      'https://app.buildrunner.test/sessions/new?entry=docs',
      'Start a session',
      'https://docs.buildrunner.test/codeforge/why.md',
    ),
    step(
      'understand-and-control-proof-costs',
      'https://app.buildrunner.test/settings/proof',
      'Pick **When I ask** in [Settings → Proof](https://app.buildrunner.test/settings/proof)',
      'https://docs.buildrunner.test/proof/pricing.md',
    ),
    step(
      'connect-external-mcp-servers-to-debug-production-systems-and-add-context',
      'Buildrunner dashboard, [code]forge settings',
      'Run the built-in connection test, then save the server.',
      'https://docs.buildrunner.test/codeforge/integrations.md',
    ),
  ];

  // Fails if someone leaves a shared app under the one product the profile
  // named it for: [code]forge's and Proof's jobs then have no surface their
  // steps happen on, and generation drops them.
  it('is every product whose documented steps happen on it', () => {
    const added = withStepSurfaces(candidates, []).slice(candidates.length);
    expect(
      added.map((one) => [
        one.entity.key,
        one.link?.key,
        one.source.kind === 'capture' ? one.source.url : null,
      ]),
    ).toEqual([
      [
        'app.buildrunner.test',
        'codeforge',
        'https://docs.buildrunner.test/codeforge/why.md',
      ],
      [
        'app.buildrunner.test',
        'proof',
        'https://docs.buildrunner.test/proof/pricing.md',
      ],
    ]);
  });
});

describe("a package's owner", () => {
  // parcelbox.test's local vault (ibxsh4, 2026-11-09): its homepage runs
  // `npm install -g parcelbox`; npm's document gave the CLI its binary and
  // version, and nothing gave it an owner. pypi's parcelbox-sdk already had
  // one from a provider.
  const company = { name: 'ParcelBox', domain: 'parcelbox.test' };
  const registry = (key: string, value: Candidate['value']) => ({
    entity: {
      kind: key.startsWith('npm:') ? ('cli' as const) : ('sdk' as const),
      key,
    },
    attribute: 'registry_package' as const,
    value,
    link: null,
    source: capture(`https://registry.example/${key}`),
  });
  const candidates: Candidate[] = [
    registry('npm:parcelbox', {
      role: 'cli',
      package: 'parcelbox',
      registry: 'npm',
    }),
    registry('pypi:parcelbox-sdk', {
      role: 'library',
      package: 'parcelbox-sdk',
      registry: 'pypi',
    }),
    {
      entity: { kind: 'sdk', key: 'pypi:parcelbox-sdk' },
      attribute: 'belongs_to',
      value: {},
      link: { kind: 'company', key: 'parcelbox.test' },
      source: capture('https://parcelbox.test/'),
    },
    registry('npm:left-pad', {
      role: 'library',
      package: 'left-pad',
      registry: 'npm',
    }),
  ];

  // Fails if someone leaves a package the company's own pages install with
  // no owner (no workflow finds it), or gives one to a package its pages
  // never install.
  it('is the company for a package its own pages install and nothing else owns', () => {
    const added = withOwnPackageOwners(
      candidates,
      [],
      ['parcelbox', 'parcelbox-sdk'],
      company,
    ).slice(candidates.length);
    expect(
      added.map((one) => [one.entity.key, one.link?.kind, one.link?.key]),
    ).toEqual([['npm:parcelbox', 'company', 'parcelbox.test']]);
  });

  // Agentrail's run of 2026-11-23 deleted `sdk npm:agentrail-browser` and
  // `sdk npm:agentrail-edge`'s links to the company, which the run before
  // had written: their registry documents were read again, and the link
  // they cite was not stated again because it was already stored, so the
  // decider took it as no longer stated. Fails if someone counts the
  // company's own stored link as another owner again.
  it('states the company again for a package it already owns by this rule', () => {
    const stored: CurrentFact = {
      id: 'f-parcelbox-cli-owner',
      entity: { kind: 'cli', key: 'npm:parcelbox' },
      attribute: 'belongs_to',
      value: {},
      link: { kind: 'company', key: 'parcelbox.test' },
      status: 'live',
      statusChangedBy: null,
      evidence: [],
    };
    const added = withOwnPackageOwners(
      candidates,
      [stored],
      ['parcelbox'],
      company,
    ).slice(candidates.length);
    expect(
      added.map((one) => [one.entity.key, one.link?.kind, one.link?.key]),
    ).toEqual([['npm:parcelbox', 'company', 'parcelbox.test']]);
  });

  // Buildrunner at checkpoint 3 (2026-11-21): its guides run `npx nx` and
  // Playwright, and both were filed as Buildrunner's CLIs. Fails if someone
  // gives the company every package its pages install, whoever makes it.
  it('is not the company for a package its pages install but another company makes', () => {
    const buildrunner = { name: 'Buildrunner', domain: 'buildrunner.test' };
    const tools = [
      registry('npm:nx', { role: 'cli', package: 'nx', registry: 'npm' }),
      registry('npm:playwright', {
        role: 'cli',
        package: 'playwright',
        registry: 'npm',
      }),
    ];
    expect(
      withOwnPackageOwners(tools, [], ['nx', 'playwright'], buildrunner).slice(
        tools.length,
      ),
    ).toEqual([]);
  });
});
