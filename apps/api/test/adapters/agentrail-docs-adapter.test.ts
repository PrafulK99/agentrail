import { afterEach, expect, it, vi } from 'vitest';

import {
  AgentrailDocsUnreachableError,
  createAgentrailDocs,
} from '../../src/adapters/agentrail-docs/docs-adapter.js';

/**
 * The docs adapter with `fetch` answering in place of agentrail.co: the docs
 * origin is fixed, so no local server can stand in. Normal CI never calls the
 * docs.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

// Fails if someone turns a failed docs read back into the model's sentence
// alone: operators would never learn why docs-backed answers stopped.
it('docs that answer with a failure are handed to the reporter, with the address and status', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response('upstream down', { status: 503 }),
  );
  const reported: AgentrailDocsUnreachableError[] = [];
  const docs = createAgentrailDocs({
    unreachable: (error) => reported.push(error),
  });

  const answer = await docs.read('/guides/ask-agentrail');

  expect(answer).toEqual({
    kind: 'error',
    message: "Agentrail's docs could not be reached.",
  });
  expect(reported).toHaveLength(1);
  expect(reported[0]?.url).toBe(
    'https://www.agentrail.co/docs/guides/ask-agentrail.md',
  );
  expect(reported[0]?.status).toBe(503);
});

// Fails if someone reports a connection that never completed without its
// cause: the TypeError fetch raised is what says the network failed.
it('a read that never completes is reported with the error fetch raised', async () => {
  const dropped = new TypeError('fetch failed');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(dropped);
  const reported: AgentrailDocsUnreachableError[] = [];
  const docs = createAgentrailDocs({
    unreachable: (error) => reported.push(error),
  });

  await docs.list();

  expect(reported).toHaveLength(1);
  expect(reported[0]?.status).toBeNull();
  expect(reported[0]?.cause).toBe(dropped);
});
