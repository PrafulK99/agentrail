import { describe, expect, it } from 'vitest';

import type {
  PartState,
  RecordParts,
  SimulationAssignment,
} from '@agentrail/contracts';

import {
  BROWSER_ENDED_EARLY,
  BROWSER_SCREENSHOTS_MISSING,
  decideParts,
  NETWORK_KILLED,
  PART_OF_RECORD_LOST,
  partsThatApply,
  SESSION_KILLED,
  SESSION_NEVER_COLLECTED,
  STATE_READ_NOT_WRITTEN,
  type PartsThatApply,
  type RecordObservations,
} from '../src/execution/record-parts.js';

/**
 * Which parts a run has, from its assignment, and what makes a record honest
 * about itself. A real run can show a failure or a hard kill, never the pair,
 * and never the case that matters most -- an agent that simply wrote nothing
 * about its own session, which is not a fault at all.
 *
 * The note is read by customers. What refused a file -- a disk, a store, a
 * path on the host -- is reported, never written into it.
 */

/**
 * The assignments are the runtime LLD's labelled examples (section 16):
 * `wf_create_payout`, a key swapped, one seed and one state read, no
 * browser; and `wf_send_invoice`, a browser and a stored login, no seeds and
 * no state reads (section 4.1).
 */
type Applicable = Pick<SimulationAssignment, 'proxy' | 'browserSetup'>;
const createPayout: Applicable = {
  proxy: {
    personaBaseUrl: 'http://gateway.test:3002/r/eyJ',
    productHosts: [],
    rules: [],
    keySwap: {
      placeholder: 'sk_test_Qm4v',
      value: 'sk_test_51Hx',
      hosts: ['api.ledgerline.test'],
    },
    seedRequests: [
      {
        method: 'POST',
        url: 'https://api.ledgerline.test/v1/recipients',
        headers: {
          authorization: 'Bearer sk_test_Qm4v',
          'content-type': 'application/json',
        },
        body: '{"name":"Test Contractor"}',
      },
    ],
    stateReads: [
      {
        key: 'r1a',
        method: 'GET',
        url: 'https://api.ledgerline.test/v1/payouts?limit=20',
        headers: { authorization: 'Bearer sk_test_Qm4v' },
      },
    ],
  },
};
const sendInvoice: Applicable = {
  browserSetup: 'playwright_mcp',
  proxy: {
    personaBaseUrl: 'http://gateway.test:3002/r/eyJ',
    productHosts: [],
    rules: [],
    signIn: {
      url: 'https://app.ledgerline.test/login',
      login: 'priya@ledgerline.test',
      password: 'a stored test password',
    },
    seedRequests: [],
    stateReads: [],
  },
};

describe('which parts a run has', () => {
  // Fails if someone makes `browser` apply to a run with no browser setup,
  // leaves `state_read` applicable with no state reads, or drops `setup` for
  // a run whose only setup is the key swap, the sign-in, the restore of a
  // saved state or a sign-in token's check.
  const cases: ReadonlyArray<readonly [string, Applicable, PartsThatApply]> = [
    [
      'wf_create_payout: a key, a seed, a state read, no browser',
      createPayout,
      { setup: true, state_read: true, browser: false },
    ],
    [
      'wf_send_invoice: a browser and a sign-in, no seeds or reads',
      sendInvoice,
      { setup: true, state_read: false, browser: true },
    ],
    [
      'wf_create_payout with only its key swapped',
      {
        proxy: { ...createPayout.proxy, seedRequests: [], stateReads: [] },
      },
      { setup: true, state_read: false, browser: false },
    ],
    [
      "Mailer's web app run, started from its saved state",
      {
        browserSetup: 'playwright_mcp',
        proxy: {
          personaBaseUrl: 'http://gateway.test:3002/r/eyJ',
          productHosts: [],
          rules: [],
          seedRequests: [],
          stateReads: [],
          browserState: {
            login: 'agentrail-dev+ws_mailer@agentmail.to',
            signedInUrl: 'https://mailer.test/emails',
            cookies: [],
            origins: [],
          },
        },
      },
      { setup: true, state_read: false, browser: true },
    ],
    [
      "AcmeBot's API run, its sign-in token checked",
      {
        proxy: {
          personaBaseUrl: 'http://gateway.test:3002/r/eyJ',
          productHosts: [],
          rules: [],
          seedRequests: [],
          stateReads: [],
          tokenCheck: {
            method: 'GET',
            url: 'https://api.acmebot.test/me',
            headers: { authorization: 'Bearer argus-placeholder' },
          },
        },
      },
      { setup: true, state_read: false, browser: false },
    ],
    [
      // An HMAC product: the key is in the agent's environment, which the
      // runner cannot see, and its workflows have no seeds or reads.
      'a signed product: nothing for the proxy to do',
      {
        proxy: {
          personaBaseUrl: 'http://gateway.test:3002/r/eyJ',
          productHosts: [],
          rules: [],
          seedRequests: [],
          stateReads: [],
        },
      },
      { setup: false, state_read: false, browser: false },
    ],
  ];

  it.each(cases)('%s', (_name, assignment, expected) => {
    expect(partsThatApply(assignment)).toEqual(expected);
  });
});

describe('deciding which parts of the record are complete', () => {
  const nothing: RecordObservations = {
    problems: [],
    killedBeforeCollecting: false,
    sessionNeverCollected: false,
    networkKilledAtGrace: false,
    stateReadNotWritten: false,
    browserEndedEarly: false,
    browserKilledAtGrace: false,
    browserRecordingFailed: false,
    networkLost: false,
    browserLost: false,
  };
  const complete: PartState = { state: 'complete' };
  const notApplicable: PartState = { state: 'not_applicable' };
  const incomplete = (note: string): PartState => ({
    state: 'incomplete',
    note,
  });
  const payout = partsThatApply(createPayout);
  const invoice = partsThatApply(sendInvoice);
  // wf_create_payout's parts: no browser.
  const parts = (changed: Partial<RecordParts> = {}): RecordParts => ({
    stream: complete,
    stderr: complete,
    session: complete,
    workspace: complete,
    diff: complete,
    network: complete,
    setup: complete,
    state_read: complete,
    browser: notApplicable,
    ...changed,
  });
  const lost = incomplete(PART_OF_RECORD_LOST);
  const everyPayoutPart = (state: PartState) =>
    parts({
      stream: state,
      stderr: state,
      session: state,
      workspace: state,
      diff: state,
      network: state,
      setup: state,
      state_read: state,
    });

  // Each row fails if someone changes the sentence a part gets, ties a
  // problem to the wrong part, or marks a part that does not apply.
  const cases: ReadonlyArray<
    readonly [string, PartsThatApply, RecordObservations, RecordParts]
  > = [
    ['everything was stored', payout, nothing, parts()],
    [
      'the agent wrote no session files of its own',
      // Indistinguishable from the row above on purpose: absence is not an
      // error, and recording it as one would make every honest run look
      // damaged.
      payout,
      nothing,
      parts(),
    ],
    [
      'several things went wrong, not tied to a part: every part the run has says so once, without their words',
      payout,
      {
        ...nothing,
        problems: [
          'event stream: ENOSPC',
          '/var/lib/argus/runs/e1/output/session: connection reset',
        ],
      },
      everyPayoutPart(lost),
    ],
    [
      'we killed it before it could copy its session out',
      payout,
      { ...nothing, killedBeforeCollecting: true },
      parts({ session: incomplete(SESSION_KILLED) }),
    ],
    [
      'something else ended it before its session was copied out',
      payout,
      { ...nothing, sessionNeverCollected: true },
      parts({ session: incomplete(SESSION_NEVER_COLLECTED) }),
    ],
    [
      'both say the session is missing, and the note says it once',
      payout,
      { ...nothing, killedBeforeCollecting: true, sessionNeverCollected: true },
      parts({ session: incomplete(SESSION_KILLED) }),
    ],
    [
      'the network proxy was killed before it wrote what was still open',
      payout,
      { ...nothing, networkKilledAtGrace: true },
      parts({ network: incomplete(NETWORK_KILLED) }),
    ],
    [
      'the state read failed: only its own part says so',
      payout,
      { ...nothing, stateReadNotWritten: true },
      parts({ state_read: incomplete(STATE_READ_NOT_WRITTEN) }),
    ],
    [
      'a sentence of its own and a lost file are both said',
      payout,
      { ...nothing, killedBeforeCollecting: true, problems: ['tar: EIO'] },
      {
        ...everyPayoutPart(lost),
        session: incomplete(`${SESSION_KILLED} ${PART_OF_RECORD_LOST}`),
      },
    ],
    [
      "wf_send_invoice's browser ended before the agent",
      invoice,
      { ...nothing, browserEndedEarly: true },
      {
        ...parts({ state_read: notApplicable }),
        browser: incomplete(BROWSER_ENDED_EARLY),
      },
    ],
    [
      "wf_send_invoice's recorder could not take a screenshot",
      invoice,
      { ...nothing, browserRecordingFailed: true },
      {
        ...parts({ state_read: notApplicable }),
        browser: incomplete(BROWSER_SCREENSHOTS_MISSING),
      },
    ],
    [
      'a browser observation on a run with no browser marks nothing',
      payout,
      { ...nothing, browserEndedEarly: true, browserKilledAtGrace: true },
      parts(),
    ],
  ];

  it.each(cases)('%s', (_name, applies, observed, expected) => {
    expect(decideParts(applies, observed)).toEqual(expected);
  });
});
