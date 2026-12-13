import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

import { createParallelSearch } from '../../../src/adapters/readiness-lookups/parallel-search.js';
import { LookupProviderError } from '../../../src/ports/readiness-lookups.js';

/**
 * Parallel Search refusing the key, replaying its captured answer
 * (`fixtures/readiness-lookups/parallel-search-invalid-key.json`, captured
 * 2026-10-19 with a deliberately invalid key) from a local server.
 *
 * Fails if someone drops Parallel's code and sentence from the failure, so
 * the report says only "answered HTTP 401".
 */
it("keeps Parallel's code and sentence when it refuses the key", async () => {
  const body = readFileSync(
    new URL(
      '../../fixtures/readiness-lookups/parallel-search-invalid-key.json',
      import.meta.url,
    ),
    'utf8',
  );
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const failure = await createParallelSearch({
      apiKey: 'test-key',
      requestTimeoutMs: 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    })
      ['brand-search']({
        domain: 'mailer.test',
        brand: 'mailer',
        productTerm: null,
      })
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    expect(failure).toBeInstanceOf(LookupProviderError);
    expect(failure).toMatchObject({
      retriable: false,
      status: 401,
      failure: 'Parallel answered 401 16: Invalid API key (C.1)',
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
