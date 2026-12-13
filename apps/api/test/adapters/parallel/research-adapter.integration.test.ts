import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createParallelAlternatives } from '../../../src/adapters/parallel/parallel-adapter.js';
import type { AlternativesQuestion } from '../../../src/ports/brand-research.js';
import { BrandResearchError } from '../../../src/ports/provider-failure.js';
import {
  readCapture,
  replay,
  type CapturedExchange,
} from '../research-replay.js';

/**
 * Parallel's Task API, replayed from the captures in `fixtures/parallel/`:
 * a created run (2026-09-22) and a refused key (2026-10-19), each kept as the
 * body Parallel answered, and the alternatives question's completed runs
 * (2026-11-20), each kept as the whole exchange.
 */

const body = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../fixtures/parallel/${name}.json`, import.meta.url),
      'utf8',
    ),
  );

const CREATED: CapturedExchange = {
  method: 'POST',
  path: '/v1/tasks/runs',
  status: 202,
  headers: {},
  body: body('run-created'),
};
const REFUSED: CapturedExchange = {
  method: 'POST',
  path: '/v1/tasks/runs',
  status: 401,
  headers: {},
  body: body('refused-key'),
};

const QUESTION: AlternativesQuestion = {
  company: { name: 'Mailer', domain: 'mailer.test' },
  line: {
    key: 'mailer',
    name: 'Mailer',
    description: null,
    category: null,
    need: null,
  },
  situations: [],
  otherLines: [],
  namedProduct: null,
  lines: [],
  processor: 'core',
};

const adapterFor = async (routes: Parameters<typeof replay>[0]) => {
  const server = await replay(routes);
  return {
    requests: server.requests,
    adapter: createParallelAlternatives({
      apiKey: 'fixture-key',
      baseUrl: server.baseUrl,
    }),
  };
};

describe('parallel research adapter', () => {
  // Fails if someone retries a create: Parallel has no idempotency key, so a
  // second POST after a dropped connection could start a second paid run.
  it('asks to create a run once, even when the connection drops', async () => {
    const { adapter, requests } = await adapterFor({
      'POST /v1/tasks/runs': [{ drop: true }, CREATED],
    });
    await expect(adapter.start(QUESTION)).rejects.toMatchObject({
      code: 'research_unavailable',
    });
    expect(
      requests.filter((request) => request.method === 'POST'),
    ).toHaveLength(1);
  });

  // Fails if someone treats a 401 as retriable: a refused key fails the same
  // way every time, and is fixed by changing configuration. Parallel's own
  // sentence and code stay in the message.
  it('reports a refused key as not configured', async () => {
    const { adapter } = await adapterFor({ 'POST /v1/tasks/runs': [REFUSED] });
    const error = await adapter
      .start(QUESTION)
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(BrandResearchError);
    expect(error).toMatchObject({
      provider: 'parallel',
      code: 'provider_not_configured',
      retriable: false,
      failure: 'Parallel answered HTTP 401: Invalid API key (C.1) (code 16)',
    });
  });

  // Buildrunner runners on pro (2026-11-20), trimmed to three alternatives:
  // Parallel's answer carries, per element, the pages it read and the
  // excerpts it read there. Fails if someone reads the sources from the
  // wrong basis entry (the list's, not the element's own), drops the
  // excerpts, or loses the maker page an alternative was given with.
  it('reads each alternative with its own pages and excerpts', async () => {
    const run = readCapture('parallel', 'alternatives-run-completed');
    const result = readCapture('parallel', 'alternatives-result');
    const { adapter } = await adapterFor({
      [`GET ${run.path}`]: [run],
      [`GET ${result.path}`]: [result],
    });
    const outcome = await adapter.poll('trun_00000000000000000000000000000002');
    if (outcome.kind !== 'answered') throw new Error(outcome.kind);
    expect(outcome.values.map(({ name, domain }) => [name, domain])).toEqual([
      ['RapidCI', 'rapidci.test'],
      ['Dockyard GitHub Actions runners', 'dockyard-dev.test'],
      ['Nimbus', 'nimbus.test'],
    ]);
    const [, dockyard] = outcome.values;
    expect(dockyard?.page).toBe(
      'https://dockyard-dev.test/docs/github-actions/overview',
    );
    // Each value's pages are its own element's citations, not the list's.
    const basis = (
      result.body as {
        output: { basis: { field: string; citations?: { url: string }[] }[] };
      }
    ).output.basis;
    outcome.values.forEach(({ sources }, index) => {
      const own = basis.find(
        ({ field }) => field === `alternatives.${String(index)}`,
      );
      expect(sources.map(({ url }) => url)).toEqual(
        (own?.citations ?? []).map(({ url }) => url),
      );
      expect(sources.length).toBeGreaterThan(0);
    });
    expect(
      outcome.values.every(({ sources }) =>
        sources.every(({ excerpts }) => excerpts.length > 0),
      ),
    ).toBe(true);
  });

  // JobBoard on pro (2026-11-20): no page weighs an alternative against it,
  // and Parallel answers an empty list. Fails if someone treats an empty
  // answer as a broken one: a question that answered "nothing" would read as
  // failed, and its line's stored alternatives would never be checked.
  it('reads an empty list as an answer', async () => {
    const empty = readCapture('parallel', 'alternatives-result-empty');
    // The poll is Buildrunner runners' captured `completed` reply with this
    // run's id put in; JobBoard's own poll was not kept.
    const completed = readCapture('parallel', 'alternatives-run-completed');
    const { adapter } = await adapterFor({
      'GET /v1/tasks/runs/trun_00000000000000000000000000000003': [
        {
          ...completed,
          path: '/v1/tasks/runs/trun_00000000000000000000000000000003',
          body: {
            ...(completed.body as object),
            run_id: 'trun_00000000000000000000000000000003',
          },
        },
      ],
      [`GET ${empty.path}`]: [empty],
    });
    expect(await adapter.poll('trun_00000000000000000000000000000003')).toEqual(
      {
        kind: 'answered',
        values: [],
      },
    );
  });
});
