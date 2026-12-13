import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  alternativeSite,
  checkAlternatives,
  checkWordings,
  directRunFeedbackDomains,
  outsideChecked,
  titleWords,
  wholeSentences,
  wordingPagesToCopy,
  holdsHost,
  linkedHosts,
  ownDomains,
  outsideQuestions,
  outsideReads,
  runCredit,
  type OutsideLine,
  type ReadPage,
} from '../../../src/modules/brand-vaults/research/outside.js';
import {
  pageBodyOf,
  pageTextOf,
} from '../../../src/modules/brand-vaults/research/research-service.js';
import type { AlternativeValue } from '../../../src/ports/brand-research.js';
import {
  readsProviderFor,
  researchCheckedFor,
} from '../../../src/modules/brand-vaults/research/decider.js';

// Buildrunner's understanding as the outside research LLD (§6.4) gives it,
// in the words its own site and the site reader wrote: the runners with a
// category and two situations, and [code]forge with neither.
const COMPANY = { name: 'Buildrunner', domain: 'buildrunner.test' };
const NAMES = new Set(['buildrunner']);
const RUNNERS: OutsideLine = {
  product: {
    key: 'buildrunner-runners',
    name: 'Buildrunner runners',
    line: 'Buildrunner runners are 2x faster and costs 67% less than GitHub-hosted runners',
    surfaces: [],
  },
  understanding: {
    category: {
      category: 'runners for GitHub Actions',
      need: 'run GitHub Actions jobs faster and for less',
    },
    audiences: [],
    situations: [
      {
        key: 'buildrunner-runners/ci-jobs-sit-in-a-queue',
        text: 'CI jobs sit in a queue waiting for a runner before they start',
        wants: 'jobs that start as soon as they are triggered',
      },
      {
        key: 'buildrunner-runners/migrating-off-buildrunner',
        text: 'teams migrating off Buildrunner want to keep their caches',
        wants: 'their caches kept',
      },
    ],
  },
};
const CODEFORGE: OutsideLine = {
  product: { key: 'codeforge', name: '[code]forge', line: null, surfaces: [] },
  understanding: { category: null, audiences: [], situations: [] },
};

describe('outside questions', () => {
  const questions = outsideQuestions({
    company: COMPANY,
    lines: [RUNNERS, CODEFORGE],
    names: NAMES,
    processor: 'pro',
  });

  // Fails if someone drops the other lines from a line's question (the
  // provider would return [code]forge as the runners' alternative) or fills
  // a missing category with a guess instead of null.
  it('asks each line with its own words and names the others as not alternatives', () => {
    expect(questions.alternatives.map(({ question }) => question)).toEqual([
      expect.objectContaining({
        line: {
          key: 'buildrunner-runners',
          name: 'Buildrunner runners',
          description: RUNNERS.product.line,
          category: 'runners for GitHub Actions',
          need: 'run GitHub Actions jobs faster and for less',
        },
        situations: RUNNERS.understanding.situations.map(({ text }) => text),
        otherLines: ['[code]forge'],
        namedProduct: null,
      }),
      expect.objectContaining({
        line: {
          key: 'codeforge',
          name: '[code]forge',
          description: null,
          category: null,
          need: null,
        },
        situations: [],
        otherLines: ['Buildrunner runners'],
      }),
    ]);
  });

  // Fails if someone sends a wording query that names the company: it
  // finds the company's own marketing, not how a person asks.
  it('leaves out a wording query that names the company, counted', () => {
    expect(questions.wordings.map(({ situation }) => situation.key)).toEqual([
      'buildrunner-runners/ci-jobs-sit-in-a-queue',
    ]);
    expect(questions.namingQueries).toEqual([
      {
        kind: 'situation',
        key: 'buildrunner-runners/migrating-off-buildrunner',
      },
    ]);
    expect(questions.wordings[0]?.question).toEqual({
      query:
        'Forum threads, community posts, issue reports and question-and-answer pages where someone describes this problem in their own words and asks what to use or do: CI jobs sit in a queue waiting for a runner before they start. They want jobs that start as soon as they are triggered. Topic: runners for GitHub Actions.',
      situation:
        'CI jobs sit in a queue waiting for a runner before they start',
      excludeDomain: 'buildrunner.test',
    });
  });

  // Fails if someone records only the questions that were sent: the
  // situation whose query was left out would have its stored wordings
  // retired as no longer asked.
  it('records every built question as put, the unsent one too', () => {
    expect(outsideReads(questions)).toEqual(
      expect.arrayContaining([
        readsProviderFor('parallel', 'competitor:name', {
          kind: 'product',
          key: 'codeforge',
        }),
        readsProviderFor('exa', 'situation:wording', {
          kind: 'situation',
          key: 'buildrunner-runners/migrating-off-buildrunner',
        }),
      ]),
    );
  });
});

describe("a page that holds the company's host", () => {
  // Fails if someone matches the host anywhere in the text: a page about
  // jobboard.example.net (another board with the same name) would pass as one that
  // names JobBoard at jobboard.test, and a value it supports would be kept
  // (outside research LLD §9.5). Fails too if someone stops counting a link
  // to the company's own sub-domain.
  it.each([
    [
      'a link to the site',
      'see https://www.buildrunner.test/pricing',
      'buildrunner.test',
      true,
    ],
    [
      'a link to its app',
      '<a href="https://app.buildrunner.test/">',
      'buildrunner.test',
      true,
    ],
    [
      'the host ending a sentence',
      'Try buildrunner.test.',
      'buildrunner.test',
      true,
    ],
    [
      'a longer host',
      'mybuildrunner.test is a forge',
      'buildrunner.test',
      false,
    ],
    [
      'the host inside a longer domain',
      'jobboard.example lists gigs',
      'jobboard.test',
      false,
    ],
    ['a deeper domain', 'jobboard.test.invalid', 'jobboard.test', false],
    [
      'only the name',
      'Buildrunner runners are fast',
      'buildrunner.test',
      false,
    ],
  ] as const)('%s', (_name, raw, host, expected) => {
    expect(holdsHost(raw, host)).toBe(expected);
  });
});

describe('the outside checker on a page that names the company', () => {
  const page = (file: string, url: string): ReadPage => {
    const raw = readFileSync(
      new URL(`../../fixtures/brand-vaults/${file}`, import.meta.url),
      'utf8',
    );
    return {
      url,
      finalUrl: url,
      captureId: 'c-1',
      raw,
      text: pageTextOf(raw),
      body: pageBodyOf(raw),
    };
  };
  const value = (
    name: string,
    domain: string,
    url: string,
    excerpt: string,
  ): AlternativeValue => ({
    name,
    domain,
    page: null,
    why: 'Both run GitHub Actions jobs on faster machines.',
    line: null,
    sources: [{ url, excerpts: [excerpt] }],
    confidence: 'high',
  });

  // RapidCI's own comparison (synthetic) names
  // "Buildrunner" throughout and never buildrunner.test. Fails if someone
  // removes the rule that a page naming the company counts (decided
  // 2026-11-20: "Yes, keep it"): RapidCI is dropped as not about
  // Buildrunner.
  it('keeps an alternative whose comparison names the company but not its host', () => {
    const url = 'https://www.rapidci.test/blog/buildrunner-rapidci-comparison';
    const checked = checkAlternatives({
      company: COMPANY,
      host: 'buildrunner.test',
      names: NAMES,
      ownDomains: new Set(),
      answers: [
        {
          line: { kind: 'product', key: 'buildrunner-runners' },
          values: [
            value(
              'RapidCI',
              'rapidci.test',
              url,
              'Buildrunner and RapidCI both support native x86-64 and arm64 Linux builds.',
            ),
          ],
        },
      ],
      lineNames: new Map(),
      pages: new Map([
        [url, page('rapidci-buildrunner-comparison-trimmed.html', url)],
      ]),
    });
    expect(checked.dropped).toEqual([]);
    expect(
      checked.candidates.map(({ entity, attribute }) => [
        entity.key,
        attribute,
      ]),
    ).toEqual([
      ['rapidci.test', 'name'],
      ['rapidci.test', 'competes_with'],
    ]);
  });

  // jobboard.example, another marketplace called JobBoard (its homepage,
  // synthetic), names "JobBoard" and its own domain.
  // Fails if someone keeps a page that names the company while it links a
  // same-named company's domain (outside research LLD §9.5).
  it('drops a page that names the company but is a same-named company’s', () => {
    const url = 'https://www.jobboard.example/';
    const checked = checkAlternatives({
      company: { name: 'JobBoard', domain: 'jobboard.test' },
      host: 'jobboard.test',
      names: new Set(['jobboard']),
      ownDomains: new Set(),
      answers: [
        {
          line: { kind: 'product', key: 'jobboard' },
          values: [
            value(
              'Upwork',
              'upwork.test',
              url,
              'Every review on JobBoard is tied to a real, completed transaction with verified escrow payment.',
            ),
          ],
        },
      ],
      lineNames: new Map(),
      pages: new Map([[url, page('jobboard-io-homepage-trimmed.html', url)]]),
    });
    expect(checked.candidates).toEqual([]);
    expect(checked.dropped).toEqual([
      { provider: 'parallel', reason: 'same_name_other_domain' },
    ]);
  });
});

describe("the company's own other domains", () => {
  // DevGuides's "Dbcloud vs Firebase" guide (synthetic) names Dbcloud and
  // writes only project.dbcloud.test, never
  // dbcloud.example. Fails if someone reads a domain the record already holds
  // as the company's own (its project hosts on dbcloud.example.net) as a different
  // company called Dbcloud: the comparison would be dropped as
  // same_name_other_domain.
  // A surface linked to a competitor is that competitor's, never the
  // company's own: fails too if someone counts every surface's domain.
  it.each([
    ['its own product', 'product', 0],
    ['a competitor', 'competitor', 1],
  ] as const)(
    'a page writing only dbcloud.example.net, a surface of %s',
    (_name, owner, drops) => {
      const url =
        'https://devguides.test/community/guides/scaling-nodejs/dbcloud-vs-firebase/';
      const raw = readFileSync(
        new URL(
          '../../fixtures/brand-vaults/devguides-dbcloud-vs-firebase-trimmed.html',
          import.meta.url,
        ),
        'utf8',
      );
      const company = { name: 'Dbcloud', domain: 'dbcloud.example' };
      const checked = checkAlternatives({
        company,
        host: 'dbcloud.example',
        names: new Set(['dbcloud']),
        ownDomains: ownDomains(
          [
            {
              entity: { kind: 'api', key: 'project.dbcloud.test' },
              attribute: 'belongs_to',
              link: { kind: owner, key: 'dbcloud' },
            },
          ],
          company,
        ),
        answers: [
          {
            line: { kind: 'product', key: 'dbcloud' },
            values: [
              {
                name: 'Firebase',
                domain: 'firebase.google.test',
                page: null,
                why: 'Both are backends a team builds an app on.',
                line: null,
                sources: [
                  {
                    url,
                    excerpts: [
                      "Firebase builds on Google's NoSQL document database technology with Firestore, while Dbcloud gives you a full PostgreSQL database with all the relational power you'd expect.",
                    ],
                  },
                ],
                confidence: 'high',
              },
            ],
          },
        ],
        lineNames: new Map(),
        pages: new Map([
          [
            url,
            {
              url,
              finalUrl: url,
              captureId: 'c-1',
              raw,
              text: pageTextOf(raw),
              body: pageBodyOf(raw),
            },
          ],
        ]),
      });
      expect(checked.dropped).toHaveLength(drops);
      expect(checked.candidates).toHaveLength(drops === 0 ? 2 : 0);
    },
  );
});

describe('the hosts a page links', () => {
  // ownrunner.test's Buildrunner alternatives page (synthetic): its share
  // image is `…/buildrunner.png` and a script is
  // `buildrunner.astro…js`. Fails if someone counts a bare dotted word as a
  // host: those file names would read as another company called Buildrunner
  // and drop pages that only name the company.
  it('reads hosts from addresses, never from file names', () => {
    const raw = readFileSync(
      new URL(
        '../../fixtures/brand-vaults/ownrunner-buildrunner-alternatives-trimmed.html',
        import.meta.url,
      ),
      'utf8',
    );
    expect(linkedHosts(raw).sort()).toEqual([
      'ownrunner.test',
      'www.buildrunner.test',
    ]);
  });
});

describe('a page served from a same-named company', () => {
  // jobboard.example's homepage (synthetic, its prose only: no
  // link, no address) names "JobBoard" and is served from jobboard.example.
  // Fails if someone reads only the hosts a page links: a page served from
  // a same-named company's site that links nothing would be kept as about
  // JobBoard at jobboard.test.
  it('drops a page served from a same-named company’s domain', () => {
    const url = 'https://www.jobboard.example/';
    const raw = readFileSync(
      new URL(
        '../../fixtures/brand-vaults/jobboard-io-homepage-body-trimmed.html',
        import.meta.url,
      ),
      'utf8',
    );
    const checked = checkAlternatives({
      company: { name: 'JobBoard', domain: 'jobboard.test' },
      host: 'jobboard.test',
      names: new Set(['jobboard']),
      ownDomains: new Set(),
      answers: [
        {
          line: { kind: 'product', key: 'jobboard' },
          values: [
            {
              name: 'Upwork',
              domain: 'upwork.test',
              page: null,
              why: 'Both match work with whoever does it.',
              line: null,
              sources: [
                {
                  url,
                  excerpts: [
                    'Every review on JobBoard is tied to a real, completed transaction with verified escrow payment.',
                  ],
                },
              ],
              confidence: 'high',
            },
          ],
        },
      ],
      lineNames: new Map(),
      pages: new Map([
        [
          url,
          {
            url,
            finalUrl: url,
            captureId: 'c-1',
            raw,
            text: pageTextOf(raw),
            body: pageBodyOf(raw),
          },
        ],
      ]),
    });
    expect(checked.candidates).toEqual([]);
    expect(checked.dropped).toEqual([
      { provider: 'parallel', reason: 'same_name_other_domain' },
    ]);
  });
});

describe('an alternative given on a sub-domain', () => {
  const company = { name: 'Buildrunner', domain: 'buildrunner.test' };
  // Fails if someone keys every sub-domain by its host: PostHog given at
  // app.posthog.test would sit beside the posthog.com the company's pages
  // name, one product counted twice. Fails too if someone stops keying a
  // product named apart from its maker by its host (Firebase on google.com).
  it.each([
    ['its own company’s sub-domain', 'PostHog', 'app.posthog.test', null],
    [
      'a bigger company’s product',
      'Firebase',
      'firebase.google.test',
      'firebase.google.test',
    ],
  ] as const)('%s', (_case, name, domain, key) => {
    expect(
      alternativeSite({ name, domain, page: null }, company)?.key ?? null,
    ).toBe(key);
  });
});

describe('the sentence kept for an alternative', () => {
  // corvane.test's "Buildrunner alternatives" page as served on 2026-11-20, and
  // Parallel's answer for Nimbus on Buildrunner runners that cited it (the
  // same day, 61 excerpts). Fails if someone keeps the first excerpt found:
  // it is the page's heading, "# Buildrunner alternatives for GitHub Actions
  // runners", which says nothing of Nimbus; or the first naming one,
  // which is the comparison table's header row.
  it('keeps the found excerpt that names the alternative', () => {
    const url = 'https://corvane.test/buildrunner-alternatives';
    const raw = readFileSync(
      new URL(
        '../../fixtures/brand-vaults/corvane-buildrunner-alternatives-trimmed.html',
        import.meta.url,
      ),
      'utf8',
    );
    const namespace = JSON.parse(
      readFileSync(
        new URL(
          '../../fixtures/brand-vaults/parallel-alternative-nimbus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as AlternativeValue;
    const checked = checkAlternatives({
      company: COMPANY,
      host: 'buildrunner.test',
      names: NAMES,
      ownDomains: new Set(),
      answers: [
        {
          line: { kind: 'product', key: 'buildrunner-runners' },
          values: [namespace],
        },
      ],
      lineNames: new Map(),
      pages: new Map([
        [
          url,
          {
            url,
            finalUrl: url,
            captureId: 'c-1',
            raw,
            text: pageTextOf(raw),
            body: pageBodyOf(raw),
          },
        ],
      ]),
    });
    const [name] = checked.candidates;
    const excerpt =
      name?.source.kind === 'research' ? name.source.excerpt.text : '';
    expect(excerpt).toMatch(/Nimbus/);
    // A sentence, not the comparison table's header row.
    expect(wholeSentences(excerpt)).toBe(true);
  });
});

describe('the wordings kept from a search', () => {
  // Search results for "CI jobs sit in a queue waiting for a machine to pick
  // them up" for two issues, and each issue page (synthetic, in Exa's result
  // shape). Issue 101's highlight is the page's own markdown, not in our
  // read; its title is. Issue 202's highlight is cut out of a sentence ("up
  // by the runner it removes itself from the pool…").
  const results = JSON.parse(
    readFileSync(
      new URL(
        '../../fixtures/brand-vaults/exa-search-runner-queue-results.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { url: string; title: string | null; passages: string[] }[];
  const page = (file: string, url: string): ReadPage => {
    const raw = readFileSync(
      new URL(`../../fixtures/brand-vaults/${file}`, import.meta.url),
      'utf8',
    );
    return {
      url,
      finalUrl: url,
      captureId: 'c-1',
      raw,
      text: pageTextOf(raw),
      body: pageBodyOf(raw),
    };
  };
  const [issue101, issue202] = results;
  const situation = {
    kind: 'situation',
    key: 'buildrunner-runners/ci-jobs-sit-in-a-queue',
  } as const;
  const checked = checkWordings({
    company: COMPANY,
    names: NAMES,
    answers: [
      {
        situation,
        results,
      },
    ],
    pages: new Map(
      issue101 === undefined || issue202 === undefined
        ? []
        : [
            [
              issue101.url,
              page('github-runner-issue-101-trimmed.html', issue101.url),
            ],
            [
              issue202.url,
              page('github-runner-issue-202-trimmed.html', issue202.url),
            ],
          ],
    ),
    copies: new Map(),
  });
  const kept = checked.candidates.map(({ value }) => String(value.text));

  // Fails if the wording path has no length check on titles or excerpts.
  it('rejects a pasted blob given as either a title or a highlight', () => {
    const url = 'https://example.com/issues/1';
    const blob = 'The job waited for a worker. '.repeat(190).trim();
    const result = checkWordings({
      company: COMPANY,
      names: NAMES,
      answers: [
        { situation, results: [{ url, title: blob, passages: [blob] }] },
      ],
      pages: new Map([
        [
          url,
          {
            url,
            finalUrl: url,
            captureId: 'c-1',
            raw: blob,
            text: blob,
            body: blob,
          },
        ],
      ]),
      copies: new Map(),
    });
    expect(result.candidates).toEqual([]);
    expect(result.dropped.map(({ reason }) => reason)).toEqual([
      'wording_too_long',
      'wording_too_long',
    ]);
  });

  // Fails if someone drops the title fallback (design 15.2): a person's own
  // question is lost because its page is built in the browser.
  it("keeps a result's title found in the page", () => {
    expect(kept).toContain(
      'Self-hosted runner stays on "Waiting for a runner to pick up this job..." between steps',
    );
  });

  // Fails if someone keeps a highlight that is not whole sentences: the
  // fragment was kept as a wording in the run of 2026-11-20.
  it('never keeps a fragment of a sentence', () => {
    expect(kept.some((text) => text.startsWith('up by the runner'))).toBe(
      false,
    );
    expect(checked.dropped).toContainEqual({
      provider: 'exa',
      reason: 'not_a_sentence',
    });
  });
});

describe("the search provider's copy of a wording page", () => {
  // The search provider's /contents copy of issue 101 (synthetic, in Exa's
  // shape), a page our collector is taken here to have been refused, and
  // the search result for it.
  const copyResponse = JSON.parse(
    readFileSync(
      new URL(
        '../../fixtures/brand-vaults/exa-contents-runner-issue-trimmed.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { response: { results: { url: string; text: string }[] } };
  const [copied] = copyResponse.response.results;
  const results = JSON.parse(
    readFileSync(
      new URL(
        '../../fixtures/brand-vaults/exa-search-runner-queue-results.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { url: string; title: string | null; passages: string[] }[];
  const issue = results.filter(({ url }) => url === copied?.url);
  const situation = {
    kind: 'situation',
    key: 'buildrunner-runners/ci-jobs-sit-in-a-queue',
  } as const;
  const copies = new Map(
    copied === undefined
      ? []
      : [
          [
            copied.url,
            {
              url: copied.url,
              finalUrl: copied.url,
              captureId: 'copy-1',
              raw: copied.text,
              text: copied.text,
              body: copied.text,
            },
          ],
        ],
  );

  // Fails if someone checks wordings only against our own read: the
  // person's question on a page our collector was refused is lost.
  it('keeps a wording found only in the copy, with the copy as its evidence', () => {
    const checked = checkWordings({
      company: COMPANY,
      names: NAMES,
      answers: [{ situation, results: issue }],
      pages: new Map(),
      copies,
    });
    expect(
      checked.candidates.map(({ value, source }) => [
        value.text,
        source.kind === 'research' ? source.captureId : null,
      ]),
    ).toContainEqual([
      'Self-hosted runner stays on "Waiting for a runner to pick up this job..." between steps',
      'copy-1',
    ]);
  });

  // Fails if someone leaves a page read only as the copy out of what counts
  // as read: its situation is never checked, and stale wordings stand.
  it('counts a page read only as the copy as read', () => {
    expect(
      outsideChecked({
        alternatives: [],
        wordings: [{ situation, results: issue }],
        pages: new Map(),
        copies,
      }),
    ).toEqual([researchCheckedFor('exa', 'situation:wording', situation)]);
  });

  // Fails if someone stops asking for the copy of a page our read lacks.
  it('asks for the copy of a page our read lacks', () => {
    expect(
      wordingPagesToCopy([{ situation, results: issue }], new Map()),
    ).toEqual(issue.map(({ url }) => url));
  });
});

describe('the words a wording is made of', () => {
  // Titles a search provider gives: each version, longest first, cut from
  // the right at " · " or " | ". Fails if someone cuts at the first separator
  // only, or stops offering the shorter versions.
  it.each([
    [
      'Seeking advice for shortening job queue times · acme-ci/runner-controller · Discussion #77 · GitHub',
      [
        'Seeking advice for shortening job queue times · acme-ci/runner-controller · Discussion #77 · GitHub',
        'Seeking advice for shortening job queue times · acme-ci/runner-controller · Discussion #77',
        'Seeking advice for shortening job queue times · acme-ci/runner-controller',
        'Seeking advice for shortening job queue times',
      ],
    ],
    [
      'Ephemeral self-hosted runners and webhooks for autoscaling | Example Forum',
      [
        'Ephemeral self-hosted runners and webhooks for autoscaling | Example Forum',
        'Ephemeral self-hosted runners and webhooks for autoscaling',
      ],
    ],
    [
      'Jobs are queued even when Self-hosted Runners are available',
      ['Jobs are queued even when Self-hosted Runners are available'],
    ],
  ])('%s', (title, versions) => {
    expect(titleWords(title)).toEqual(versions);
  });

  // Fails if someone reads Markdown's quote, heading or list marks as part
  // of the sentence, or lets a cut passage through.
  it.each([
    [
      '> Same here. Restarting the runner service moves it on to the next job. That is not a fix we can live with.',
      true,
    ],
    // Fails if sentence checks fall back to ASCII punctuation or skip incomplete blocks.
    ['作業が終わりません。', true],
    [
      'Jobs wait forever.\n\nUnfinished paragraph\n\nWorkers never arrive.',
      false,
    ],
    ['- Jobs wait forever.', true],
    ['**sean-stage** One of my builds waited an hour.', true],
    [
      'up by the runner it removes itself from the pool, causing a new runner to be launched',
      false,
    ],
    ['I am also being affected by this', false],
  ] as const)('%s', (text, whole) => {
    expect(wholeSentences(text)).toBe(whole);
  });
});

describe('a title as a wording', () => {
  const page = (file: string, url: string): ReadPage => {
    const raw = readFileSync(
      new URL(`../../fixtures/brand-vaults/${file}`, import.meta.url),
      'utf8',
    );
    return {
      url,
      finalUrl: url,
      captureId: 'c-1',
      raw,
      text: pageTextOf(raw),
      body: pageBodyOf(raw),
    };
  };
  const situation = { kind: 'situation', key: 'dbcloud/a-backend' } as const;
  const check = (
    url: string,
    file: string,
    title: string,
    passages: string[] = [],
  ) =>
    checkWordings({
      company: { name: 'Dbcloud', domain: 'dbcloud.example' },
      names: new Set(['dbcloud']),
      answers: [{ situation, results: [{ url, title, passages }] }],
      pages: new Map([[url, page(file, url)]]),
      copies: new Map(),
    });

  // Buildrunner's homepage (2026-11-20, trimmed): its <title> reads "The
  // Fastest Way to Run GitHub Actions | Buildrunner"; its own text says "The
  // fastest way to run your GitHub Actions". Fails if someone matches a
  // title against the <title> line: words the page never says become a
  // wording.
  it("is not a wording when only the page's <title> says it", () => {
    const checked = check(
      'https://www.buildrunner.test/',
      'buildrunner-homepage-trimmed.html',
      'The Fastest Way to Run GitHub Actions | Buildrunner',
    );
    expect(checked.candidates).toEqual([]);
  });

  // A runner-controller discussion (synthetic): its
  // heading says "Seeking advice for shortening job queue times". Fails if
  // someone stops cutting the site's suffix from the title.
  it("is the longest version of the title the page's own text holds", () => {
    const checked = check(
      'https://github.com/acme-ci/runner-controller/discussions/77',
      'github-discussion-77-trimmed.html',
      'Seeking advice for shortening job queue times · acme-ci/runner-controller · Discussion #77 · GitHub',
    );
    expect(checked.candidates.map(({ value }) => value.text)).toEqual([
      'Seeking advice for shortening job queue times',
    ]);
  });
});

describe('a highlight as a wording', () => {
  // A search highlight for issue 101 (synthetic) quotes a comment as
  // "> Same here. …", and the provider's own copy of the page holds it.
  // Fails if someone stores the passage with its Markdown quote mark: the
  // same words with and without it would be two wordings.
  it('is stored without its Markdown marks', () => {
    const response = JSON.parse(
      readFileSync(
        new URL(
          '../../fixtures/brand-vaults/exa-contents-runner-issue-trimmed.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { response: { results: { url: string; text: string }[] } };
    const [copied] = response.response.results;
    const url = copied?.url ?? '';
    const text = copied?.text ?? '';
    const passage = text
      .split('\n')
      .find((line) => line.startsWith('> ') && /[.?!]$/.test(line.trim()));
    if (passage === undefined)
      throw new Error('the copy has no quoted sentence');
    const checked = checkWordings({
      company: COMPANY,
      names: NAMES,
      answers: [
        {
          situation: { kind: 'situation', key: 'buildrunner-runners/x' },
          results: [{ url, title: null, passages: [passage] }],
        },
      ],
      pages: new Map(),
      copies: new Map([
        [
          url,
          {
            url,
            finalUrl: url,
            captureId: 'copy-1',
            raw: text,
            text,
            body: text,
          },
        ],
      ]),
    });
    expect(checked.candidates.map(({ value }) => value.text)).toEqual([
      passage.replace(/^>\s*/, '').trim(),
    ]);
  });
});

describe('a repository path as a title', () => {
  // A search result for "the same questions keep coming in" titled
  // "example-dev/automated-faq", and that repository's page (synthetic).
  // Fails if someone keeps a code host's owner/repo path as a wording: it
  // is a project's name, not how a person worded the situation.
  it('is not a wording', () => {
    const [result] = JSON.parse(
      readFileSync(
        new URL(
          '../../fixtures/brand-vaults/exa-search-faq-repo-result.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { url: string; title: string | null; passages: string[] }[];
    if (result === undefined) throw new Error('no result');
    const raw = readFileSync(
      new URL(
        '../../fixtures/brand-vaults/github-repo-automated-faq-trimmed.html',
        import.meta.url,
      ),
      'utf8',
    );
    const checked = checkWordings({
      company: { name: 'AcmeBot', domain: 'acmebot.test' },
      names: new Set(['acmebot', 'acmebot']),
      answers: [
        {
          situation: {
            kind: 'situation',
            key: 'acmebot/the-same-questions-keep-coming-in',
          },
          results: [{ url: result.url, title: result.title, passages: [] }],
        },
      ],
      pages: new Map([
        [
          result.url,
          {
            url: result.url,
            finalUrl: result.url,
            captureId: 'c-1',
            raw,
            text: pageTextOf(raw),
            body: pageBodyOf(raw),
          },
        ],
      ]),
      copies: new Map(),
    });
    expect(checked.candidates).toEqual([]);
    expect(checked.dropped).toEqual([
      { provider: 'exa', reason: 'not_a_sentence' },
    ]);
  });
});

describe('runCredit', () => {
  // Research found three competitors named AgentCheck for one run's choice
  // (prod, 2026-11-21).
  const agentcheck = [
    'agentcheck-fr.test',
    'getagentcheck.test',
    'agentcheck-dev.test',
  ];

  it.each([
    // Fails if someone credits every same-named competitor again: the run
    // that cited https://agentcheck-dev.test was a source for all three.
    {
      rule: 'credits only the competitor on the cited site',
      domains: agentcheck,
      citedHosts: ['agentcheck-dev.test'],
      expected: { kind: 'credited', domain: 'agentcheck-dev.test' },
    },
    // Fails if someone credits every same-named competitor, or the first,
    // when the answer names no site.
    {
      rule: 'credits none of several when no site is cited',
      domains: agentcheck,
      citedHosts: [],
      expected: { kind: 'none', reason: 'several_uncited' },
    },
    // Fails if someone falls back to crediting every one when the cited
    // site is none of them.
    {
      rule: 'credits none when the cited site is none of them',
      domains: agentcheck,
      citedHosts: ['agentcheck-io.test'],
      expected: { kind: 'none', reason: 'no_cited_match' },
    },
    // Fails if someone stops crediting a lone competitor no site contradicts.
    {
      rule: 'credits a lone competitor when no site is cited',
      domains: ['agentcheck-dev.test'],
      citedHosts: [],
      expected: { kind: 'credited', domain: 'agentcheck-dev.test' },
    },
    // Fails if someone lets a lone competitor lose its credit to a cited
    // link that names no other product (decided 2026-11-23).
    {
      rule: 'credits a lone competitor when the line cites github.com',
      domains: ['agentcheck-dev.test'],
      citedHosts: ['github.com'],
      expected: { kind: 'credited', domain: 'agentcheck-dev.test' },
    },
    // Fails the same way for a file name read as a host.
    {
      rule: 'credits a lone competitor when the line names README.md',
      domains: ['agentcheck-dev.test'],
      citedHosts: ['readme.md'],
      expected: { kind: 'credited', domain: 'agentcheck-dev.test' },
    },
  ])('$rule', ({ domains, citedHosts, expected }) => {
    expect(runCredit({ domains, citedHosts })).toStrictEqual(expected);
  });
});

describe('directRunFeedbackDomains', () => {
  // Fails if run feedback stops extracting direct external domains from
  // citedHosts or leaks the company's own domain / generic code hosts.
  it('keeps external product domains and drops company and generic hosts', () => {
    expect(
      directRunFeedbackDomains({
        citedHosts: [
          'www.valyu.test',
          'docs.valyu.test',
          'lumora.test',
          'github.com',
          'registry.npmjs.org',
        ],
        company: {
          name: 'Lumora',
          domain: 'lumora.test',
        },
        ownDomains: new Set(),
      }),
    ).toEqual(['valyu.test']);
  });
});
