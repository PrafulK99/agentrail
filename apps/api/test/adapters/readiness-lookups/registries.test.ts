import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createRegistryLookups } from '../../../src/adapters/readiness-lookups/registries.js';

/**
 * `batchflow` 0.4.0 as npm's search for "Parallel" answered it on
 * 2026-11-17, trimmed to the fields the adapter reads: its homepage is a
 * list of one.
 */
const BATCHFLOW = {
  name: 'batchflow',
  description: 'Batch process collections in parallel or sequentially.',
  keywords: ['batch', 'flow', 'parallel'],
  publisher: { email: 'fixture-user-7@example.com', username: 'jp' },
  maintainers: [
    { email: 'fixture-user-7@example.com', username: 'jprichardson' },
  ],
  links: {
    homepage: ['http://jprichardson.github-com.test/node-batchflow/'],
    repository: 'git@github.com:jprichardson/node-batchflow.git',
    npm: 'https://www.npmjs.com/package/batchflow',
  },
};

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

/** npm's search, replayed: every request answered with `body`. */
async function npmAnswering(body: unknown): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () => new Promise((resolve) => server.close(() => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new TypeError('the replay server has no port');
  return `http://127.0.0.1:${String(address.port)}/`;
}

describe("npm's search", () => {
  // Fails if someone requires a package's homepage to be text again: one
  // package publishing a list failed the whole npm source for parallel.ai's
  // scan (2026-11-11).
  it('reads a package whose homepage is a list', async () => {
    const baseUrl = await npmAnswering({
      objects: [{ package: BATCHFLOW }],
    });
    const lookups = createRegistryLookups({
      requestTimeoutMs: 5_000,
      baseUrls: { npm: baseUrl },
    });

    const answer = await lookups.npm({
      domain: 'parallel.ai',
      brand: 'parallel',
    });

    expect(answer.packages).toEqual([
      expect.objectContaining({
        name: 'batchflow',
        homepage: 'http://jprichardson.github-com.test/node-batchflow/',
      }),
    ]);
  });

  // Fails if someone widens one authored field at a time again: npm checks
  // none of them, so a description or repository that is not text must not
  // fail the search either. Synthetic: no such record was captured.
  it('reads a package whose description and repository are not text', async () => {
    const baseUrl = await npmAnswering({
      objects: [
        {
          package: {
            ...BATCHFLOW,
            description: ['Batch process collections.'],
            links: { repository: { type: 'git', url: 'x' } },
          },
        },
      ],
    });
    const lookups = createRegistryLookups({
      requestTimeoutMs: 5_000,
      baseUrls: { npm: baseUrl },
    });

    const answer = await lookups.npm({
      domain: 'parallel.ai',
      brand: 'parallel',
    });

    expect(answer.packages).toEqual([
      expect.objectContaining({
        description: 'Batch process collections.',
        homepage: null,
        repository: null,
      }),
    ]);
  });
});

describe("the MCP Registry's search", () => {
  // Fails if someone reads only the first page again: the registry lists
  // servers by name, not by match, so a company's own can be on a later
  // page ("vercel" found 54 on 17 Nov 2026, Vercel's own the 48th). The
  // pages are mailer's recorded answer split in two after its third server,
  // with the cursor the registry names (`<name>:<version>`): synthetic.
  it('reads every page, each from where the one before ends', async () => {
    const recorded = JSON.parse(
      readFileSync(
        new URL(
          '../../fixtures/readiness-lookups/mcp-registry-search-mailer.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      servers: { server: { name: string; version: string } }[];
    };
    const third = recorded.servers[2]?.server;
    if (!third) throw new TypeError('the recording has fewer than 3 servers');
    const cursor = `${third.name}:${third.version}`;
    const asked: URLSearchParams[] = [];
    const server = createServer((request, response) => {
      const query = new URL(request.url ?? '', 'http://localhost').searchParams;
      asked.push(query);
      const first = query.get('cursor') === null;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          first
            ? {
                servers: recorded.servers.slice(0, 3),
                metadata: { nextCursor: cursor, count: 3 },
              }
            : {
                servers: recorded.servers.slice(3),
                metadata: { count: recorded.servers.length - 3 },
              },
        ),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    close = () => new Promise((resolve) => server.close(() => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new TypeError('the replay server has no port');

    const answer = await createRegistryLookups({
      requestTimeoutMs: 5_000,
      baseUrls: { mcpRegistry: `http://127.0.0.1:${String(address.port)}/` },
    })['mcp-registry']({ domain: 'mailer.test', brand: 'mailer' });

    expect(answer.servers.map(({ name }) => name)).toEqual(
      recorded.servers.map(({ server: s }) => s.name),
    );
    expect(asked.map((query) => query.get('cursor'))).toEqual([null, cursor]);
    expect(asked.every((query) => query.get('limit') === '100')).toBe(true);
  });

  // Fails if someone sends a name shorter than 3 characters as the search:
  // the registry refuses it with 422 ("search must contain at least 3
  // characters after trimming surrounding whitespace", asked 20 Nov 2026),
  // so every scan of v0.dev, t3.chat or s2.dev lost the lookup.
  it('searches a name shorter than 3 characters by its namespace', async () => {
    const asked: string[] = [];
    const server = createServer((request, response) => {
      const search =
        new URL(request.url ?? '', 'http://localhost').searchParams.get(
          'search',
        ) ?? '';
      asked.push(search);
      if (search.trim().length < 3) {
        response.writeHead(422, { 'content-type': 'application/problem+json' });
        response.end(
          JSON.stringify({
            title: 'Unprocessable Entity',
            status: 422,
            detail:
              'search must contain at least 3 characters after trimming surrounding whitespace',
          }),
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ servers: [], metadata: { count: 0 } }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    close = () => new Promise((resolve) => server.close(() => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new TypeError('the replay server has no port');

    const answer = await createRegistryLookups({
      requestTimeoutMs: 5_000,
      baseUrls: { mcpRegistry: `http://127.0.0.1:${String(address.port)}/` },
    })['mcp-registry']({ domain: 't3.chat', brand: 't3' });

    expect(asked).toEqual(['chat.t3']);
    expect(answer).toEqual({ search: 'chat.t3', servers: [] });
  });
});
