import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { createInngestRuns } from '../../src/adapters/inngest/run-status.js';
import { InngestRunStatusError } from '../../src/ports/inngest-runs.js';

/**
 * Inngest's "Get a function run" (`GET /v1/runs/{runID}`) against a local
 * stub answering in the shapes of Inngest's published v1 spec
 * (https://api-docs.inngest.com/api-specs/v1.json, read 2026-11-23).
 * Labelled examples, except two bodies captured from the Dev Server
 * (inngest/inngest:v1.22.0, 2026-11-23, both sent with HTTP 200): "a run
 * the Dev Server does not hold" and "a 200 error body for an invalid run
 * id" (captured for the id `not-a-ulid`; the row asks about `01KRUN`).
 */

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

interface Seen {
  path: string;
  authorization: string | undefined;
  env: string | undefined;
}

async function stub(status: number, body: string) {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    seen.push({
      path: request.url ?? '',
      authorization: request.headers.authorization,
      env: request.headers['x-inngest-env'] as string | undefined,
    });
    response.statusCode = status;
    response.setHeader('content-type', 'application/json');
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  const { port } = server.address() as AddressInfo;
  const runs = createInngestRuns({
    baseUrl: `http://127.0.0.1:${String(port)}`,
    signingKey: 'signkey-test-not-a-real-key',
    env: 'production',
  });
  return { runs, seen };
}

const run = (status: string, endedAt: string | null) =>
  JSON.stringify({
    data: {
      run_id: '01KRUN',
      run_started_at: '2026-11-23T10:00:00Z',
      ended_at: endedAt,
      status,
      function_id: 'argus-api-brand-vault-research',
      function_version: 3,
      environment_id: 'env',
    },
    metadata: { fetchedAt: '2026-11-23T11:00:00Z', cachedUntil: null },
  });

describe('the Inngest run status adapter', () => {
  // Fails if someone reads the status wrong, drops the ended time the sweep's
  // grace is measured from, or reads a 404 by its body: Inngest's own 404
  // example carries "status": 500, and a run it holds no record of is gone.
  it.each([
    {
      case: 'a running run',
      status: 200,
      body: run('Running', null),
      state: { kind: 'running' },
    },
    {
      case: 'a completed run, with its end',
      status: 200,
      body: run('Completed', '2026-11-23T10:30:00Z'),
      state: {
        kind: 'ended',
        status: 'completed',
        endedAt: new Date('2026-11-23T10:30:00Z'),
      },
    },
    {
      case: 'a cancelled run',
      status: 200,
      body: run('Cancelled', '2026-11-23T10:31:00Z'),
      state: {
        kind: 'ended',
        status: 'cancelled',
        endedAt: new Date('2026-11-23T10:31:00Z'),
      },
    },
    {
      case: 'a run Inngest does not hold',
      status: 404,
      body: JSON.stringify({ error: 'run not found', data: null, status: 500 }),
      state: { kind: 'not_found' },
    },
    {
      // The Dev Server's answer for a run it does not hold, captured from
      // inngest/inngest:v1.22.0 on 2026-11-23: the spec's 404 body, sent
      // with HTTP 200.
      case: 'a run the Dev Server does not hold, answered with HTTP 200',
      status: 200,
      body: JSON.stringify({
        error: 'Unable to load function run: 01KRUN',
        data: null,
        status: 500,
      }),
      state: { kind: 'not_found' },
    },
  ])('reads $case', async ({ status, body, state }) => {
    const { runs, seen } = await stub(status, body);
    expect(await runs.status('01KRUN')).toEqual(state);
    // Fails if someone drops the signing key or the environment.
    expect(seen).toEqual([
      {
        path: '/v1/runs/01KRUN',
        authorization: 'Bearer signkey-test-not-a-real-key',
        env: 'production',
      },
    ]);
  });

  // Fails if someone reads a broken answer as an ended or unknown run: a 500
  // is Inngest failing, retriable, and never "gone"; a body that is not a
  // run is ours to look at, not retriable.
  it.each([
    {
      case: 'a 500 with Inngest’s error body',
      status: 500,
      body: JSON.stringify({
        error: 'internal error',
        data: null,
        status: 500,
      }),
      retriable: true,
      message: 'Inngest answered HTTP 500: internal error',
    },
    {
      // Fails if someone reads the not-found body under a real 500 as gone.
      case: 'a 500 whose body is the not-found error',
      status: 500,
      body: JSON.stringify({
        error: 'Unable to load function run: 01KRUN',
        data: null,
        status: 500,
      }),
      retriable: true,
      message: 'Inngest answered HTTP 500: Unable to load function run: 01KRUN',
    },
    {
      // Fails if someone matches the message loosely: an error about
      // another run says nothing about this one.
      case: 'a 200 error body naming another run',
      status: 200,
      body: JSON.stringify({
        error: 'Unable to load function run: 01KOTHER',
        data: null,
        status: 500,
      }),
      retriable: false,
      message: "Inngest's answer did not match a function run",
    },
    {
      // The Dev Server's answer to a malformed id, captured 2026-11-23.
      case: 'a 200 error body for an invalid run id',
      status: 200,
      body: JSON.stringify({
        error: 'Invalid run ID: 01KRUN',
        data: null,
        status: 400,
      }),
      retriable: false,
      message: "Inngest's answer did not match a function run",
    },
    {
      case: 'a body that is not JSON',
      status: 200,
      body: '<html>gateway</html>',
      retriable: false,
      message: "Inngest's answer did not match a function run",
    },
  ])('fails by name on $case', async ({ status, body, retriable, message }) => {
    const { runs } = await stub(status, body);
    const error: unknown = await runs.status('01KRUN').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InngestRunStatusError);
    expect(error).toMatchObject({ retriable });
    expect((error as Error).message).toContain(message);
  });
});
