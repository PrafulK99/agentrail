import { describe, expect, it } from 'vitest';

import {
  experienceFactsOf,
  MADE_UP_ADDRESS,
} from '../../src/modules/simulation-judging/run-facts.js';
import type {
  JudgedRecord,
  RecordStep,
} from '../../src/modules/simulation-judging/workflow-evaluation.js';
import type { RenderedRow } from '../../src/modules/simulations/session-rendering.js';
import {
  MAILER,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
} from '../support/brand-vault-snapshots.js';

/** Synthetic: Mailer's website at mailer.test, which no capture holds. */
const WEBSITE = { kind: 'website', key: 'mailer.test' } as const;
const snapshot = mailerSnapshot(
  [
    ...mailerFacts(),
    vaultFact(vaultFactId(0x301), WEBSITE, 'belongs_to', {}, MAILER.company),
    vaultFact(vaultFactId(0x302), WEBSITE, 'host', { host: 'mailer.test' }),
  ],
  [{ id: vaultFactId(0x300), ...WEBSITE }],
);

/**
 * The shape of prod run 01a1e8a2-4ea3-7b4c-a934-edc49f0472c6 on Mailer's
 * site: the agent reads a page that links real paths, then asks for a page at
 * an address it made up (a domain that does not exist) and gets a 404. Its
 * stored record was not readable here; the steps are as the run page and its
 * data points showed them.
 */
const page = (
  seq: number,
  path: string,
  status: number,
  output: string | null,
): Extract<RecordStep, { kind: 'request' }> => ({
  kind: 'request',
  seq,
  method: 'GET',
  host: 'mailer.test',
  path,
  status,
  output,
  url: `https://mailer.test${path}`,
  receivedBytes: output?.length ?? 0,
  browser: null,
});

const LISTING =
  '<!DOCTYPE html><html><head><title>Agent readiness</title></head><body><a href="/readiness/vercel-com.test">Vercel</a></body></html>';
const NOT_FOUND =
  '<!DOCTYPE html><html><head><title>Page not found · Mailer</title></head><body></body></html>';

function facts(steps: RecordStep[], rows: RenderedRow[] = []) {
  return factsWith(steps, [], rows);
}

function factsWith(
  steps: RecordStep[],
  webFetches: JudgedRecord['webFetches'],
  rows: RenderedRow[] = [],
) {
  const record: JudgedRecord = {
    runStartedAt: new Date('2026-11-17T08:31:53Z'),
    steps,
    networkRead: true,
    networkComplete: true,
    undecryptedHosts: new Set<string>(),
    stateRead: null,
    files: null,
    filesBefore: null,
    neededPerson: false,
    personActions: [],
    webFetches,
    pagesShown: [],
  };
  return experienceFactsOf(
    record,
    { steps: [], signals: [], outcome: 'undetermined' },
    snapshot,
    rows,
  ).failedSteps.map(({ seq, failureKind, note }) => ({
    seq,
    failureKind,
    note,
  }));
}

describe('a 404 page the agent asked for', () => {
  // Fails if someone blames the product for an address nothing showed the
  // agent: prod called the probe a "Product documentation problem".
  it('is not a problem when the agent made the address up', () => {
    expect(
      facts([
        page(20, '/readiness', 200, LISTING),
        page(108, '/readiness/nonexistent-zzz.example', 404, NOT_FOUND),
      ]),
    ).toEqual([
      { seq: 108, failureKind: 'not_a_problem', note: MADE_UP_ADDRESS },
    ]);
  });

  // Fails if someone stops reading what the product's own pages linked: a
  // broken link on its site is its problem.
  it('is a docs problem when a page the agent read linked it', () => {
    expect(
      facts([
        page(20, '/readiness', 200, LISTING),
        page(30, '/readiness/vercel-com.test', 404, NOT_FOUND),
      ]),
    ).toEqual([{ seq: 30, failureKind: 'product_docs_problem', note: null }]);
  });

  // Fails if someone reads only network bodies: a search result, a fetched
  // page or the ask itself can give the agent an address.
  it('is a docs problem when a tool output or the ask gave it', () => {
    const gave = (content: RenderedRow['content']): RenderedRow[] => [
      { seq: 5, at: '2026-11-17T08:32:00Z', kind: 'tools', content },
    ];
    for (const rows of [
      gave([
        {
          type: 'output',
          text: 'https://mailer.test/docs/send-with-nextjs — Send emails with Next.js',
          failed: false,
        },
      ]),
      gave([
        { type: 'user', text: 'Follow mailer.test/docs/send-with-nextjs' },
      ]),
    ]) {
      expect(
        facts([page(40, '/docs/send-with-nextjs', 404, NOT_FOUND)], rows),
      ).toEqual([{ seq: 40, failureKind: 'product_docs_problem', note: null }]);
    }
  });

  // Fails if someone takes the agent's own words as what led it there: it
  // writes the address before it asks for it.
  it('is not led there by the agent’s own message or call', () => {
    const rows: RenderedRow[] = [
      {
        seq: 100,
        at: '2026-11-17T08:36:00Z',
        kind: 'msg',
        content: [
          {
            type: 'message',
            text: 'Let me check /readiness/nonexistent-zzz.example for a 404.',
          },
          {
            type: 'call',
            tool: 'Bash',
            input: 'curl https://mailer.test/readiness/nonexistent-zzz.example',
          },
        ],
      },
    ];
    expect(
      facts(
        [page(108, '/readiness/nonexistent-zzz.example', 404, NOT_FOUND)],
        rows,
      ),
    ).toEqual([
      { seq: 108, failureKind: 'not_a_problem', note: MADE_UP_ADDRESS },
    ]);
  });
});

describe('a 404 the rule leaves to the code table', () => {
  // Fails if someone ignores a relative API path shown in an earlier response.
  it('keeps an API 404 a product API error when a response linked the path', () => {
    expect(
      facts([
        {
          kind: 'request',
          seq: 10,
          method: 'POST',
          host: 'api.mailer.test',
          path: '/emails',
          status: 200,
          output: '{"attachments":"4ef9a417/attachments"}',
          url: 'https://api.mailer.test/emails',
          receivedBytes: 38,
          browser: null,
        },
        {
          kind: 'request',
          seq: 11,
          method: 'GET',
          host: 'api.mailer.test',
          path: '/emails/4ef9a417/attachments',
          status: 404,
          output: null,
          url: 'https://api.mailer.test/emails/4ef9a417/attachments',
          receivedBytes: 0,
          browser: null,
        },
      ]),
    ).toEqual([{ seq: 11, failureKind: 'product_api_error', note: null }]);
  });

  // Fails if someone reads the browser's page loads as made up: the page
  // navigated there, the agent did not guess the URL with curl/fetch.
  it('keeps a browser page load 404 a docs problem', () => {
    expect(
      facts([
        { ...page(30, '/docs/broken-link', 404, null), browser: 'page_load' },
      ]),
    ).toEqual([{ seq: 30, failureKind: 'product_docs_problem', note: null }]);
  });

  // Fails if someone drops the redirect check: the product sent the agent
  // to the address that is not there.
  it('keeps a redirect to a missing page a docs problem', () => {
    expect(
      facts([
        page(40, '/docs/old', 301, null),
        page(40, '/docs/new', 404, NOT_FOUND),
      ]),
    ).toEqual([{ seq: 40, failureKind: 'product_docs_problem', note: null }]);
  });
});

describe('what counts as shown before a request', () => {
  // Fails if someone counts the command that sent the request as earlier:
  // curl prints the path it asked for (review).
  it('never counts what the request’s own command printed', () => {
    expect(
      facts([
        {
          kind: 'command',
          seq: 108,
          binary: 'curl',
          args: [
            '-sv',
            'https://mailer.test/readiness/nonexistent-zzz.example',
          ],
          output:
            '> GET /readiness/nonexistent-zzz.example HTTP/1.1\n< HTTP/1.1 404',
          succeeded: true,
        },
        page(108, '/readiness/nonexistent-zzz.example', 404, NOT_FOUND),
      ]),
    ).toEqual([
      { seq: 108, failureKind: 'not_a_problem', note: MADE_UP_ADDRESS },
    ]);
  });

  // Fails if someone matches only whole paths: a fetched page's relative
  // link, or a link without the trailing slash, still shows the address.
  it('counts a relative link and a missing trailing slash as shown', () => {
    const fetched = (text: string): RenderedRow[] => [
      {
        seq: 5,
        at: '2026-11-17T08:32:00Z',
        kind: 'web',
        content: [{ type: 'output', text, failed: false }],
      },
    ];
    expect(
      facts(
        [page(40, '/docs/quickstart', 404, NOT_FOUND)],
        fetched('[Quickstart](quickstart)'),
      ),
    ).toEqual([{ seq: 40, failureKind: 'product_docs_problem', note: null }]);
    expect(
      facts(
        [page(41, '/docs/send/', 404, NOT_FOUND)],
        fetched('See /docs/send for sending.'),
      ),
    ).toEqual([{ seq: 41, failureKind: 'product_docs_problem', note: null }]);
  });

  // Fails if someone stops stripping the trailing slash: the empty last part
  // of `/readiness/nonexistent/` would match any text at all.
  it('still finds a made-up address that ends in a slash', () => {
    expect(
      facts(
        [page(60, '/readiness/nonexistent/', 404, NOT_FOUND)],
        [
          {
            seq: 5,
            at: '2026-11-17T08:32:00Z',
            kind: 'web',
            content: [
              { type: 'output', text: 'Mailer pricing', failed: false },
            ],
          },
        ],
      ),
    ).toEqual([
      { seq: 60, failureKind: 'not_a_problem', note: MADE_UP_ADDRESS },
    ]);
  });

  // Fails if someone drops provider-side reads: Codex's web tool leaves the
  // page it read out of the record, links and all (validator).
  it('counts a page the agent’s web tool read on the host as shown', () => {
    expect(
      factsWith(
        [page(70, '/docs/broken-link', 404, NOT_FOUND)],
        [{ seq: 50, url: 'https://mailer.test/docs', until: 51, read: true }],
      ),
    ).toEqual([{ seq: 70, failureKind: 'product_docs_problem', note: null }]);
  });

  // Fails if someone lets a redirect that only added a trailing slash excuse
  // a made-up address: sites that add one would undo the rule.
  it('still finds a made-up address redirected only to add a slash', () => {
    expect(
      facts([
        page(80, '/readiness/nonexistent', 308, null),
        page(80, '/readiness/nonexistent/', 404, NOT_FOUND),
      ]),
    ).toEqual([
      { seq: 80, failureKind: 'not_a_problem', note: MADE_UP_ADDRESS },
    ]);
  });

  // Fails if someone reads only the step right before for a redirect: the
  // product may send the agent to another host.
  it('keeps a cross-host redirect to a missing page a docs problem', () => {
    expect(
      facts([
        { ...page(90, '/docs/x', 301, null), host: 'www.mailer.test' },
        page(90, '/docs/y', 404, NOT_FOUND),
      ]),
    ).toEqual([{ seq: 90, failureKind: 'product_docs_problem', note: null }]);
  });
});
