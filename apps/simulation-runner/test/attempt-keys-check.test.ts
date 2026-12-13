import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  keysAcceptedProblem,
  keysLifetimeProblem,
  keysStopProblem,
} from '../images/discovery/attempt-keys-check.ts';

/**
 * A keys attempt's `done` (`images/discovery/attempt-keys-check.ts`; access
 * LLD §5.3). The exchange is the one the I1 AcmeBot record holds
 * (`agentrail/apps/api/test/fixtures/brand-discovery/attempt-records/acmebot/`), trimmed
 * to the fields read, with its masked bearer value back as an unmasked one,
 * as the recorder reads the record before upload. The key is made up.
 */

const KEY = 'acmebot-test-token-0195b2aa';

function line(seq: number, status: number, authorization: string): string {
  return JSON.stringify({
    seq,
    t: '2026-11-20T21:34:36.147Z',
    phase: 'agent',
    event: {
      type: 'exchange',
      request: {
        method: 'GET',
        url: 'https://acmebot.test/',
        headers: { 'user-agent': 'curl/8.5.0', authorization },
      },
      response: { status },
    },
  });
}

const NETWORK = [
  line(2, 200, `Bearer ${KEY}`),
  line(5, 200, `Basic ${Buffer.from(`${KEY}:`).toString('base64')}`),
  line(3, 401, `Bearer ${KEY}`),
  line(4, 200, 'Bearer someone-elses-token'),
].join('\n');

function done(seq: number, file = 'network') {
  return { result: 'done', mode: 'key_valid', accepted: { file, seq } };
}

describe('keysAcceptedProblem', () => {
  it('takes a 2xx on the surface whose request carried the key', () => {
    expect(
      keysAcceptedProblem({
        report: done(2),
        network: NETWORK,
        keys: [KEY],
        surfaceHosts: ['acmebot.test'],
      }),
    ).toBeNull();
  });

  it('refuses an accepted call the product answered 401', () => {
    expect(
      keysAcceptedProblem({
        report: done(3),
        network: NETWORK,
        keys: [KEY],
        surfaceHosts: ['acmebot.test'],
      }),
    ).toMatch(/answered 401/);
  });

  it('refuses a call that did not carry the key', () => {
    expect(
      keysAcceptedProblem({
        report: done(4),
        network: NETWORK,
        keys: [KEY],
        surfaceHosts: ['acmebot.test'],
      }),
    ).toMatch(/did not carry the key/);
  });

  it('refuses a call off the surface', () => {
    expect(
      keysAcceptedProblem({
        report: done(2),
        network: NETWORK,
        keys: [KEY],
        surfaceHosts: ['api.acmebot.test'],
      }),
    ).toMatch(/not the surface/);
  });

  it('refuses an accepted call cited from a page', () => {
    expect(
      keysAcceptedProblem({
        report: done(2, 'pages'),
        network: NETWORK,
        keys: [KEY],
        surfaceHosts: undefined,
      }),
    ).toMatch(/network\.jsonl/);
  });
  it('takes a key sent by Basic auth, as curl -u sends it', () => {
    expect(
      keysAcceptedProblem({
        report: done(5),
        network: NETWORK,
        keys: [KEY],
        surfaceHosts: ['acmebot.test'],
      }),
    ).toBeNull();
  });
});

/**
 * A keys `stopped` (the parent's ruling of 2026-11-20). The page-log lines
 * are JobBoard's keys attempt in the D1 validation stack (attempt
 * 01a1fbd6-faa9-7d4d-8f6a-08e39d951ce9), which stopped on two pages of
 * JobBoard's own docs, and Larder Kitchen's signed-in page from its keys
 * attempt (01a1fbd8-336d-7020-9f19-46c9bf66558f), each as recorded.
 */
const JOBBOARD_PAGES = [
  '{"seq":6,"t":"2026-11-21T02:02:34.655Z","targetId":"D8CD019EC5481C94AD02C81BAAE3C83D","event":"Page.frameNavigated","url":"https://jobboard.test/auth.md"}',
  '{"seq":12,"t":"2026-11-21T02:02:39.917Z","targetId":"D8CD019EC5481C94AD02C81BAAE3C83D","event":"Page.frameNavigated","url":"https://jobboard.test/docs/auth.md"}',
].join('\n');
const LARDER_PAGES =
  '{"seq":6,"t":"2026-11-21T02:03:39.574Z","targetId":"41964D23668A072BF1F1C3ACAABCA5CA","event":"Page.frameNavigated","url":"https://kitchen.larder.test/g/agentrail-test"}';

function stopped(...events: { file: string; seq: number }[]) {
  return {
    result: 'stopped',
    stoppedReason: 'other',
    steps: events.map((event) => ({
      action: 'read',
      where: '',
      saw: '',
      event,
    })),
  };
}

/** The host lists the keys task gives, per product, and no docs surface. */
function hosts(
  host: string,
  overrides: Partial<{
    signedInHost: string | undefined;
    docsPaths: string[] | undefined;
  }> = {},
) {
  return {
    stream: '',
    network: '',
    pages: '',
    signedInHost: undefined,
    productHosts: [host],
    surfaceHosts: [host],
    docsPaths: undefined,
    ...overrides,
  };
}

/**
 * Lines from real attempts, trimmed to the fields read: I1's Mailer attempt
 * opened mailer.test/docs; Agentrail dev's keys attempt
 * (01a1fbda-c272-7aed-93c3-7705ee881bb8) read its API's setup route and was
 * refused 401, and its MCP sign-in attempt (01a1fbe6-efde-7473-9834-691d3828bf0b)
 * was refused 401 on the MCP server; AcmeBot's (01a1fbd6-6b6d-728d-a5bb-0b433881e177) fetched a docs
 * page that answered 404.
 */
const MAILER_DOCS_PAGE =
  '{"seq":6,"t":"2026-11-20T21:32:34.826Z","targetId":"FEC7D00AEFD90C71C745EC51F51729AC","event":"Page.frameNavigated","url":"https://mailer.test/docs/introduction"}';
const AGENTRAIL_REFUSED =
  '{"seq":73,"t":"2026-11-21T02:06:43.874Z","phase":"agent","event":{"type":"exchange","request":{"method":"GET","url":"https://api-dev.useagentrail.test/v1/agent-setup"},"response":{"status":401}}}';
const AGENTRAIL_MCP_REFUSED =
  '{"seq":66,"t":"2026-11-21T02:19:55.455Z","phase":"agent","event":{"type":"exchange","request":{"method":"POST","url":"https://mcp-dev.useagentrail.test/mcp"},"response":{"status":401}}}';
const ACMEBOT_DOCS_404 =
  '{"seq":13,"t":"2026-11-21T02:01:53.896Z","phase":"agent","event":{"type":"exchange","request":{"method":"GET","url":"https://acmebot.test/docs/authentication"},"response":{"status":404}}}';

describe('keysStopProblem', () => {
  // Fails if someone takes a stop that cites only pages the agent read: the
  // product never refused anything.
  it("refuses JobBoard's stop on its own docs", () => {
    expect(
      keysStopProblem({
        ...hosts('jobboard.test'),
        report: stopped({ file: 'pages', seq: 6 }, { file: 'pages', seq: 12 }),
        pages: JOBBOARD_PAGES,
      }),
    ).toMatch(/not the product refusing/);
  });

  // Fails if someone refuses every page: a paid-plan wall shown in the
  // signed-in app is the product's answer.
  it('takes a stop shown on a page of the signed-in app', () => {
    expect(
      keysStopProblem({
        ...hosts('kitchen.larder.test', {
          signedInHost: 'kitchen.larder.test',
        }),
        report: stopped({ file: 'pages', seq: 6 }),
        pages: LARDER_PAGES,
      }),
    ).toBeNull();
  });

  // Fails if someone counts a page under the record's docs because it is on
  // the app's host: mailer.test/docs is not Mailer refusing.
  it('refuses a docs page beside the dashboard', () => {
    expect(
      keysStopProblem({
        ...hosts('mailer.test', {
          signedInHost: 'mailer.test',
          docsPaths: ['mailer.test/docs'],
        }),
        report: stopped({ file: 'pages', seq: 6 }),
        pages: MAILER_DOCS_PAGE,
      }),
    ).toMatch(/not the product refusing/);
  });

  // Fails if someone drops a read the product refused on its own API from
  // the answers.
  it("takes a read the surface's host refused", () => {
    expect(
      keysStopProblem({
        ...hosts('api-dev.useagentrail.test'),
        report: stopped({ file: 'network', seq: 73 }),
        network: AGENTRAIL_REFUSED,
      }),
    ).toBeNull();
  });

  // Fails if someone reads the keys task's host lists other than as the
  // report check's `isProductHost` does: a `*.` entry would admit no host
  // under it, and the API's refusal would not count.
  it('takes a refusal from a host under a `*.` surface entry', () => {
    expect(
      keysStopProblem({
        ...hosts('*.useagentrail.test'),
        report: stopped({ file: 'network', seq: 73 }),
        network: AGENTRAIL_REFUSED,
      }),
    ).toBeNull();
  });

  // Fails if someone compares a page with the record's docs keeping its
  // `www.`: research keys docs as `mailer.test/docs`, so a docs page on
  // www.mailer.test would count as the product refusing.
  it('refuses a docs page on the www. host', () => {
    expect(
      keysStopProblem({
        ...hosts('www.mailer.test', {
          signedInHost: 'www.mailer.test',
          docsPaths: ['mailer.test/docs'],
        }),
        report: stopped({ file: 'pages', seq: 6 }),
        pages: MAILER_DOCS_PAGE.replace(
          'https://mailer.test/',
          'https://www.mailer.test/',
        ),
      }),
    ).toMatch(/not the product refusing/);
  });

  // Fails if someone counts a refusal from another product host than the
  // surface's: the MCP server refusing says nothing about the API's keys.
  it("refuses a refusal from another product host than the surface's", () => {
    expect(
      keysStopProblem({
        ...hosts('api-dev.useagentrail.test'),
        productHosts: [
          'api-dev.useagentrail.test',
          'mcp-dev.useagentrail.test',
        ],
        report: stopped({ file: 'network', seq: 66 }),
        network: AGENTRAIL_MCP_REFUSED,
      }),
    ).toMatch(/not the product refusing/);
  });

  // Fails if someone reads a path-scoped product host by its host alone: a
  // product at github.com/acme/tool is not refused by github.com/other.
  it("takes a refusal under a shared host's product path, and none beside it", () => {
    const refused = (seq: number, url: string) =>
      JSON.stringify({
        seq,
        t: '2026-11-21T02:06:43.874Z',
        phase: 'agent',
        event: {
          type: 'exchange',
          request: { method: 'GET', url },
          response: { status: 403 },
        },
      });
    const onGithub = {
      ...hosts('github.com/acme/tool'),
      network: [
        refused(1, 'https://github.com/acme/tool/settings/keys'),
        refused(2, 'https://github.com/other/settings/keys'),
      ].join('\n'),
    };
    expect(
      keysStopProblem({
        ...onGithub,
        report: stopped({ file: 'network', seq: 1 }),
      }),
    ).toBeNull();
    expect(
      keysStopProblem({
        ...onGithub,
        report: stopped({ file: 'network', seq: 2 }),
      }),
    ).toMatch(/not the product refusing/);
  });

  // Fails if someone counts a docs page's 404 as the product refusing.
  it('refuses a docs 404', () => {
    expect(
      keysStopProblem({
        ...hosts('acmebot.test', { docsPaths: ['acmebot.test/docs'] }),
        report: stopped({ file: 'network', seq: 13 }),
        network: ACMEBOT_DOCS_404,
      }),
    ).toMatch(/not the product refusing/);
  });

  // The ShopCo attempt of checkpoint I1, as recorded: line 3 is the output of
  // the agent's `curl` (a Bash call, line 2); line 11 is the agent's own
  // words.
  const SHOPCO_STREAM = readFileSync(
    new URL(
      '../../api/test/fixtures/brand-discovery/attempt-records/shopco/stream.jsonl',
      import.meta.url,
    ),
    'utf8',
  );

  // Fails if someone takes any stream line: the agent could cite its own
  // words about the docs and stop as if the product had refused.
  it("refuses a stop citing the agent's own words", () => {
    expect(
      keysStopProblem({
        ...hosts('shopco.test'),
        report: stopped({ file: 'stream', seq: 11 }),
        stream: SHOPCO_STREAM,
      }),
    ).toMatch(/not the product refusing/);
  });

  // Fails if someone refuses a command's output: a CLI refusing a
  // non-interactive terminal is the product's answer (access LLD §17.4).
  it("takes a stop citing a command's output", () => {
    expect(
      keysStopProblem({
        ...hosts('shopco.test'),
        report: stopped({ file: 'stream', seq: 3 }),
        stream: SHOPCO_STREAM,
      }),
    ).toBeNull();
  });

  // Fails if someone holds a GitHub- or Google-only stop to the product
  // answer rule: there is no product answer to cite, and the API ends it as
  // ours (KEYS_SSO_ONLY_CAUSE), never as the product refusing.
  it('lets a GitHub- or Google-only stop through to the API', () => {
    expect(
      keysStopProblem({
        ...hosts('jobboard.test'),
        report: {
          ...stopped({ file: 'pages', seq: 6 }),
          stoppedReason: 'sso_only',
        },
        pages: JOBBOARD_PAGES,
      }),
    ).toBeNull();
  });
});

/**
 * The I2 checkpoint's Agentrail keys attempt (01a1fddc-461f-7eb9-8a91-
 * f2c582cd62eb, 2026-11-21) saved a token whose own answer was
 * {"token_type":"bearer","expires_in":300,"scope":"product:access"}; the key
 * itself is masked in the record, so a stand-in key carries the recorded
 * lifetime: as a JWT's exp - iat, and as an expires_in sent beside it.
 */
describe('keysLifetimeProblem', () => {
  const NOW = Date.parse('2026-11-21T11:29:21Z');
  const jwt = (payload: object) =>
    ['{"alg":"RS256"}', JSON.stringify(payload), 'signature']
      .map((part, index) =>
        index === 2 ? part : Buffer.from(part).toString('base64url'),
      )
      .join('.');
  const done = { result: 'done', mode: 'key_made' };

  // Fails if someone takes a five-minute sign-in token as a lasting key.
  it('refuses a key whose own exp is 300 seconds after it was issued', () => {
    const issued = NOW / 1000;
    expect(
      keysLifetimeProblem({
        report: done,
        network: '',
        handed: [],
        saved: [jwt({ iat: issued, exp: issued + 300 })],
      }),
    ).toMatch(/short_lived_token/);
  });

  // Fails if someone reads only a JWT's exp: an opaque token's lifetime is
  // the expires_in the product sent beside it.
  it('refuses a key the product sent with expires_in 300', () => {
    const key = 'agentrail-access-token-0195b2aa';
    const line = JSON.stringify({
      seq: 9,
      phase: 'agent',
      event: {
        type: 'exchange',
        request: {
          method: 'POST',
          url: 'https://api-dev.useagentrail.test/oauth2/token',
        },
        response: {
          status: 200,
          body: JSON.stringify({
            token_type: 'bearer',
            access_token: key,
            expires_in: 300,
            scope: 'product:access',
          }),
        },
      },
    });
    expect(
      keysLifetimeProblem({
        report: done,
        network: line,
        handed: [],
        saved: [key],
      }),
    ).toMatch(/5 minutes/);
  });

  // Fails if someone refuses every token: a key that lasts is a key.
  it('takes a key with no short lifetime in its answer', () => {
    expect(
      keysLifetimeProblem({
        report: done,
        network: '',
        handed: [],
        saved: [KEY, jwt({ iat: NOW / 1000, exp: NOW / 1000 + 90 * 86_400 })],
      }),
    ).toBeNull();
  });

  // Fails if someone judges a key made by the stale key it was handed: a
  // stored five-minute token, refused, replaced by a lasting key.
  it('judges a key made by what it saved, not the key it was handed', () => {
    const issued = NOW / 1000;
    const stale = jwt({ iat: issued, exp: issued + 300 });
    expect(
      keysLifetimeProblem({
        report: done,
        network: '',
        handed: [stale],
        saved: [KEY],
      }),
    ).toBeNull();
    expect(
      keysLifetimeProblem({
        report: { result: 'done', mode: 'key_valid' },
        network: '',
        handed: [stale],
        saved: [],
      }),
    ).toMatch(/short_lived_token/);
  });
});
