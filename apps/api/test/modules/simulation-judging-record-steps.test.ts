import { readFileSync } from 'node:fs';

import type { SnapshotSurface, WorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { recordFromParts } from '../../src/modules/simulation-judging/record-steps.js';
import { surfacesOf } from '../../src/modules/simulation-judging/surfaces.js';
import { mcpServerName } from '../../src/modules/simulations/mcp-server-name.js';
import {
  experienceFactsOf,
  firstErrorLine,
  placeOf,
  repeatsOf,
} from '../../src/modules/simulation-judging/run-facts.js';
import {
  evaluateWorkflow,
  type RecordStep,
} from '../../src/modules/simulation-judging/workflow-evaluation.js';
import { mailerSnapshot } from '../support/brand-vault-snapshots.js';
import { shellWords } from '../../src/modules/simulations/journey-stages.js';

function captured(run: string, part: string): string {
  return readFileSync(
    new URL(`../fixtures/simulations/judging/${run}/${part}`, import.meta.url),
    'utf8',
  );
}

describe('the network part of a record', () => {
  // The October captures were written by the proxy before the phased one, as
  // #445's runner still writes them: connection and lookup lines with no
  // `phase` and no exchanges.
  //
  // Fails if someone requires `phase` on every line again, which fails the
  // judgment of every run this runner records, or counts this file as a
  // network read, which turns every request signal from unavailable into
  // "the agent never made the request".
  it.each([
    ['p4-codex', 'codex'],
    ['e3-claude-code', 'claude-code'],
  ])('reads %s’s connection log as no request evidence', (run, agent) => {
    const record = recordFromParts({
      agent,
      startedAt: new Date('2026-10-06T00:00:00Z'),
      stream: captured(run, 'stream.jsonl'),
      network: captured(run, 'network.jsonl'),
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      browserAddress: null,
      codexSessions: [],
      networkComplete: true,
    });

    expect(record.networkRead).toBe(false);
    expect(record.steps.filter((step) => step.kind === 'request')).toEqual([]);
  });
});

describe('the phased proxy’s requests as request signals', () => {
  // The captured record (fixture README): `mailer.test/robots.txt` answered
  // 200 with no key to place, and a client that trusts no CA opened TLS to
  // `dbcloud.example` twice, so the proxy could read neither.
  const record = recordFromParts({
    agent: 'codex',
    startedAt: new Date('2026-11-05T03:52:13.000Z'),
    stream: captured('p4-codex', 'stream.jsonl'),
    network: captured('phased-proxy', 'network.jsonl'),
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    browserAddress: null,
    codexSessions: [],
    networkComplete: true,
  });

  function verdictOf(host: string, path: string, of = record) {
    const content: WorkflowContent = {
      // Version 1 content as the reader returns it.
      schemaVersion: 2,
      job: null,
      writtenFrom: null,
      steps: [
        {
          key: 'call',
          title: 'Call the product',
          cites: ['00000000-0000-4000-8000-000000000001'],
          alternatives: [
            {
              key: 'api',
              surface: 'api',
              match: { kind: 'request', method: 'GET', host, path },
            },
          ],
        },
      ],
      results: [
        {
          key: 'called',
          title: 'The product answered',
          confirms: 'call',
          signals: [
            {
              kind: 'request',
              key: 'answered',
              method: 'GET',
              host,
              path,
              status: '2xx',
            },
          ],
        },
      ],
      claimKeys: [],
      seed: [],
    };
    return evaluateWorkflow(of, content).signals[0]?.verdict;
  }

  // Fails if someone counts only exchanges the proxy placed the key on
  // again: a signed API's requests, and a browser's with the test account's
  // cookies, need no swap, so a working workflow would read unavailable.
  it('counts a successful request that needed no key', () => {
    expect(verdictOf('mailer.test', '/robots.txt')).toBe('done');
  });

  // Fails if someone drops the connections the proxy could not read: a
  // pinned client's failure would read as the agent never making the
  // request, when it is our setup's (judging LLD, section 5.7).
  it('reads a request to a host the proxy could not decrypt as unavailable', () => {
    expect(verdictOf('dbcloud.example', '/v1/projects')).toBe('unavailable');
  });

  // Fails if someone drops the network file's completeness again: a request
  // lost when the proxy stopped early would read as never made (not done),
  // while one the partial file does show must still count.
  it.each([
    ['mailer.test', '/emails', 'unavailable'],
    ['mailer.test', '/robots.txt', 'done'],
  ])('reads %s%s in a file stored incomplete as %s', (host, path, verdict) => {
    const partial = recordFromParts({
      agent: 'codex',
      startedAt: new Date('2026-11-05T03:52:13.000Z'),
      stream: captured('p4-codex', 'stream.jsonl'),
      network: captured('phased-proxy', 'network.jsonl'),
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      browserAddress: null,
      codexSessions: [],
      networkComplete: false,
    });
    expect(verdictOf(host, path, partial)).toBe(verdict);
  });
});

describe('a command’s words', () => {
  // Fails if someone splits a command on whitespace again: a documented
  // `--subject "Order paid"` would then never match the agent's command.
  it.each([
    [
      'mailer emails send --subject "Order paid" --to a@b.example.com',
      [
        'mailer',
        'emails',
        'send',
        '--subject',
        'Order paid',
        '--to',
        'a@b.example.com',
      ],
    ],
    [
      "mailer emails send --html '<p>Paid</p>'",
      ['mailer', 'emails', 'send', '--html', '<p>Paid</p>'],
    ],
    [
      'mailer emails send --subject Order\\ paid',
      ['mailer', 'emails', 'send', '--subject', 'Order paid'],
    ],
    [
      'mailer emails send --subject "say \\"hi\\""',
      ['mailer', 'emails', 'send', '--subject', 'say "hi"'],
    ],
    [
      'mailer emails send --reply-to ""',
      ['mailer', 'emails', 'send', '--reply-to', ''],
    ],
    // A word that is only an escaped character is still a word.
    [
      'mailer emails send --subject \\& --to a@b.example.com',
      ['mailer', 'emails', 'send', '--subject', '&', '--to', 'a@b.example.com'],
    ],
  ])('reads %s', (command, words) => {
    expect(shellWords(command)).toEqual(words);
  });
});

describe('where a step happened, as run', () => {
  // Fails if someone stores a command's flags and values as its place, so
  // two runs failing at `mailer emails send` with different recipients
  // read as two problems, or drops a request's method.
  it.each([
    [
      {
        kind: 'request',
        seq: 4,
        method: 'post',
        host: 'api.mailer.test',
        path: '/emails',
        status: 422,
        output: null,
        url: 'https://api.mailer.test/emails',
        receivedBytes: 0,
        browser: null,
      },
      'POST api.mailer.test/emails',
    ],
    [
      {
        kind: 'command',
        seq: 5,
        binary: 'mailer',
        args: ['emails', 'send', '--to', 'a@b.example.com'],
        output: null,
        succeeded: false,
      },
      'mailer emails send',
    ],
    [
      {
        kind: 'command',
        seq: 6,
        binary: 'mailer',
        args: ['login'],
        output: null,
        succeeded: false,
      },
      'mailer login',
    ],
  ] as const)('places %o at %s', (step, place) => {
    expect(placeOf(step)).toBe(place);
  });
});

describe("an MCP server's calls", () => {
  const partsOf = (stream: string) => ({
    agent: 'claude-code',
    startedAt: new Date('2026-11-21T13:31:50Z'),
    stream,
    network: null,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    browserAddress: null,
    codexSessions: [],
    networkComplete: true,
  });
  const mcpCalls = (stream: string) =>
    recordFromParts(partsOf(stream)).steps.flatMap((step) =>
      step.kind === 'mcp_call'
        ? [{ server: step.server, tool: step.tool }]
        : [],
    );

  // A real job attempt on AcmeBot's MCP server (checkpoint 5, 2026-11-21),
  // configured when the agent's MCP server still went by its URL: Claude
  // Code named its tools mcp__https___mcp_acmebot_test_mcp__<tool>. Fails
  // if someone splits at the first "__" again (server "https"), or reads
  // the server back as anything but the name every reader compares with.
  it('reads a real attempt’s calls on the server its readers name', () => {
    const acmebot: SnapshotSurface = {
      kind: 'mcp_server',
      key: 'https://mcp.acmebot.test/mcp',
      facts: {},
    };
    expect(
      mcpCalls(
        readFileSync(
          new URL(
            '../fixtures/brand-discovery/attempt-records/acmebot-mcp-job/stream.jsonl',
            import.meta.url,
          ),
          'utf8',
        ),
      ),
    ).toEqual([
      { server: mcpServerName(acmebot), tool: 'add_answer' },
      { server: mcpServerName(acmebot), tool: 'add_answer' },
    ]);
  });

  // Fails if someone splits at the first "__" again: a server whose name
  // holds "__" (one named before names were made safe) would read as its
  // first word, with the rest of its name taken for the tool's.
  it('takes the longest configured name, underscores and all', () => {
    const line = (seq: number, event: unknown) =>
      JSON.stringify({ seq, t: '2026-11-21T13:31:52.000Z', event });
    const stream = [
      line(1, {
        type: 'system',
        subtype: 'init',
        mcp_servers: [
          { name: 'ledger', status: 'connected' },
          { name: 'ledger__line', status: 'connected' },
        ],
      }),
      line(2, {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'mcp__ledger__line__send_payout',
              input: {},
            },
          ],
        },
      }),
    ].join('\n');
    expect(mcpCalls(stream)).toEqual([
      { server: 'ledger_line', tool: 'send_payout' },
    ]);
  });
});

describe("a workflow's MCP step against a call", () => {
  // Fails if someone compares a workflow's server with the call's as
  // written: a workflow written while the agent's configuration used the
  // vault's own name ("Stripe") would never match a call on `stripe` again.
  // The second row fails too if someone reads a stored server without
  // the rename our own servers' names get: Agentrail's server, stored as
  // "Agentrail", is called as `agentrail_mcp`.
  it.each([
    ['Stripe', 'stripe'],
    ['Agentrail', 'agentrail_mcp'],
  ])('matches %s, stored before names were made safe', (stored, called) => {
    const record = {
      steps: [
        {
          kind: 'mcp_call' as const,
          seq: 4,
          server: called,
          tool: 'create_payment_link',
          succeeded: true,
        },
      ],
    };
    const content = {
      results: [],
      steps: [
        {
          key: 'create',
          title: 'Create a payment link',
          alternatives: [
            {
              key: 'mcp',
              surface: 'mcp_server',
              match: {
                kind: 'mcp_call',
                server: stored,
                tool: 'create_payment_link',
              },
            },
          ],
        },
      ],
    };
    expect(
      evaluateWorkflow(
        record as unknown as Parameters<typeof evaluateWorkflow>[0],
        content as unknown as WorkflowContent,
      ).steps[0],
    ).toMatchObject({ reached: true, seq: 4 });
  });
});

describe("a workflow's page step against a click", () => {
  // Fails if someone compares the control as written: Agentrail's grounded
  // step stored link "Simulations" (the role first, as the agent's report
  // wrote it) and all 3 known-good gate runs, which clicked "Simulations",
  // read as never reaching step 1. The second row fails if someone loosens
  // the match so that another control on the page passes.
  it.each([
    ['link "Simulations"', 'Simulations', true],
    ['link "Simulations"', 'Real traffic', false],
  ])('reads %s against a click on "%s"', (stored, clicked, reached) => {
    const record = {
      steps: [
        {
          kind: 'browser' as const,
          seq: 17,
          host: 'app-dev.useagentrail.test',
          path: '/analytics',
          action: clicked,
          succeeded: true,
        },
      ],
    };
    const content = {
      results: [],
      steps: [
        {
          key: 's1',
          title: 'Open simulation analytics',
          alternatives: [
            {
              key: 's1a',
              surface: 'web_app',
              match: {
                kind: 'browser',
                host: 'app-dev.useagentrail.test',
                path: '/analytics',
                action: stored,
              },
            },
          ],
        },
      ],
    };
    expect(
      evaluateWorkflow(
        record as unknown as Parameters<typeof evaluateWorkflow>[0],
        content as unknown as WorkflowContent,
      ).steps[0]?.reached,
    ).toBe(reached);
  });
});

describe('a workflow’s page step reached by the page its control opens', () => {
  // Agentrail's "Open the real traffic view": the click on "Real traffic"
  // opens /analytics?view=agent-tools. Two of its three known-good gate runs
  // had the click time out and typed that address instead.
  const content = {
    results: [],
    steps: [
      {
        key: 's1',
        title: 'Open the real traffic view',
        alternatives: [
          {
            key: 's1a',
            surface: 'web_app',
            match: {
              kind: 'browser',
              host: 'app-dev.useagentrail.test',
              path: '/analytics',
              action: 'Real traffic',
              leadsTo: '/analytics?view=agent-tools',
            },
          },
        ],
      },
    ],
  };
  // Fails if someone reads a page step only by its click (those runs read
  // as never reaching step 1), or lets another view of the same path count
  // (the simulations view would reach the real traffic step).
  it.each([
    ['https://app-dev.useagentrail.test/analytics?view=agent-tools', true],
    ['https://app-dev.useagentrail.test/analytics?view=simulations', false],
  ])('reads a run that showed %s as reached: %s', (url, reached) => {
    const record = {
      steps: [
        {
          kind: 'browser' as const,
          seq: 22,
          host: 'app-dev.useagentrail.test',
          path: '/analytics',
          action: 'Real traffic tab',
          succeeded: false,
        },
      ],
      pagesShown: [{ seq: 30, url, title: 'Agentrail', text: '' }],
    };
    expect(
      evaluateWorkflow(
        record as unknown as Parameters<typeof evaluateWorkflow>[0],
        content as unknown as WorkflowContent,
      ).steps[0]?.reached,
    ).toBe(reached);
  });
});

describe("judging's reading of an MCP server's calls", () => {
  // Fails if someone matches a call against the vault's `server_name`
  // facts again: a server with none, named by its URL in the vault, would
  // never be the product's, so its calls would count as somewhere else.
  it("places a call on the product's server by the name its agent was given", () => {
    const snapshot = structuredClone(mailerSnapshot());
    const product = snapshot.products[0]!;
    const server = product.surfaces.find(({ kind }) => kind === 'mcp_server')!;
    const facts = { ...server.facts };
    delete facts.server_name;
    const unnamed = { ...server, facts };
    product.surfaces = product.surfaces.map((one) =>
      one === server ? unnamed : one,
    );
    expect(
      surfacesOf(
        [
          {
            kind: 'mcp_call',
            seq: 4,
            server: mcpServerName(unnamed),
            tool: 'emails',
            succeeded: true,
          },
        ],
        snapshot,
      ),
    ).toEqual([{ surface: 'mcp_server', owner: { kind: 'workspace' } }]);
  });
});

describe('a failed step’s first error line', () => {
  // p4-codex's step 19 as captured: Codex ran the tests and vitest failed.
  const record = recordFromParts({
    agent: 'codex',
    startedAt: new Date('2026-10-06T00:00:00Z'),
    stream: captured('p4-codex', 'stream.jsonl'),
    network: null,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    browserAddress: null,
    codexSessions: [],
    networkComplete: true,
  });
  const vitest = record.steps.find(
    (step) => step.kind === 'command' && step.seq === 19,
  );
  const output = vitest?.kind === 'command' ? vitest.output : null;

  // Fails if someone stores the first line whatever it says ("Exit code 1"),
  // drops the lab's rule, or stops reading the output's first 3,000
  // characters, so Recommendations keys the problem by noise.
  it.each([
    [
      'the error vitest reported',
      output,
      'InvoiceEmailError: Email delivery could not be confirmed. Please try again.',
    ],
    [
      'the first non-empty line when none names an error',
      '\n> tally-nextjs@0.1.0 test\n> vitest run\n',
      '> tally-nextjs@0.1.0 test',
    ],
    ['nothing when it printed nothing', null, null],
  ])('keeps %s', (_case, text, line) => {
    expect(firstErrorLine(text)).toBe(line);
  });
});

describe('a state read’s assertion', () => {
  /**
   * Synthetic: a Mailer-shaped email list, one email sent before the run
   * and one after. The rule under test is our path and filter, not
   * Mailer's shape.
   */
  const body = JSON.stringify({
    data: [
      { id: 'old', status: 'failed', created_at: '2026-11-01T00:00:00Z' },
      { id: 'new', status: 'sent', created_at: '2026-11-05T04:00:00Z' },
    ],
  });

  /** One of the agent's own requests, as the proxy records it. */
  const exchange = (
    method: string,
    response: { status: number; body?: string } | null,
    url = 'https://api.mailer.test/emails',
  ) =>
    JSON.stringify({
      seq: 1,
      t: '2026-11-05T04:00:01Z',
      phase: 'agent',
      event: {
        type: 'exchange',
        request: { method, url },
        response,
        startedAt: '2026-11-05T04:00:00Z',
      },
    });
  /** The agent's own send: its response names the email. */
  const sent = (response: { status: number; body?: string } | null) =>
    exchange('POST', response);

  type Asserted = {
    readonly op: 'equals' | 'count' | 'exists';
    readonly path: string;
    readonly value?: string | number;
  };

  function verdictOf(
    assertion: Asserted | readonly Asserted[],
    network: string | null = sent({ status: 200, body: '{"id":"new"}' }),
    listed: string = body,
    otherWays: WorkflowContent['steps'][number]['alternatives'] = [],
  ) {
    const record = recordFromParts({
      agent: 'codex',
      startedAt: new Date('2026-11-05T03:52:13.000Z'),
      stream: captured('p4-codex', 'stream.jsonl'),
      network,
      stateRead: JSON.stringify([
        { key: 'emails', response: { status: 200, body: listed } },
      ]),
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      browserAddress: null,
      codexSessions: [],
      networkComplete: true,
    });
    const content: WorkflowContent = {
      // Version 1 content as the reader returns it.
      schemaVersion: 2,
      job: null,
      writtenFrom: null,
      steps: [
        {
          key: 'send',
          title: 'Send the email',
          cites: ['00000000-0000-4000-8000-000000000001'],
          alternatives: [
            {
              key: 'api',
              surface: 'api',
              match: {
                kind: 'request',
                method: 'POST',
                host: 'api.mailer.test',
                path: '/emails',
              },
            },
            ...otherWays,
          ],
        },
      ],
      results: [
        {
          key: 'sent',
          title: 'The email was sent',
          confirms: 'send',
          signals: [
            {
              kind: 'state_read',
              key: 'emails',
              request: {
                method: 'GET',
                host: 'api.mailer.test',
                path: '/emails',
              },
              assertions: [assertion].flat().map((one) => ({
                ...one,
                where: {
                  field: 'created_at',
                  createdAfterRunStart: true as const,
                },
              })),
            },
          ],
        },
      ],
      claimKeys: [],
      seed: [],
    };
    return evaluateWorkflow(record, content).signals[0]?.verdict;
  }

  // Fails if someone filters by `where` after reading the last field again:
  // each status string has no `created_at`, so every item would drop and a
  // newly sent email would read not done.
  it.each([
    [{ op: 'equals', path: 'data[].status', value: 'sent' } as const, 'done'],
    [{ op: 'count', path: 'data[]', value: 1 } as const, 'done'],
    [
      { op: 'equals', path: 'data[].status', value: 'failed' } as const,
      'not_done',
    ],
  ])('%o reads %s', (assertion, verdict) => {
    expect(verdictOf(assertion)).toBe(verdict);
  });

  // Fails if someone picks the run's item by time alone: a workspace's runs
  // share one test account, so the email another run sent at 04:00 would
  // read as done for a run that sent nothing -- a do-nothing gate run
  // passing -- and keyed runs could never run side by side.
  it('reads another run’s new item as not this run’s', () => {
    // Sent nothing, only listed the account, which shows the other run's
    // email: a do-nothing run beside a known-good one.
    expect(
      verdictOf(
        { op: 'count', path: 'data[]', value: 1 },
        exchange('GET', { status: 200, body }),
      ),
    ).toBe('not_done');
    expect(
      verdictOf(
        { op: 'count', path: 'data[]', value: 1 },
        sent({ status: 200, body: '{"id":"another"}' }),
      ),
    ).toBe('not_done');
  });

  // Fails if someone reads a new item as not this run's when the record may
  // not show everything the run made: its own send got a response the record
  // can't read, got none, or there is no network record (Greptile, #573).
  it.each([
    ['an unreadable response', sent({ status: 202 })],
    ['no response', sent(null)],
    ['no network record', null],
  ])('cannot say when the run’s own write left %s', (_name, network) => {
    expect(verdictOf({ op: 'count', path: 'data[]', value: 1 }, network)).toBe(
      'unavailable',
    );
  });

  // Fails if someone lets the run's provable items settle a count, an
  // equality or a match while another new item may be its own too: two sends,
  // one answered with the email's id and one with an empty 202, and the list
  // shows two new emails (Greptile, #573). An `exists` the run's own email
  // satisfies is settled either way.
  it('settles only an exists while another new item may be the run’s', () => {
    const two = JSON.stringify({
      data: [
        { id: 'new', status: 'sent', created_at: '2026-11-05T04:00:00Z' },
        { id: 'second', status: 'failed', created_at: '2026-11-05T04:01:00Z' },
      ],
    });
    const network = [
      sent({ status: 200, body: '{"id":"new"}' }),
      sent({ status: 202 }),
    ].join('\n');
    expect(
      verdictOf({ op: 'count', path: 'data[]', value: 1 }, network, two),
    ).toBe('unavailable');
    expect(
      verdictOf(
        { op: 'equals', path: 'data[].status', value: 'sent' },
        network,
        two,
      ),
    ).toBe('unavailable');
    expect(verdictOf({ op: 'exists', path: 'data[].id' }, network, two)).toBe(
      'done',
    );
  });

  // Fails if someone lets an unproven item hide what the run's own items
  // already prove: the run's own email failed, so "every email sent" can't
  // hold whatever the other new email is (Greptile, #573).
  it('keeps a failure the run’s own items prove while another may be its', () => {
    const own = JSON.stringify({
      data: [
        { id: 'new', status: 'failed', created_at: '2026-11-05T04:00:00Z' },
        { id: 'second', status: 'sent', created_at: '2026-11-05T04:01:00Z' },
      ],
    });
    const network = [
      sent({ status: 200, body: '{"id":"new"}' }),
      sent({ status: 202 }),
    ].join('\n');
    expect(
      verdictOf(
        { op: 'equals', path: 'data[].status', value: 'sent' },
        network,
        own,
      ),
    ).toBe('not_done');
    expect(
      verdictOf({ op: 'count', path: 'data[]', value: 0 }, network, own),
    ).toBe('not_done');
  });

  // Fails if someone counts every write's answer as what the run made again:
  // a remote MCP server's tools all answer a POST, so a run that only asked
  // a listing tool would name another run's new email and read done
  // (Greptile, #582).
  it('reads a listing answered to a POST as not the run’s own', () => {
    const listedByTool = exchange(
      'POST',
      { status: 200, body },
      'https://api.mailer.test/mcp',
    );
    expect(
      verdictOf({ op: 'count', path: 'data[]', value: 1 }, listedByTool),
    ).toBe('not_done');
  });

  // Fails if someone drops the doubt when the confirmed step was reached
  // another way: a run that sent its email from a CLI, whose answer the
  // record can't tie to an item, would read not done.
  it('cannot say when the step was reached another way', () => {
    expect(
      verdictOf(
        { op: 'count', path: 'data[]', value: 1 },
        exchange('GET', { status: 200, body }),
        body,
        [
          {
            key: 'cli',
            surface: 'cli',
            match: { kind: 'command', binary: '*', args: [] },
          },
        ],
      ),
    ).toBe('unavailable');
  });

  // Fails if someone reads only a field named `id` as an item's identity
  // again: a product naming its items `ref` would read the run's own new
  // email as another run's, so finished work would read not done
  // (Greptile, #582). A run that made nothing still reads not done.
  it('cannot say whose a new item is when it has no id', () => {
    const byRef = JSON.stringify({
      data: [
        { ref: 'new', status: 'sent', created_at: '2026-11-05T04:00:00Z' },
      ],
    });
    const count = { op: 'count', path: 'data[]', value: 1 } as const;
    expect(
      verdictOf(count, sent({ status: 200, body: '{"ref":"new"}' }), byRef),
    ).toBe('unavailable');
    expect(
      verdictOf(count, exchange('GET', { status: 200, body: byRef }), byRef),
    ).toBe('not_done');
  });

  // Fails if someone lets an unknown assertion outrank a failed one: the
  // run's own email failed, so the read fails whatever the count would say,
  // and a lower-trust signal must not decide it done (Greptile, #582).
  it('fails a read when one assertion fails and another is unknown', () => {
    const own = JSON.stringify({
      data: [
        { id: 'new', status: 'failed', created_at: '2026-11-05T04:00:00Z' },
        { id: 'second', status: 'sent', created_at: '2026-11-05T04:01:00Z' },
      ],
    });
    const network = [
      sent({ status: 200, body: '{"id":"new"}' }),
      sent({ status: 202 }),
    ].join('\n');
    expect(
      verdictOf(
        [
          { op: 'equals', path: 'data[].status', value: 'sent' },
          { op: 'count', path: 'data[]', value: 1 },
        ],
        network,
        own,
      ),
    ).toBe('not_done');
  });
});

describe('a repository key check', () => {
  // Fails if someone stops reading TOML again: a workflow that checks
  // `pyproject.toml` would throw in judging and its gate never finish.
  // Synthetic: the rule under test is our parse, not a product's file.
  it.each([
    ['mailer', 'done'],
    ['postmark', 'not_done'],
  ])('reads a TOML key holding %s as %s', (dependency, verdict) => {
    const record = recordFromParts({
      agent: 'codex',
      startedAt: new Date('2026-11-05T03:52:13.000Z'),
      stream: captured('p4-codex', 'stream.jsonl'),
      network: null,
      stateRead: null,
      files: new Map([
        [
          'pyproject.toml',
          `[project]\nname = "app"\nemail = "${dependency}"\n`,
        ],
      ]),
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      browserAddress: null,
      codexSessions: [],
      networkComplete: true,
    });
    const content: WorkflowContent = {
      // Version 1 content as the reader returns it.
      schemaVersion: 2,
      job: null,
      writtenFrom: null,
      steps: [],
      results: [
        {
          key: 'configured',
          title: 'Mailer is configured',
          confirms: 'configure',
          signals: [
            {
              kind: 'repo',
              key: 'pyproject',
              file: 'pyproject.toml',
              check: {
                kind: 'key_equals',
                format: 'toml',
                path: 'project.email',
                value: 'mailer',
              },
            },
          ],
        },
      ],
      claimKeys: [],
      seed: [],
    };
    expect(evaluateWorkflow(record, content).signals[0]?.verdict).toBe(verdict);
  });
});

describe('a command’s own result', () => {
  const record = recordFromParts({
    agent: 'claude-code',
    startedAt: new Date('2026-10-20T00:00:00.000Z'),
    stream: captured('p4-claude-code', 'stream.jsonl'),
    network: null,
    stateRead: null,
    files: null,
    filesBefore: null,
    simulatedUser: [],
    browserPages: null,
    browserCommands: null,
    browserAddress: null,
    codexSessions: [],
    networkComplete: true,
  });
  const resultsAt = (seq: number) =>
    record.steps.flatMap((step) =>
      step.kind === 'command' && step.seq === seq ? [step.succeeded] : [],
    );

  // Fails if someone copies the call's result onto every command of a
  // chain again: `npm install mailer 2>&1 | tail -3` reports tail's exit,
  // so a failed install would read as succeeded (and `npm test || true`
  // as a passing test); or nulls a lone command's own result.
  it.each([
    ['a pipe chain (seq 34)', 34, [null, null, null, null, null]],
    ['a lone command (seq 114)', 114, [true]],
  ])('%s', (_case, seq, results) => {
    expect(resultsAt(seq)).toEqual(results);
  });
  // Fails if someone counts a command whose own result the record doesn't
  // give as failed again: the install piped into tail (seq 34) would record
  // a failed check and could report "didn't get there".
  it('leaves a command signal with no known result unavailable', () => {
    const content: WorkflowContent = {
      // Version 1 content as the reader returns it.
      schemaVersion: 2,
      job: null,
      writtenFrom: null,
      steps: [],
      results: [
        {
          key: 'installed',
          title: 'Mailer is installed',
          confirms: 'install',
          signals: [
            {
              kind: 'command',
              key: 'install',
              binary: 'npm',
              args: ['install', 'mailer'],
            },
          ],
        },
      ],
      claimKeys: [],
      seed: [],
    };
    expect(evaluateWorkflow(record, content).signals[0]?.verdict).toBe(
      'unavailable',
    );
  });
});

describe('repeated steps', () => {
  const install = (seq: number, succeeded: boolean | null): RecordStep => ({
    kind: 'package_install',
    seq,
    registry: 'npm',
    package: 'mailer',
    succeeded,
  });

  // Fails if someone counts every install as succeeded again: a failed
  // `npm install mailer` retried successfully would count the useful retry
  // as waste (LLD, section 5.5).
  it.each([
    [
      'a failed install, then its retry',
      [install(3, false), install(5, true)],
      0,
    ],
    ['an install done twice', [install(3, true), install(5, true)], 1],
    [
      'an install whose result is unknown, then again',
      [install(3, null), install(5, true)],
      0,
    ],
  ])('%s', (_case, steps, repeats) => {
    expect(repeatsOf(steps)).toBe(repeats);
  });
});

describe('a Playwright MCP click as a browser step', () => {
  // Captured from local gate runs of a hand-made Buildrunner workflow
  // (2026-11-08): the agent opened the docs' quickstart and clicked its
  // "Instance Types" link. Claude Code wrote each click's stream line after
  // the click had run; the CDP command log holds the click itself.
  const record = (
    run: string,
    pages: string,
    options: { commands?: boolean; extraPage?: string } = {},
  ) =>
    recordFromParts({
      agent: 'claude-code',
      startedAt: new Date('2026-11-08T22:39:56Z'),
      stream: captured(run, 'stream.jsonl'),
      network: null,
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: captured(run, pages) + (options.extraPage ?? ''),
      browserCommands:
        options.commands === false ? null : captured(run, 'cdp-commands.jsonl'),
      browserAddress: null,
      codexSessions: [],
      networkComplete: false,
    }).steps.filter((step) => step.kind === 'browser');
  const quickstart = {
    kind: 'browser',
    seq: 12,
    eventId: 'stream:12:7',
    host: 'docs.buildrunner.test',
    path: '/introduction/quickstart',
  };

  // Run 01a1bd4a-7647. Fails if someone takes the page from the call's own
  // stream line (22:40:47): the click's navigation (22:40:41.8) comes first,
  // so the click reads as made on the page it opened and the step is never
  // reached.
  it('is on the page the click was made on, not the page it opened', () => {
    expect(record('buildrunner-browser', 'pages.jsonl')).toEqual([
      { ...quickstart, action: 'Instance Types', succeeded: true },
    ]);
  });

  // The same run with a page change while the agent was thinking: after the
  // line before the click (22:40:41.484), before the click's input
  // (22:40:41.623). Fails if someone takes the page as of the line before the
  // call: the click reads as made on the page the tab had left (review).
  it('is on a page the tab reached while the agent was thinking', () => {
    const redirect = `${JSON.stringify({
      seq: 99,
      t: '2026-11-08T22:40:41.550Z',
      event: 'Page.navigatedWithinDocument',
      url: 'https://docs.buildrunner.test/introduction/redirected',
    })}\n`;
    expect(
      record('buildrunner-browser', 'pages.jsonl', { extraPage: redirect }),
    ).toEqual([
      {
        ...quickstart,
        path: '/introduction/redirected',
        action: 'Instance Types',
        succeeded: true,
      },
    ]);
  });

  // Run 01a1bd4a-74bd: the click timed out after 5 seconds waiting for its
  // navigation, so Playwright MCP printed an error and no code, but the page
  // log shows the docs moving to Instance Types before the answer. Fails if
  // someone drops a call that errored, or keeps it only as an attempt: a
  // click that went through would leave the step unreached.
  it('counts a click that timed out but took effect as the action', () => {
    expect(record('buildrunner-browser-timeout', 'pages.jsonl')).toEqual([
      { ...quickstart, action: 'Instance Types', succeeded: true },
    ]);
  });

  // The same capture with the page log cut before the click, plus the
  // quickstart reloading while the click waited (22:40:45). Fails if any
  // navigation before the answer counts as the click's effect: a refresh or
  // another tab would credit a click that never landed (review).
  it('keeps a click that errored an attempt when the page only reloaded', () => {
    const reload = `${JSON.stringify({
      seq: 99,
      t: '2026-11-08T22:40:45.000Z',
      event: 'Page.frameNavigated',
      url: 'https://docs.buildrunner.test/introduction/quickstart',
    })}\n`;
    expect(
      record('buildrunner-browser-timeout', 'pages-before-click.jsonl', {
        extraPage: reload,
      }),
    ).toEqual([
      { ...quickstart, action: 'Instance Types link', succeeded: false },
    ]);
  });

  // The same capture with the page log cut before the click: nothing shows
  // an effect. Fails if someone drops a call that errored: the agent's try
  // leaves no step, and where the run stopped can't name it.
  it('records a click that errored with no effect as an attempt', () => {
    expect(
      record('buildrunner-browser-timeout', 'pages-before-click.jsonl'),
    ).toEqual([
      { ...quickstart, action: 'Instance Types link', succeeded: false },
    ]);
  });
});

describe('a browser step that failed, in the run facts', () => {
  // Fails if browser requests break adjacency, an agent request or command
  // is skipped, or a direct workflow match loses to the browser fallback.
  it.each([
    { intervening: 'browser traffic', direct: false, stepKey: 'send' },
    { intervening: 'request', direct: false, stepKey: null },
    { intervening: 'command', direct: false, stepKey: null },
    { intervening: 'browser traffic', direct: true, stepKey: 'approve' },
  ])(
    'attributes consent with $intervening (direct match: $direct)',
    ({ intervening, direct, stepKey }) => {
      const request = {
        kind: 'request',
        method: 'get',
        host: 'api.mailer.test',
        path: '/status',
        status: 200,
        output: null,
        url: 'https://api.mailer.test/status',
        receivedBytes: 0,
      } as const;
      const interveningSteps: RecordStep[] = [
        { ...request, seq: 3, browser: 'page_load' },
        { ...request, seq: 4, browser: 'subresource' },
      ];
      if (intervening === 'request') {
        interveningSteps.push({ ...request, seq: 5, browser: null });
      }
      if (intervening === 'command') {
        interveningSteps.push({
          kind: 'command',
          seq: 5,
          binary: 'pwd',
          args: [],
          output: null,
          succeeded: true,
        });
      }
      interveningSteps.push(
        {
          ...request,
          seq: 6,
          method: 'post',
          path: '/consent',
          url: 'https://api.mailer.test/consent',
          browser: 'page_load',
        },
        { ...request, seq: 6, browser: 'subresource' },
      );
      const facts = experienceFactsOf(
        {
          runStartedAt: new Date('2026-11-08T22:39:56Z'),
          steps: [
            {
              kind: 'request',
              seq: 1,
              method: 'post',
              host: 'api.mailer.test',
              path: '/emails',
              status: 500,
              output: null,
              url: 'https://api.mailer.test/emails',
              receivedBytes: 0,
              browser: null,
            },
            {
              kind: 'browser',
              seq: 2,
              host: 'api.mailer.test',
              path: '/emails',
              action: 'Send',
              succeeded: false,
            },
            ...interveningSteps,
          ],
          networkRead: true,
          networkComplete: true,
          undecryptedHosts: new Set<string>(),
          stateRead: null,
          files: null,
          filesBefore: null,
          neededPerson: true,
          personActions: [{ seq: 6, kind: 'approve_consent', url: null }],
          webFetches: [],
          pagesShown: [],
        },
        {
          steps: [
            {
              stepKey: 'send',
              reached: true,
              alternativeKey: 'send-web',
              seq: 2,
            },
            ...(direct
              ? [
                  {
                    stepKey: 'approve',
                    reached: true,
                    alternativeKey: 'approve-web',
                    seq: 6,
                  },
                ]
              : []),
          ],
          signals: [],
          outcome: 'didnt_get_there',
        },
        mailerSnapshot(),
        [],
      );

      expect(facts.neededPerson).toEqual([
        expect.objectContaining({ seq: 6, stepKey }),
      ]);
    },
  );

  // Fails if someone counts every browser step as succeeded again: a click
  // that errored with no effect would read as getting past the failed request
  // before it, so the dead end disappears (review).
  it('does not recover an earlier failure on its surface', () => {
    const facts = experienceFactsOf(
      {
        runStartedAt: new Date('2026-11-08T22:39:56Z'),
        steps: [
          {
            kind: 'request',
            seq: 1,
            method: 'post',
            host: 'api.mailer.test',
            path: '/emails',
            status: 500,
            output: null,
            url: 'https://api.mailer.test/emails',
            receivedBytes: 0,
            browser: null,
          },
          {
            kind: 'browser',
            seq: 2,
            host: 'api.mailer.test',
            path: '/emails',
            action: 'Send',
            succeeded: false,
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
      { steps: [], signals: [], outcome: 'undetermined' },
      mailerSnapshot(),
      [],
    );

    expect(facts.firstErrors).toEqual([
      expect.objectContaining({ seq: 1, recoveredInSteps: null }),
    ]);
  });
});

describe('a page step on a surface scoped to a path', () => {
  // Fails if someone reads a page's query as part of its path when finding
  // its surface: an open-source tool's repository page github.example.comm/acme/tool,
  // opened as ?tab=readme-ov-file, would read as no surface at all.
  it('finds the surface of a page whose address has a query', () => {
    const snapshot = {
      schemaVersion: 2,
      workspaceId: '5f0c7a8e-3b2d-4e19-8c6a-7d4e2b1a9f20',
      versionId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
      company: {
        key: 'acme.example',
        facts: {},
        surfaces: [],
        capabilities: [],
        plans: [],
        access_paths: [],
        markers: [],
        claims: [],
        situations: [],
      },
      products: [
        {
          key: 'tool',
          facts: {},
          surfaces: [
            {
              kind: 'website',
              key: 'github.example.comm/acme/tool',
              facts: {
                host: [
                  {
                    id: '0193a1b2-0000-7000-8000-000000000001',
                    status: 'accepted',
                    value: { host: 'github.example.comm', path: '/acme/tool' },
                  },
                ],
              },
            },
          ],
          capabilities: [],
          plans: [],
          access_paths: [],
          markers: [],
          claims: [],
          situations: [],
        },
      ],
      competitors: [],
    };
    const [placed] = surfacesOf(
      [
        {
          kind: 'browser',
          seq: 3,
          host: 'github.example.comm',
          path: '/acme/tool?tab=readme-ov-file',
          action: 'Releases',
          succeeded: true,
        },
      ],
      snapshot as unknown as Parameters<typeof surfacesOf>[1],
    );
    expect(placed).toMatchObject({ surface: 'website' });
  });

  // Fails if navigationsOf throws ERR_INVALID_URL on a blank/malformed page
  // navigation URL or if recordFromParts rejects streamed line arrays.
  it('skips invalid browser navigation URLs and accepts streamed JSONL line arrays', () => {
    const record = recordFromParts({
      agent: 'claude_code',
      startedAt: new Date('2026-11-29T04:50:00Z'),
      stream: [
        JSON.stringify({
          seq: 1,
          t: '2026-11-29T04:50:01Z',
          event: { type: 'assistant', message: { content: [] } },
        }),
      ],
      network: [],
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: [
        JSON.stringify({
          seq: 1,
          t: '2026-11-29T04:50:00Z',
          event: 'navigate',
          url: '',
        }),
        JSON.stringify({
          seq: 2,
          t: '2026-11-29T04:50:01Z',
          event: 'navigate',
          url: 'not-a-valid-url',
        }),
        JSON.stringify({
          seq: 3,
          t: '2026-11-29T04:50:02Z',
          event: 'navigate',
          url: 'https://quellio.test/dashboard',
        }),
      ],
      browserCommands: [],
      browserAddress: null,
      networkComplete: true,
      codexSessions: [],
    });
    expect(record.observability).toBe('partial_network');
    expect(record.steps).toEqual([]);
  });

  // Fails if exchangeToRequestStep calls new URL(exchange.request.url) without
  // checking URL.canParse first, throwing ERR_INVALID_URL on a malformed or
  // non-absolute exchange URL.
  it('skips recorded network exchanges with invalid URLs while keeping valid ones', () => {
    const record = recordFromParts({
      agent: 'claude_code',
      startedAt: new Date('2026-12-03T00:40:00Z'),
      stream: [
        JSON.stringify({
          seq: 1,
          t: '2026-12-03T00:40:01Z',
          event: { type: 'assistant', message: { content: [] } },
        }),
      ],
      network: [
        JSON.stringify({
          seq: 1,
          t: '2026-12-03T00:40:02Z',
          phase: 'agent',
          event: {
            type: 'exchange',
            startedAt: '2026-12-03T00:40:02Z',
            request: { method: 'GET', url: 'not-a-valid-url' },
            response: { status: 400 },
          },
        }),
        JSON.stringify({
          seq: 2,
          t: '2026-12-03T00:40:03Z',
          phase: 'agent',
          event: {
            type: 'exchange',
            startedAt: '2026-12-03T00:40:03Z',
            request: { method: 'GET', url: '' },
            response: { status: 400 },
          },
        }),
        JSON.stringify({
          seq: 3,
          t: '2026-12-03T00:40:04Z',
          phase: 'agent',
          event: {
            type: 'exchange',
            startedAt: '2026-12-03T00:40:04Z',
            request: { method: 'GET', url: 'https://api.example.com/v1/items' },
            response: { status: 200 },
          },
        }),
      ],
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: [],
      browserCommands: [],
      browserAddress: null,
      networkComplete: true,
      codexSessions: [],
    });

    const requests = record.steps.filter((step) => step.kind === 'request');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'GET',
      host: 'api.example.com',
      path: '/v1/items',
      status: 200,
    });
  });
});
