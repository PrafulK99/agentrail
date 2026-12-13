import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

/**
 * Which test rule an exchange matches, and a patch rule's new body
 * (`images/base/network-proxy/proxy_rules.py`), asked the way the addon asks
 * it. Dbcloud's docs stand in for a product.
 */

const SCRIPT = resolve(
  import.meta.dirname,
  '..',
  'images/base/network-proxy/proxy_rules.py',
);

const page = 'https://dbcloud.example/docs/guides/auth/quickstart';
const RULES = [
  {
    id: 'r1',
    kind: 'patch',
    method: 'GET',
    url: page,
    passages: [{ before: 'npm install dbcloud', after: 'npm i dbcloud' }],
  },
];

function asked(questions: readonly Record<string, unknown>[]): unknown[] {
  // -E -s, not -I: -I leaves the script's folder off the import path, and
  // proxy_rules.py imports site_hosts.py beside it, as mitmproxy loads it.
  const run = spawnSync('python3', ['-B', '-E', '-s', SCRIPT], {
    input: questions.map((question) => JSON.stringify(question)).join('\n'),
    encoding: 'utf8',
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return run.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
}

const match = (method: string, url: string) => ({
  ask: 'match',
  rules: RULES,
  method,
  url,
});

describe('which rule an exchange matches', () => {
  let answers: unknown[];
  beforeAll(() => {
    answers = asked([
      match('GET', `${page}?utm_source=x`),
      match('get', 'https://DBCLOUD.example/docs/guides/auth/quickstart'),
      match('GET', 'https://dbcloud.example:443/docs/guides/auth/quickstart'),
      match('POST', page),
    ]);
  });

  // Fails if someone compares the query when the rule has none: a page
  // fetched with a tracking query would reach the live product unedited.
  it('matches a page fetched with a query the rule does not name', () => {
    expect(answers[0]).toEqual('r1');
  });

  // Fails if someone compares the host as written: a client that sends the
  // host in capitals would miss the rule.
  it('compares the host without case', () => {
    expect(answers[1]).toEqual('r1');
  });

  // Fails if someone compares a patch rule's host with its port again: a
  // client that names the default port would miss the rule a route rule
  // already matched (both read the host as site_hosts.py does).
  it('compares the host without its port', () => {
    expect(answers[2]).toEqual('r1');
  });

  // Fails if someone drops the method from the match: a POST to the page's
  // address would be answered as the page.
  it('does not match another method', () => {
    expect(answers[3]).toEqual(null);
  });
});

describe("a patch rule's new body", () => {
  const patch = (body: string) => ({
    ask: 'patch',
    body,
    passages: [
      { before: 'npm install dbcloud', after: 'npm i dbcloud' },
      { before: 'Sign in', after: 'Log in' },
    ],
  });

  // Fails if someone applies the passages it found and skips the rest, or
  // replaces every occurrence: either would serve a page the edit never
  // described.
  it('applies only when every passage is found exactly once', () => {
    expect(
      asked([
        patch('Run npm install dbcloud, then Sign in.'),
        patch('Run npm install dbcloud, then Sign in. Sign in again.'),
        patch('Run npm install dbcloud.'),
      ]),
    ).toEqual(['Run npm i dbcloud, then Log in.', null, null]);
  });
});

describe('a route rule (PR checks)', () => {
  // Each side's identity route for its own build's tarball on pkg.pr.new:
  // mailer-node #1193's base and head.
  const routes = [
    {
      id: 'tar-b',
      kind: 'route',
      mode: 'apply',
      reach: true,
      host: 'pkg.pr.new',
      pathPrefix: '/mailer@1e4377d',
      to: 'https://pkg.pr.new',
    },
    {
      id: 'mcp',
      kind: 'route',
      mode: 'apply',
      reach: true,
      host: 'mcp.mailer.test',
      to: 'https://mailer-mcp-git-pr-12.vercel-app.test',
    },
  ];
  const routeMatch = (method: string, url: string) => ({
    ask: 'match',
    rules: routes,
    method,
    url,
  });

  // Fails if someone drops the path prefix from the match: a download of
  // another commit's build would count as reaching this side's build.
  it("matches only its own build's path", () => {
    expect(
      asked([
        routeMatch('GET', 'https://pkg.pr.new/mailer@1e4377d'),
        routeMatch('GET', 'https://pkg.pr.new/mailer@71df7e7'),
      ]),
    ).toEqual(['tar-b', null]);
  });

  // Fails if someone matches a path prefix as a bare string: a docs route
  // scoped to /docs would also send /docsearch to the preview.
  it('matches its path prefix and the paths under it, not a longer name', () => {
    const docs = [
      {
        id: 'docs',
        kind: 'route',
        mode: 'apply',
        reach: true,
        host: 'mailer.test',
        pathPrefix: '/docs',
        to: 'https://mailer-docs-git-pr-9.vercel-app.test',
      },
    ];
    const ask = (url: string) => ({
      ask: 'match',
      rules: docs,
      method: 'GET',
      url,
    });
    expect(
      asked([
        ask('https://mailer.test/docs'),
        ask('https://mailer.test/docs/send-with-nextjs'),
        ask('https://mailer.test/docsearch'),
      ]),
    ).toEqual(['docs', 'docs', null]);
  });

  // Fails if someone matches a route by method too: MCP over HTTP posts, so
  // a route that took only GETs would never send a tool call to the preview.
  it('matches any method on its host, with or without a port', () => {
    expect(
      asked([
        routeMatch('POST', 'https://mcp.mailer.test/mcp'),
        routeMatch('POST', 'https://mcp.mailer.test:443/mcp'),
      ]),
    ).toEqual(['mcp', 'mcp']);
  });
});
