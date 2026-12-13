import { readFileSync } from 'node:fs';

import { readWorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { recordFromParts } from '../../../src/modules/simulation-judging/record-steps.js';
import { runGateChecks } from '../../../src/modules/workflows/gate-checks.js';
import {
  checksVerdict,
  failedAttempt,
  knownGoodFailedVerdict,
  nextAfterJudgments,
  nextAfterRecord,
  knownGoodFailure,
} from '../../../src/modules/workflows/gate-decision.js';
import type { GateRunJudgment } from '../../../src/modules/workflows/gate-service.js';
import { buildWorkflowContent } from '../../../src/modules/workflows/workflow-content.js';
import {
  MAILER_FACT,
  mailerSnapshot,
} from '../../support/brand-vault-snapshots.js';

const done = (steps: number): GateRunJudgment => ({
  kind: 'judged',
  done: true,
  productTouchingSteps: steps,
});
const notDone: GateRunJudgment = {
  kind: 'judged',
  done: false,
  productTouchingSteps: 1,
};
const pending: GateRunJudgment = { kind: 'pending' };
const repeats = (...judgments: GateRunJudgment[]) =>
  judgments.map((judgment, index) => ({
    runId: `run-k${String(index + 1)}`,
    judgment,
  }));

describe('nextAfterRecord (a proven version: its record is the known-good)', () => {
  // Fails if someone decides a proven version before its do-nothing run is
  // judged.
  it('waits for the do-nothing run', () => {
    expect(nextAfterRecord({ doNothing: pending })).toEqual({
      kind: 'pending',
    });
  });

  // Fails if someone lets a proven version pass when doing nothing reads
  // done too.
  it('fails when the do-nothing run read done', () => {
    expect(nextAfterRecord({ doNothing: done(0) })).toMatchObject({
      kind: 'verdict',
      verdict: { kind: 'needs_attention', reason: 'gate_failed' },
    });
  });

  // Fails if someone adds a known-good path: the proof's record is checked.
  it('checks the proof’s record otherwise', () => {
    expect(nextAfterRecord({ doNothing: notDone })).toEqual({ kind: 'check' });
  });
});

describe('nextAfterJudgments', () => {
  it.each([
    // Fails if someone reads a run with no judgment as a failed known-good:
    // the version must stay gating, not need attention.
    [
      'a known-good run has no judgment',
      repeats(done(5), pending, done(6)),
      notDone,
      { kind: 'pending' },
    ],
    // Fails if someone lets one failed repeat pass the gate.
    [
      'one known-good run did not do the job',
      repeats(done(5), notDone, done(6)),
      notDone,
      { kind: 'known_good_failed', runId: 'run-k2' },
    ],
    // Fails if someone drops the do-nothing half of the gate.
    [
      'the do-nothing run read done',
      repeats(done(5), done(5), done(5)),
      done(1),
      {
        kind: 'verdict',
        verdict: {
          kind: 'needs_attention',
          reason: 'gate_failed',
          statusReason:
            'The do-nothing run read done: the workflow can’t tell the work from nothing done.',
        },
      },
    ],
    // Fails if someone checks, and seeds the shortest path from, a longer repeat.
    [
      'every repeat did the job',
      repeats(done(7), done(5), done(6)),
      notDone,
      { kind: 'check', shortest: { runId: 'run-k2', steps: 5 } },
    ],
  ])('when %s', (_name, knownGood, doNothing, next) => {
    expect(nextAfterJudgments({ knownGood, doNothing })).toEqual(next);
  });
});

describe('checksVerdict', () => {
  // Fails if someone makes a version ready while a check's copy still reads done.
  it('fails the gate for a check that did not flip, and is ready when all did', () => {
    const shortest = { runId: 'run-k2', steps: 5 };
    expect(
      checksVerdict(
        [
          { check: 'cut_before_deciding', subject: null, flipped: true },
          { check: 'step_unreached', subject: 's2', flipped: false },
        ],
        shortest,
      ),
    ).toEqual({
      kind: 'needs_attention',
      reason: 'gate_failed',
      statusReason: 'Gate checks failed: a step no known-good run reached.',
    });
    expect(
      checksVerdict(
        [{ check: 'cut_before_deciding', subject: null, flipped: true }],
        shortest,
      ),
    ).toEqual({ kind: 'ready', shortest });
  });
});

describe('a known-good run that stopped', () => {
  const stoppedAt = (status: number) => ({
    position: 2,
    title: 'Send the email',
    attempt: { surface: 'api', operation: 'POST /emails', status },
  });

  // Fails if someone stops naming the step and the product's response in
  // the sentence an Admin reads.
  it('names the step and its failed request', () => {
    expect(knownGoodFailedVerdict(stoppedAt(404))).toEqual({
      kind: 'needs_attention',
      reason: 'known_good_failed',
      statusReason:
        'Known-good run stopped at step 2 "Send the email": POST /emails answered 404.',
    });
  });

  // Fails if someone narrows what the Brand Vault is told back to refused
  // operations: Buildrunner's Proof known-good got a 403 and was never
  // researched again (2026-11-09).
  it('tells the Brand Vault about every failed known-good', () => {
    expect(knownGoodFailure(stoppedAt(404))).toEqual({
      surface: 'api',
      operation: 'POST /emails',
      status: 404,
    });
    expect(knownGoodFailure(stoppedAt(403))).toEqual({
      surface: 'api',
      operation: 'POST /emails',
      status: 403,
    });
    expect(knownGoodFailure(null)).toEqual({
      surface: null,
      operation: null,
      status: null,
    });
  });
});

// Mailer's "Send an email": one step, POST https://api.mailer.test/emails.
const sendAnEmail = readWorkflowContent(
  buildWorkflowContent(mailerSnapshot(), {
    title: 'Send an email',
    steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
    results: [
      {
        title: 'An email was accepted',
        confirmsStep: 1,
        confirmedBy: MAILER_FACT.sendApi,
        readBack: null,
        repoFile: null,
      },
    ],
    seeds: [],
    starter: 'nextjs',
    personFirst: [],
    overlayFiles: [],
  }).content,
);
const request = (seq: number, host: string, path: string, status: number) => ({
  kind: 'request' as const,
  seq,
  method: 'POST',
  host,
  path,
  status,
  keyPlaced: true,
  output: null,
  url: `https://${host}${path}`,
  receivedBytes: 0,
  browser: null,
});

describe('removing a step event', () => {
  // Fails if someone removes only the first matched event: a known-good run
  // that retried the request still reaches the step, and the gate fails a
  // good workflow.
  it('reads a retried request as removed too', () => {
    const results = runGateChecks(
      {
        runStartedAt: new Date('2026-11-05T10:00:00Z'),
        steps: [
          request(1, 'api.mailer.test', '/emails', 500),
          request(2, 'api.mailer.test', '/emails', 200),
        ],
        networkRead: true,
        networkComplete: true,
        undecryptedHosts: new Set<string>(),
        stateRead: null,
        files: null,
        filesBefore: null,
        neededPerson: false,
        personActions: [],
        webFetches: [],
        pagesShown: [],
      },
      sendAnEmail,
    );
    expect(results.find(({ check }) => check === 'remove_step_event')).toEqual({
      check: 'remove_step_event',
      subject: 's1',
      flipped: true,
    });
  });
});

describe('erroring the deciding response', () => {
  // Fails if someone errors only the first matching success: a run that sent
  // POST /emails twice still reads done from the second, and the gate fails
  // a working workflow.
  it('errors every success the signal reads done from', () => {
    const results = runGateChecks(
      {
        runStartedAt: new Date('2026-11-05T10:00:00Z'),
        steps: [
          request(1, 'api.mailer.test', '/emails', 200),
          request(2, 'api.mailer.test', '/emails', 200),
        ],
        networkRead: true,
        networkComplete: true,
        undecryptedHosts: new Set<string>(),
        stateRead: null,
        files: null,
        filesBefore: null,
        neededPerson: false,
        personActions: [],
        webFetches: [],
        pagesShown: [],
      },
      sendAnEmail,
    );
    expect(results.find(({ check }) => check === 'error_response')).toEqual({
      check: 'error_response',
      subject: 'r1a',
      flipped: true,
    });
  });
});

describe('removing the documented output', () => {
  // Fails if someone removes the expected text from the deciding call only:
  // a known-good run that printed it twice still reads done from the second
  // call, and the gate fails a working workflow.
  it('removes it from every call that printed it', () => {
    const [result] = sendAnEmail.results;
    const printsTheId = {
      ...sendAnEmail,
      results: [
        {
          ...result!,
          signals: [
            {
              kind: 'output' as const,
              key: 'r1a',
              step: result!.confirms!,
              text: 'email accepted',
            },
          ],
        },
      ],
    };
    const results = runGateChecks(
      {
        runStartedAt: new Date('2026-11-05T10:00:00Z'),
        steps: [
          {
            ...request(1, 'api.mailer.test', '/emails', 200),
            output: 'email accepted',
          },
          {
            ...request(2, 'api.mailer.test', '/emails', 200),
            output: 'email accepted',
          },
        ],
        networkRead: true,
        networkComplete: true,
        undecryptedHosts: new Set<string>(),
        stateRead: null,
        files: null,
        filesBefore: null,
        neededPerson: false,
        personActions: [],
        webFetches: [],
        pagesShown: [],
      },
      printsTheId,
    );
    expect(results.find(({ check }) => check === 'output_removed')).toEqual({
      check: 'output_removed',
      subject: 'r1a',
      flipped: true,
    });
  });
});

describe('cutting the run before the work', () => {
  // Fails if someone keeps the finished files in the cut copy: a workflow
  // whose result is a file check would still read done, and the gate would
  // fail a good version.
  it('reads a file check as not done once the agent’s files are put back', () => {
    const [result] = sendAnEmail.results;
    const writesTheMailer = {
      ...sendAnEmail,
      results: [
        {
          ...result!,
          signals: [
            {
              kind: 'repo' as const,
              key: 'r1a',
              file: 'lib/mailer.ts',
              check: { kind: 'exists' as const },
            },
          ],
        },
      ],
    };
    const results = runGateChecks(
      {
        runStartedAt: new Date('2026-11-05T10:00:00Z'),
        steps: [request(1, 'api.mailer.test', '/emails', 200)],
        networkRead: true,
        networkComplete: true,
        undecryptedHosts: new Set<string>(),
        stateRead: null,
        files: new Map([['lib/mailer.ts', 'export {};\n']]),
        filesBefore: new Map([['lib/mailer.ts', null]]),
        neededPerson: false,
        personActions: [],
        webFetches: [],
        pagesShown: [],
      },
      writesTheMailer,
    );
    expect(
      results.find(({ check }) => check === 'cut_before_deciding'),
    ).toEqual({ check: 'cut_before_deciding', subject: null, flipped: true });
  });
});

describe('the failed attempt behind an unreached step', () => {
  const step = sendAnEmail.steps[0]!;
  it.each([
    // Fails if someone names any failure after the last reached step: a docs
    // page answering 404 would start a Brand Vault re-research for nothing.
    [
      'a docs page answering 404',
      [request(1, 'mailer.test', '/docs/send-email', 404)],
      null,
    ],
    // Fails if someone stops naming a refused request on the step's host.
    [
      'a refused request on the API host',
      [
        request(1, 'mailer.test', '/docs/send-email', 404),
        request(2, 'api.mailer.test', '/email', 404),
      ],
      { surface: 'api', operation: 'POST /email', status: 404 },
    ],
  ])('names %s', (_name, steps, attempt) => {
    expect(failedAttempt(steps, step, [])).toEqual(attempt);
  });
});

describe('a browser attempt that errored behind an unreached step', () => {
  // Buildrunner's hand-made docs workflow (2026-11-08): two known-good runs'
  // clicks on "Instance Types" timed out, so no step was reached.
  const openInstanceTypes = {
    key: 's1',
    title: 'Open Instance Types in Buildrunner’s docs',
    cites: ['01a1bcc0-daeb-7bc8-82eb-75b5e8d0f516'],
    alternatives: [
      {
        key: 's1a',
        surface: 'docs' as const,
        match: {
          kind: 'browser' as const,
          host: 'docs.buildrunner.test',
          path: '/introduction/quickstart',
          action: 'Instance Types',
        },
      },
    ],
  };

  // Fails if someone stops naming an errored browser action on the step's
  // host: the gate would say the run stopped there with no attempt, though
  // the agent tried the click.
  it('names the click the agent tried', () => {
    expect(
      failedAttempt(
        [
          {
            kind: 'browser',
            seq: 12,
            host: 'docs.buildrunner.test',
            path: '/introduction/quickstart',
            action: 'Instance Types link',
            succeeded: false,
          },
        ],
        openInstanceTypes,
        [],
      ),
    ).toEqual({
      surface: 'docs',
      operation:
        'Instance Types link on docs.buildrunner.test/introduction/quickstart',
      status: null,
    });
  });
});

describe('a page step reached through the page its control opens', () => {
  // Checkpoint 5's JobBoard "Find gigs" gate run (01a1ff55-e56d): its step
  // is "Browse open gigs" on jobboard.test/, leading to /gigs, and the run's
  // browser showed /gigs at seq 11 and 12.
  const FIXTURES = new URL(
    '../../fixtures/brand-discovery/attempt-records/jobboard-find-gigs-gate/',
    import.meta.url,
  );
  const file = (name: string) => readFileSync(new URL(name, FIXTURES), 'utf8');
  const record = recordFromParts({
    agent: 'claude-code',
    startedAt: new Date('2026-11-21T18:19:40Z'),
    stream: file('stream.jsonl'),
    network: null,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: file('pages.jsonl'),
    browserCommands: file('cdp-commands.jsonl'),
    networkComplete: false,
    browserAddress: file('address.txt').trim(),
    codexSessions: [],
  });
  const content = readWorkflowContent(JSON.parse(file('content.json')));

  // Fails if someone drops only the record steps at the matched seq again:
  // the page the control opened still reaches the step, the check never
  // ends, and the API hung at full CPU on every restart.
  it('reads the step unreached once its events and pages are gone', () => {
    expect(
      runGateChecks(record, content).find(
        ({ check }) => check === 'remove_step_event',
      ),
    ).toEqual({ check: 'remove_step_event', subject: 's1', flipped: true });
  });
});
