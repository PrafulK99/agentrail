import type { WorkflowStep } from '@agentrail/contracts';
import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import {
  matchJourney,
  type AlertAttempt,
  type AlertJob,
} from '../../src/modules/journey-alerts/matcher.js';
import {
  actorOf,
  actorStepOf,
} from '../../src/modules/journey-linking/actors.js';
import { checkedName } from '../../src/modules/journey-linking/identity.js';
import {
  evaluateAttempt,
  type AttemptFact,
} from '../../src/modules/plugin-performance/evaluate-attempt.js';

/**
 * Characterization tests: each locks what the alert matcher, attempt
 * evaluation or actor naming does today in a case that is known to be wrong
 * or contested, so the change that fixes it flips exactly these assertions on
 * purpose rather than by accident. A test here that starts failing is the
 * signal to rewrite it as the fixed rule, not to restore the old behaviour.
 */

const HOST = 'api.example.com';
const START = 1_767_225_600_000;
const MINUTE = 60_000;
const FACT = '0196a1f2-7c3e-7a10-8b2d-4f5e6a7b8c9d';

function call(
  id: string,
  at: number,
  method: string,
  path: string,
  status: number,
  overrides: Record<string, unknown> = {},
): LinkageEvent {
  return linkageEventSchema.parse({
    schemaVersion: 1,
    id,
    tenant: 'workspace-a',
    surface: 'http',
    kind: 'http.request',
    start: START + at,
    end: START + at + 50,
    observedAt: START + at + 100,
    hashKeyId: null,
    clock: 'backend',
    emittedBy: 'other',
    resource: { serviceName: HOST, serviceInstanceId: null },
    span: null,
    session: null,
    http: {
      method,
      host: HOST,
      path,
      status,
      location: null,
      contentType: 'application/json',
      linksOut: [],
      requestBytes: null,
      responseBytes: null,
      tool: null,
    },
    actor: { egress: null, userAgent: 'synthetic-agent/1.0', client: null },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    redactions: [],
    ...overrides,
  });
}

function request(key: string, method: string, path: string): WorkflowStep {
  return {
    key,
    title: key,
    cites: [FACT],
    alternatives: [
      {
        key: `${key}_api`,
        surface: 'api',
        match: { kind: 'request', method, host: HOST, path },
      },
    ],
  };
}

const job = (id: string, steps: WorkflowStep[]): AlertJob => ({
  workflowId: `wf_${id}`,
  workflowVersionId: `wfv_${id}`,
  steps,
});

const agent = (steps: LinkageEvent[]) => ({ actorName: 'agent', steps });

describe('characterization: matchJourney', () => {
  // A shared last step alone cannot show which job the visitor started.
  it('finishes neither job on a single hit to the shared /done', () => {
    const invoice = job('invoice', [
      request('create_invoice', 'POST', '/invoices'),
      request('done', 'GET', '/done'),
    ]);
    const refund = job('refund', [
      request('create_refund', 'POST', '/refunds'),
      request('done', 'GET', '/done'),
    ]);
    expect(
      matchJourney(
        agent([call('done', 0, 'GET', '/done', 200)]),
        [invoice, refund],
        [],
      ),
    ).toEqual({ kind: 'evaluated', outcomes: [{ kind: 'none' }] });
  });

  // Locks current behaviour (to flip when disjoint ownership is resolved):
  // fails if someone counts a journey in a job when its calls are each owned
  // by two jobs and no job owns all of them. Ownership `[[A,B],[C,D]]` leaves
  // no covering job, `Math.min()` of nothing is `Infinity`, so no job counts
  // and the journey falls through to `none`.
  it('counts no job when each call is owned by a different pair of jobs', () => {
    const jobs = [
      job('a', [request('p', 'GET', '/p'), request('a_end', 'GET', '/a')]),
      job('b', [request('p', 'GET', '/p'), request('b_end', 'GET', '/b')]),
      job('c', [request('q', 'GET', '/q'), request('c_end', 'GET', '/c')]),
      job('d', [request('q', 'GET', '/q'), request('d_end', 'GET', '/d')]),
    ];
    expect(
      matchJourney(
        agent([
          call('p', 0, 'GET', '/p', 200),
          call('q', 1_000, 'GET', '/q', 200),
        ]),
        jobs,
        [],
      ),
    ).toEqual({ kind: 'evaluated', outcomes: [{ kind: 'none' }] });
  });
});

describe('characterization: a late production attempt correction', () => {
  const checkout = job('checkout', [
    request('create_order', 'POST', '/orders'),
    request('confirm_order', 'GET', '/orders/confirm'),
  ]);
  const steps = [
    call('start', 0, 'POST', '/orders', 201),
    call('confirm', 1_000, 'GET', '/orders/confirm', 200),
  ];
  const tracking = {
    observationSeconds: 30 * 60,
    correctionSeconds: 30 * 60,
    rules: {
      start: { eventName: 'order.started' },
      success: { eventName: 'order.completed' },
      failure: { eventName: 'order.failed' },
      progress: [],
    },
  };
  const start: AttemptFact = {
    eventId: 'start',
    eventName: 'order.started',
    role: 'start',
    occurredAt: START,
    receivedAt: START,
  };
  const success = (receivedAt: number): AttemptFact => ({
    eventId: 'success',
    eventName: 'order.completed',
    role: 'terminal',
    occurredAt: START + 50 * MINUTE,
    receivedAt: START + receivedAt,
  });
  const outcomeAt = (asOf: number, ...extraFacts: AttemptFact[]) => {
    const evaluation = evaluateAttempt({
      start,
      facts: [start, ...extraFacts],
      asOf: START + asOf,
      tracking,
    });
    const attempt: AlertAttempt = {
      workflowId: checkout.workflowId,
      startEventId: 'start',
      state: evaluation.state,
    };
    return {
      evaluation,
      match: matchJourney(agent(steps), [checkout], [attempt]),
    };
  };
  const stoppedQuiet = {
    kind: 'evaluated',
    outcomes: [
      {
        kind: 'job',
        workflowId: 'wf_checkout',
        workflowVersionId: 'wfv_checkout',
        result: 'stopped',
        stopKey: 'after:confirm_order',
        answer: 'unknown',
      },
    ],
  };

  // Locks current behaviour (to flip when an outcome written from an
  // `unknown` attempt is held until its correction window closes): fails if
  // someone stops `evaluateAttempt` from calling an attempt `unknown` as soon
  // as its observation window ends, or stops the matcher writing that as a
  // stop. At 35 minutes the journey, which every rule reads as finished, is
  // stopped "after the last step"; at 61 minutes the same attempt is
  // completed and the same journey is finished.
  it('stops a journey at 35 minutes that the same attempt finishes at 61', () => {
    const early = outcomeAt(35 * MINUTE);
    expect(early.evaluation).toMatchObject({
      state: 'unknown',
      nextEvaluationAt: START + 60 * MINUTE,
    });
    expect(early.match).toEqual(stoppedQuiet);

    const late = outcomeAt(61 * MINUTE, success(58 * MINUTE));
    expect(late.evaluation).toMatchObject({
      state: 'completed',
      completedWithinWindow: false,
      diagnostic: null,
    });
    expect(late.match).toEqual({
      kind: 'evaluated',
      outcomes: [
        {
          kind: 'job',
          workflowId: 'wf_checkout',
          workflowVersionId: 'wfv_checkout',
          result: 'finished',
        },
      ],
    });
  });

  // Locks current behaviour: fails if someone admits a terminal fact received
  // after the correction window. Received at 61 minutes, the success is late
  // evidence and the attempt stays `unknown`, so the journey stays stopped.
  it('keeps an attempt unknown when its success is received after the correction window', () => {
    const late = outcomeAt(61 * MINUTE, success(61 * MINUTE));
    expect(late.evaluation).toMatchObject({
      state: 'unknown',
      diagnostic: 'late_evidence',
      nextEvaluationAt: null,
    });
    expect(late.match).toEqual(stoppedQuiet);
  });
});

describe('characterization: client names, verified tokens and probes', () => {
  const codexToken = {
    kind: 'oauth_client',
    id: 'consent-1',
    actingUserId: 'user-1',
    client: 'https://chatgpt.com/oauth/codex/synthetic/client.json',
  } as const;

  // Fails if a declared MCP name outranks a verified OAuth client and
  // lets a real Codex call disappear into the probe bucket.
  it.each(['probe', 'mcp'])(
    'keeps a verified Codex token when the client calls itself %s',
    (client) => {
      const steps = [
        actorStepOf(
          call('call', 0, 'POST', '/mcp', 200, {
            surface: 'mcp',
            actor: { egress: null, userAgent: 'node', client },
            principal: codexToken,
          }),
          null,
        ),
      ];
      expect(actorOf(steps, (name) => checkedName(name, steps))).toEqual({
        kind: 'agent',
        name: 'Codex',
        basis: 'verified',
        signedIn: true,
      });
    },
  );

  // A client-supplied name cannot suppress production tracking.
  it.each(['completed', 'pending'] as const)(
    'honors a %s attempt on a probe-named journey',
    (state) => {
      const checkout = job('checkout', [
        request('create_order', 'POST', '/orders'),
      ]);
      expect(
        matchJourney(
          {
            actorName: 'probe',
            steps: [call('start', 0, 'POST', '/orders', 201)],
          },
          [checkout],
          [
            {
              workflowId: checkout.workflowId,
              startEventId: 'start',
              state,
            },
          ],
        ),
      ).toEqual(
        state === 'pending'
          ? { kind: 'evaluate_later' }
          : {
              kind: 'evaluated',
              outcomes: [
                {
                  kind: 'job',
                  workflowId: checkout.workflowId,
                  workflowVersionId: checkout.workflowVersionId,
                  result: 'finished',
                },
              ],
            },
      );
    },
  );
});
