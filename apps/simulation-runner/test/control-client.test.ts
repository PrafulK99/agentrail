import type { SimulationReport } from '@agentrail/contracts';
import {
  SIMULATION_RUNNER_STAMP_HEADER,
  verifySimulationRunnerStamp,
} from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import { createControlClient } from '../src/claim/control-client.js';

/**
 * What the runner puts on the wire.
 *
 * The control plane now refuses every `/internal/simulations/*` call without
 * a valid stamp, and this is its only caller. A drift in the header name or a
 * stamp that stops being sent would fail every claim in the system -- every
 * runner host idle, every queued run stalled -- so the property is worth
 * pinning at the point where the request is built.
 *
 * `fetch` is injected, which is why this is a unit test: the boundary under
 * test is a header and a body, not a socket.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-its-runners';
const runnerId = 'runner-a/0193f8c2-1111-7000-8000-000000000001';

/** Answers each route with the smallest shape its own schema accepts. */
const ANSWERS: Readonly<Record<string, unknown>> = {
  '/internal/simulations/claim': {
    assignments: [],
    preparations: [],
    probes: [],
  },
  '/internal/simulations/heartbeat': {
    kind: 'held',
    leaseExpiresAt: '2026-09-22T10:01:00.000Z',
  },
  '/internal/simulations/report': { kind: 'recorded' },
};

function capturing() {
  const sent: Request[] = [];
  const client = createControlClient({
    baseUrl: 'http://control.test',
    requestTimeoutMs: 1_000,
    runnerSecret: secret,
    runnerId,
    fetch: (input, init) => {
      const request = new Request(input, init);
      sent.push(request);
      return Promise.resolve(
        new Response(JSON.stringify(ANSWERS[new URL(request.url).pathname]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    },
  });
  return { client, sent };
}

describe('what the runner sends the control plane', () => {
  it('stamps every call, under the name the control plane reads', async () => {
    const { client, sent } = capturing();

    await client.claim({
      runnerId,
      capacity: 1,
      egressAddress: null,
      canInspect: false,
    });
    await client.heartbeat({
      runnerId,
      executionId: '0193f8c2-e7c2-7000-8000-00000000c0de',
      stage: 'running',
      enteredAt: '2026-09-22T10:00:00.000Z',
    });

    expect(sent).toHaveLength(2);
    for (const request of sent) {
      const stamp = request.headers.get(SIMULATION_RUNNER_STAMP_HEADER);
      expect(stamp).not.toBeNull();
      expect(
        verifySimulationRunnerStamp({
          secret,
          stamp: stamp ?? '',
          now: new Date(),
          toleranceSeconds: 60,
        }),
      ).toStrictEqual({ kind: 'valid', runnerId });
    }
  });

  // Fails if someone stops advertising `acceptsNullNode: true` on inspection
  // `consent_button` requests (causing the API to treat this runner as an older
  // integer-only caller) or sends it on non-consent page requests.
  it('advertises acceptsNullNode: true on inspection consent_button requests and parses { node: null }', async () => {
    const bodies: unknown[] = [];
    const answers = [{ node: null }, { state: 'signed_in' }];
    let call = 0;
    const client = createControlClient({
      baseUrl: 'http://control.test',
      requestTimeoutMs: 1_000,
      runnerSecret: secret,
      runnerId,
      fetch: (_input, init) => {
        if (typeof init?.body !== 'string') {
          throw new Error('expected a JSON string body');
        }
        bodies.push(JSON.parse(init.body));
        const answer = answers[call];
        call += 1;
        return Promise.resolve(
          new Response(JSON.stringify(answer), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
    });
    const page = {
      url: 'https://app.example.com/oauth/consent',
      nodes: [{ n: 1, role: 'button', name: 'Approve' }],
    };

    expect(
      await client.inspectionPersona('0193f8c2-e7c2-7000-8000-00000000c0de', {
        purpose: 'consent_button',
        page,
      }),
    ).toEqual({ node: null });
    expect(
      await client.inspectionPersona('0193f8c2-e7c2-7000-8000-00000000c0de', {
        purpose: 'signed_in',
        page,
      }),
    ).toEqual({ state: 'signed_in' });

    expect(bodies).toEqual([
      { purpose: 'consent_button', page, acceptsNullNode: true },
      { purpose: 'signed_in', page },
    ]);
  });
});

describe('what the runner hears back', () => {
  const report: SimulationReport = {
    runnerId,
    executionId: '0193f8c2-e7c2-7000-8000-00000000c0de',
    ending: 'finished',
    endingCause: 'agent exited 0',
    endedAt: '2026-09-22T10:00:00.000Z',
    stages: [],
    artifacts: [],
    parts: {
      stream: { state: 'complete' },
      stderr: { state: 'complete' },
      session: { state: 'complete' },
      workspace: { state: 'complete' },
      diff: { state: 'complete' },
      network: { state: 'complete' },
      setup: { state: 'not_applicable' },
      state_read: { state: 'not_applicable' },
      browser: { state: 'not_applicable' },
    },
    cpus: 2,
    memoryBytes: '8263819264',
  };

  /**
   * Whether an ending is sent again depends on what the control plane
   * answered, so the answer has to survive the throw: a 4xx is refused for
   * good, and anything else may be answered differently next time.
   */
  it.each([
    [400, true],
    [503, false],
  ] as const)(
    'keeps the status of an answer that is not an outcome: %i',
    async (status, refused) => {
      const client = createControlClient({
        baseUrl: 'http://control.test',
        requestTimeoutMs: 1_000,
        runnerSecret: secret,
        runnerId,
        fetch: () => Promise.resolve(new Response(null, { status })),
      });

      await expect(client.report(report)).rejects.toMatchObject({
        status,
        refused,
      });
    },
  );
});
