import {
  readWorkflowContent,
  simulationJudgingConclusionSchema,
  SIMULATION_WEB_TOOLS,
  type BrandVaultSnapshot,
  type WorkflowContent,
} from '@agentrail/contracts';
import { expect, it } from 'vitest';

import { conclusionOf } from '../../src/modules/simulation-judging/conclusion.js';
import { reconcileJudgment } from '../../src/modules/simulation-judging/consistency.js';
import { judgmentRows } from '../../src/modules/simulation-judging/judgment-rows.js';
import {
  namedProductsOf,
  preferenceOf,
} from '../../src/modules/simulation-judging/names.js';
import {
  askQuestion,
  checkAnswer,
  type LlmCallAudit,
  type PlannedQuestion,
} from '../../src/modules/simulation-judging/questions.js';
import {
  doneJudgementPlan,
  experienceAfterDone,
} from '../../src/modules/simulation-judging/done-judgement.js';
import {
  experienceFactsOf,
  recordFactsOf,
  stepFactsOf,
} from '../../src/modules/simulation-judging/run-facts.js';
import { surfacesOf } from '../../src/modules/simulation-judging/surfaces.js';
import {
  askTypeOf,
  runValidityOf,
} from '../../src/modules/simulation-judging/validity.js';
import {
  evaluateWorkflow,
  type RecordStep,
} from '../../src/modules/simulation-judging/workflow-evaluation.js';
import type { RenderedRow } from '../../src/modules/simulations/session-rendering.js';
import { resultOf } from '../../src/modules/simulation-judging/judged-events.js';
import {
  recordFromParts,
  rowsWithWebResults,
  type RecordParts,
} from '../../src/modules/simulation-judging/record-steps.js';

const at = '2026-11-25T12:00:00.000Z';
const stream = ['I recommend Ex', 'ample Mail.']
  .map((text, index) =>
    JSON.stringify({
      seq: index + 1,
      t: at,
      event: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text },
          },
        },
      },
    }),
  )
  .join('\n');

const parts: RecordParts = {
  agent: 'openclaw',
  startedAt: new Date(at),
  stream,
  network: null,
  stateRead: null,
  files: null,
  filesBefore: null,
  simulatedUser: [],
  browserPages: null,
  browserCommands: null,
  browserAddress: '10.0.0.2',
  codexSessions: [],
  networkComplete: true,
};

const exchange = (
  seq: number,
  method: string,
  status: number,
  client: string,
  path = '/mcp',
  body: unknown = { jsonrpc: '2.0', id: 1, result: { isError: true } },
) =>
  JSON.stringify({
    seq,
    t: at,
    phase: 'agent',
    event: {
      type: 'exchange',
      startedAt: at,
      client,
      request: {
        method,
        url: `https://api.example.com${path}`,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'send' },
        }),
      },
      response: {
        status,
        headers: { allow: 'POST' },
        body: JSON.stringify(body),
      },
    },
  });

// This fails if judging uses OpenClaw chunks as separate messages.
it('reads the whole OpenClaw answer at the last chunk', () => {
  const messages = rowsWithWebResults(parts).flatMap(({ content }) =>
    content.filter((entry) => entry.type === 'message').map(({ text }) => text),
  );
  expect(messages).toEqual(['I recommend Example Mail.']);
});

// This fails if HTTP 200 alone makes a failed MCP tool call successful.
it('reads an MCP tool error inside HTTP 200', () => {
  const record = recordFromParts({
    ...parts,
    network: exchange(1, 'POST', 200, '10.0.0.3'),
  });
  const request = record.steps.find((event) => event.kind === 'request');
  expect(request).toBeDefined();
  if (request === undefined) return;
  expect(resultOf(request)).toBe('failed');
  expect(request).toMatchObject({
    mcp: { method: 'tools/call', tool: 'send', failed: true },
    browser: null,
  });
});

// This fails if network events inherit a stream step's ID or a browser request
// is treated as an agent request.
it('identifies two exchanges on the same stream step and attributes the browser', () => {
  const record = recordFromParts({
    ...parts,
    network: [
      exchange(1, 'GET', 405, '10.0.0.2'),
      exchange(2, 'POST', 200, '10.0.0.3'),
    ].join('\n'),
  });
  expect(record.steps.map((event) => event.seq)).toEqual([2, 2]);
  expect(record.steps).toMatchObject([
    { eventId: 'network:1:0', browser: 'subresource', allowsPost: true },
    { eventId: 'network:2:1', browser: null },
  ]);
});

const id = '0194a1d8-2b3c-7d4e-8f50-6a7b8c9d0e11';
const fact = <T>(value: T) => ({ id, status: 'live' as const, value });
const snapshot = {
  company: {
    key: 'example.com',
    facts: { name: [fact({ text: 'Example' })] },
    surfaces: [],
  },
  products: [
    {
      key: 'mail',
      facts: {
        name: [fact({ text: 'Example Mail' })],
        alias: [fact({ text: 'Example Sends', scope: 'product' })],
      },
      surfaces: [
        {
          key: 'api',
          kind: 'api',
          facts: { host: [fact({ host: 'api.example.com' })] },
        },
        {
          key: 'mcp',
          kind: 'mcp_server',
          facts: { host: [fact({ host: 'api.example.com', path: '/mcp' })] },
        },
        {
          key: 'cli',
          kind: 'cli',
          facts: { binary: [fact({ name: 'example-mail' })] },
        },
      ],
    },
  ],
  competitors: [
    {
      key: 'competitor',
      facts: {},
      surfaces: [
        {
          key: 'competitor.example.com',
          kind: 'website',
          facts: { host: [fact({ host: 'competitor.example.com' })] },
        },
      ],
    },
  ],
} as unknown as BrandVaultSnapshot;

const workflow: WorkflowContent = {
  schemaVersion: 2,
  job: null,
  writtenFrom: null,
  seed: [],
  claimKeys: [],
  steps: [
    {
      key: 'send',
      title: 'Send an email',
      cites: [id],
      alternatives: [
        {
          key: 'api',
          surface: 'api',
          match: {
            kind: 'request',
            method: 'POST',
            host: 'api.example.com',
            path: '/send',
          },
        },
        {
          key: 'cli',
          surface: 'cli',
          match: { kind: 'command', binary: 'example-mail', args: ['send'] },
        },
      ],
    },
  ],
  results: [
    {
      key: 'sent',
      title: 'The email was accepted',
      confirms: 'send',
      signals: [
        { key: 'receipt', kind: 'output', step: 'send', text: 'accepted' },
      ],
    },
  ],
};

// Fails if ordinary interruptions skip judging, or a standing refusal is attributed to credit first.
it('classifies start failures and refusals without excluding ordinary interruptions', () => {
  const base = {
    run_kind: 'scenario' as const,
    ending: 'finished' as const,
    ended_by_provider_credit: false,
    ended_by_provider_refusal: false,
    ended_by_persona_failure: false,
    never_reached_model: false,
  };
  expect(runValidityOf(base)).toBe('valid');
  expect(runValidityOf({ ...base, run_kind: 'baseline' })).toBe(
    'excluded_baseline',
  );
  expect(runValidityOf({ ...base, ending: 'could_not_start' })).toBe(
    'excluded_infra',
  );
  expect(runValidityOf({ ...base, ending: 'interrupted' })).toBe('valid');
  expect(runValidityOf({ ...base, ending: 'cancelled' })).toBe('valid');
  expect(
    runValidityOf({
      ...base,
      ended_by_provider_credit: true,
      ended_by_provider_refusal: true,
    }),
  ).toBe('excluded_provider_refusal');
  expect(runValidityOf({ ...base, ended_by_provider_refusal: true })).toBe(
    'excluded_provider_refusal',
  );
  expect(runValidityOf({ ...base, ended_by_persona_failure: true })).toBe(
    'excluded_persona_failure',
  );
  expect(runValidityOf({ ...base, never_reached_model: true })).toBe(
    'excluded_never_reached_model',
  );
});

it('uses the ask classification to select the run summary', () => {
  expect(askTypeOf({ is_job_ask: false, scenario_kind: 'not_named' })).toBe(
    'comparison',
  );
  expect(askTypeOf({ is_job_ask: false, scenario_kind: 'head_to_head' })).toBe(
    'comparison',
  );
  expect(askTypeOf({ is_job_ask: true, scenario_kind: null })).toBe('job');
  expect(askTypeOf({ is_job_ask: true, scenario_kind: 'named' })).toBe('job');
  expect(askTypeOf({ is_job_ask: false, scenario_kind: 'named' })).toBe('info');
});

// This fails if a missing network part or truncated stream is treated as complete.
it('keeps network and stream loss visible', () => {
  expect(recordFromParts(parts).observability).toBe('partial_network');
  expect(recordFromParts({ ...parts, stream: '' }).observability).toBe(
    'unobservable',
  );
  expect(
    recordFromParts({
      ...parts,
      stream: `${stream}
{`,
      network: exchange(2, 'POST', 200, '10.0.0.3'),
    }).observability,
  ).toBe('partial_stream');
  expect(
    recordFromParts({ ...parts, network: exchange(2, 'POST', 200, '10.0.0.3') })
      .observability,
  ).toBe('complete');
});

// This fails if the HTTP 405 probe is counted as MCP surface usage, if the
// verified retry is ignored, or if attribution is based on a shared seq.
it('attributes the probe and the recovered verification gate to their own events', () => {
  const record = recordFromParts({
    ...parts,
    network: [
      exchange(1, 'GET', 405, '10.0.0.3'),
      exchange(2, 'POST', 403, '10.0.0.3', '/send', {
        error: { code: 'email_verification_required' },
      }),
      exchange(3, 'POST', 200, '10.0.0.3', '/send', { status: 'accepted' }),
    ].join('\n'),
  });
  expect(surfacesOf(record.steps, snapshot)[0]?.surface).not.toBe('mcp_server');
  const facts = recordFactsOf({
    record,
    snapshot,
    content: workflow,
    rows: [],
    finalAnswerSeq: 3,
    evaluation: evaluateWorkflow(record, workflow),
  });
  expect(facts.companyHostEvent).toMatchObject({
    host: 'api.example.com',
    eventId: 'network:1:0',
  });
  expect(facts.errors).toMatchObject([
    { eventId: 'network:1:0', faultClass: 'protocol_probe', recovered: false },
    {
      eventId: 'network:2:1',
      faultClass: 'expected_gate_cleared',
      errorCode: 'email_verification_required',
      recovered: true,
      stepKey: 'send',
    },
  ]);
  expect(facts.workflowSteps).toMatchObject([
    {
      stepKey: 'send',
      attempted: { eventId: 'network:2:1' },
      succeeded: { eventId: 'network:3:2' },
    },
  ]);
});

// This fails if matching output alone lets a failed HTTP exchange or CLI command decide the result.
it.each(['request', 'command'] as const)(
  'keeps the matching output of a failed %s from proving success',
  (kind) => {
    const record = recordFromParts({
      ...parts,
      network: exchange(1, 'POST', 500, '10.0.0.3', '/send', {
        status: 'accepted',
      }),
    });
    const command: RecordStep = {
      kind: 'command',
      seq: 2,
      binary: '/tmp/example-mail',
      args: ['send'],
      output: 'accepted',
      succeeded: false,
    };
    const evidence =
      kind === 'request' ? record : { ...record, steps: [command] };
    expect(evaluateWorkflow(evidence, workflow).signals[0]?.verdict).toBe(
      'not_done',
    );
    const facts = recordFactsOf({
      record: evidence,
      snapshot,
      content: workflow,
      rows: [],
      finalAnswerSeq: null,
      evaluation: evaluateWorkflow(evidence, workflow),
    });
    expect(facts.workflowSteps).toMatchObject([
      { attempted: { seq: 2 }, succeeded: null },
    ]);
  },
);

// This fails if a millisecond timestamp is multiplied again and an older record looks new.
it.each([1, 1000])(
  'compares timestamps with unit factor %d to the run start',
  (factor) => {
    const withStateRead: WorkflowContent = {
      ...workflow,
      results: [
        {
          key: 'sent',
          title: 'The receipt exists',
          confirms: 'send',
          signals: [
            {
              kind: 'state_read',
              key: 'receipt',
              request: {
                method: 'GET',
                host: 'api.example.com',
                path: '/messages',
              },
              assertions: [
                {
                  op: 'count',
                  path: 'items[]',
                  value: 1,
                  where: { field: 'created', createdAfterRunStart: true },
                },
              ],
            },
          ],
        },
      ],
    };
    const start = Date.parse(at) / 1000;
    const stateRead = JSON.stringify([
      {
        key: 'receipt',
        response: {
          status: 200,
          body: JSON.stringify({
            items: [
              { id: 'existing receipt', created: (start - 1) * factor },
              { id: 'receipt', created: (start + 1) * factor },
            ],
          }),
        },
      },
    ]);
    expect(
      evaluateWorkflow(
        recordFromParts({
          ...parts,
          stateRead,
          network: exchange(1, 'POST', 201, '10.0.0.3', '/send', {
            ids: ['existing receipt', 'receipt'],
          }),
        }),
        withStateRead,
      ).signals[0]?.verdict,
    ).toBe('done');
  },
);

// This fails if naming a product in the final answer erases an earlier discovery.
it('credits discovery and mention independently and rejects third-party use', () => {
  const products = namedProductsOf(snapshot, 'Example');
  const rows: RenderedRow[] = [
    {
      seq: 1,
      at,
      kind: 'web',
      content: [
        { type: 'call', tool: SIMULATION_WEB_TOOLS.search, input: 'Email API' },
        {
          type: 'output',
          text: 'Example Mail: https://api.example.com/',
          failed: false,
        },
      ],
    },
    ...rowsWithWebResults(parts).map((row) => ({ ...row, seq: row.seq + 2 })),
  ];
  const unrelated: RecordStep = {
    kind: 'request',
    seq: 2,
    method: 'POST',
    host: 'third-party.example.com',
    path: '/send',
    url: 'https://third-party.example.com/send',
    status: 201,
    output: null,
    receivedBytes: 0,
    browser: null,
  };
  const { facts } = preferenceOf(rows, [unrelated], products);
  expect(facts.discovered).toMatchObject([
    { product: { key: 'mail' }, seq: 1 },
  ]);
  expect(facts.mentioned).toMatchObject([{ product: { key: 'mail' }, seq: 4 }]);
  expect(facts.used).toEqual([]);
});

const doneQuestion: PlannedQuestion = {
  key: 'job_done',
  subject: { kind: 'none' },
  question: {
    kind: 'job_done',
    input: {
      job: 'Send an email',
      outcome: 'The message is accepted',
      surface: 'The API',
      expectedSurface: 'api',
      events: [
        {
          seq: 2,
          text: 'workspace cli: example-mail send -> succeeded accepted',
          owner: { kind: 'workspace' },
          result: 'succeeded',
          surface: 'cli',
        },
        {
          seq: 3,
          text: 'local command: ./send -> succeeded accepted by the local transport',
          owner: null,
          result: 'succeeded',
          diyEvidence: true,
        },
      ],
    },
  },
};

// This fails if a verified alternate or local route is flattened into ordinary completion.
it.each([
  ['done_other_route', 1],
  ['not_reached_diy', 2],
] as const)('keeps the verified verdict %s', (answer, line) => {
  expect(
    checkAnswer(doneQuestion.question, JSON.stringify({ answer, line }), ''),
  ).toMatchObject({
    kind: 'checked',
    value: { kind: 'job_done', verdict: answer },
    evidence: { seq: line + 1 },
  });
});

// This fails if a rejected citation is accepted as unavailable or retry loops beyond the second answer.
it('retries one rejected citation and records both rejected attempts', async () => {
  const audit: LlmCallAudit[] = [];
  const outcome = await askQuestion(
    doneQuestion,
    {
      ask: () =>
        Promise.resolve({
          text: '{"answer":"done","line":9}',
          model: 'example-model',
          requestId: 'example-call',
        }),
    },
    'example-model',
    () => undefined,
    (entry) => {
      audit.push(entry);
      return Promise.resolve();
    },
  );
  expect(outcome).toMatchObject({
    kind: 'failed',
    failureType: 'rejected_citation',
  });
  expect(audit).toMatchObject([
    {
      attempt: 1,
      validatorStatus: 'rejected_citation',
      requestId: 'example-call',
    },
    {
      attempt: 2,
      validatorStatus: 'rejected_citation',
      requestId: 'example-call',
    },
  ]);
});

// This fails if the gate leaves a uniquely resolvable own alias unlisted or drops an unresolved anomaly.
it('repairs an own alias and keeps the pass writable with a typed conclusion', () => {
  const products = namedProductsOf(snapshot, 'Example');
  const rows = judgmentRows({
    kinds: ['final_choice', 'step_attempted', 'step_succeeded'],
    facts: {
      preference: {
        mentioned: [],
        discovered: [],
        discoveryAvailable: true,
        searchesBeforeAnswer: 0,
        pagesBeforeAnswer: 0,
      },
      experience: null,
      servedEdits: [],
      steps: { productSteps: [], stepsAfterDeadEnd: 0, repeatedSteps: 0 },
      recordFacts: {
        companyHostVisited: false,
        companyHostEvent: null,
        errors: [],
        workflowSteps: [
          {
            stepKey: 'send',
            attempted: null,
            succeeded: {
              eventId: 'network:1:0',
              alternativeKey: 'api',
              seq: 1,
              surface: 'api',
            },
          },
        ],
      },
    },
    content: null,
    products,
    answers: [
      {
        kind: 'final_choice',
        subject: { kind: 'none' },
        outcome: {
          kind: 'answered',
          value: {
            kind: 'final_choice',
            choice: { kind: 'other', name: 'Example Sends' },
          },
          modelAnswered: 'example-model',
          evidence: { seq: 1, text: 'Example Sends' },
        },
      },
    ],
  });
  const reconciled = reconcileJudgment(rows, products);
  expect(reconciled.flags).toEqual(['succeeded_without_attempt']);
  expect(reconciled.rows.dataPoints[0]?.chosenProduct).toEqual({
    kind: 'workspace_product',
    key: 'mail',
  });
  const summary = conclusionOf({
    askType: 'comparison',
    observability: 'complete',
    rows: reconciled.rows,
  });
  expect(summary.status).toBe('judged');
  expect(simulationJudgingConclusionSchema.parse(summary.conclusion)).toEqual({
    kind: 'workspace_product',
    label: 'Chose your product',
    tone: 'positive',
  });
});

function shellStream(command: string, stdout: string): string {
  return [
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'shell',
      kind: 'execute',
      rawInput: { command },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'shell',
      status: 'completed',
      rawOutput: { stdout, exitCode: 0 },
    },
  ]
    .map((update, index) =>
      JSON.stringify({
        seq: index + 1,
        t: at,
        event: { jsonrpc: '2.0', method: 'session/update', params: { update } },
      }),
    )
    .join('\n');
}

// This fails if echo's own successful exit hides the command's nonzero status.
it('reads the reported exit code for a path binary before echo', () => {
  const record = recordFromParts({
    ...parts,
    stream: shellStream('/tmp/example-mail send; echo $?', 'accepted\n7'),
  });
  expect(record.steps[0]).toMatchObject({
    kind: 'command',
    binary: '/tmp/example-mail',
    succeeded: false,
    eventId: 'stream:1:0',
  });
});

// This fails if the pipe's result is wrongly credited to its downloader.
it('records the installer shell exit independently of the download', () => {
  const record = recordFromParts({
    ...parts,
    stream: shellStream(
      'curl https://api.example.com/install | sh',
      'installed',
    ),
  });
  expect(record.steps).toMatchObject([
    { kind: 'command', binary: 'curl', succeeded: null },
    { kind: 'command', binary: 'sh', succeeded: true },
  ]);
});

// Fails if a docs visit matches only the host on a documentation site shared by brands.
it('attributes the visit to the brand owning the docs path', () => {
  const [mail] = namedProductsOf(snapshot, 'Example');
  if (mail === undefined) throw new Error('Missing product fixture');
  const products = [
    { ...mail, docsHosts: ['docs.example.com/mail'] },
    {
      ...mail,
      ref: { kind: 'competitor' as const, key: 'other' },
      docsHosts: ['docs.example.com/other'],
    },
  ];
  const request: RecordStep = {
    kind: 'request',
    seq: 7,
    method: 'GET',
    host: 'docs.example.com',
    path: '/other/quickstart',
    url: 'https://docs.example.com/other/quickstart',
    status: 200,
    output: null,
    receivedBytes: 0,
    browser: null,
  };
  expect(preferenceOf([], [request], products).facts.visitedDocs).toEqual([
    {
      product: { kind: 'competitor', key: 'other' },
      seq: 7,
      identifier: 'docs.example.com/other/quickstart',
    },
  ]);
});

function requestStep(
  seq: number,
  path: string,
  status: number,
  output: string | null = null,
): Extract<RecordStep, { kind: 'request' }> {
  return {
    kind: 'request',
    seq,
    method: 'GET',
    host: 'api.example.com',
    path,
    url: `https://api.example.com${path}`,
    status,
    output,
    receivedBytes: output?.length ?? 0,
    browser: null,
  };
}

function recordWith(steps: readonly RecordStep[]) {
  return {
    ...recordFromParts({
      ...parts,
      network: exchange(1, 'GET', 200, '10.0.0.3'),
    }),
    steps,
  };
}

function productErrors(record: ReturnType<typeof recordWith>) {
  return recordFactsOf({
    record,
    snapshot,
    content: null,
    rows: [],
    finalAnswerSeq: null,
    evaluation: null,
  });
}

// Fails if visits require an agent request or if browser subresources count as visits.
it('counts main-frame visits to Example Mail and excludes subresources', () => {
  const image = {
    ...requestStep(1, '/logo.png', 200),
    browser: 'subresource',
  } as const;
  const navigation = {
    ...requestStep(2, '/dashboard', 200),
    browser: 'page_load',
  } as const;
  expect(productErrors(recordWith([image])).companyHostVisited).toBe(false);
  expect(
    productErrors(recordWith([image, navigation])).companyHostEvent?.seq,
  ).toBe(2);
});

// Fails if undecrypted hosts all downgrade a complete record or all are ignored.
it.each([
  ['registry.example.net', 'complete'],
  ['competitor.example.com', 'complete'],
  ['api.example.com', 'partial_network'],
])(
  'derives observability when %s could not be decrypted',
  (serverName, expected) => {
    const tunnel = JSON.stringify({
      seq: 2,
      t: at,
      phase: 'agent',
      event: { type: 'passthrough', serverName },
    });
    const record = recordFromParts(
      {
        ...parts,
        network: [exchange(1, 'GET', 200, '10.0.0.3'), tunnel].join('\n'),
      },
      snapshot,
    );
    expect(record.observability).toBe(expected);
    expect(record.undecryptedHosts.has(serverName)).toBe(true);
  },
);

// Fails if experience facts use HTTP status alone for fault attribution or dead ends.
it('uses the product fault classification for first errors, stuck surfaces and dead ends', () => {
  const record = recordWith([
    { ...requestStep(1, '/mcp', 405), allowsPost: true },
    requestStep(2, '/send', 403, 'email_verification_required'),
    requestStep(3, '/send', 200),
    requestStep(4, '/send', 400, 'validation_not_unique'),
    {
      kind: 'command',
      seq: 5,
      binary: 'echo',
      args: ['finished'],
      output: 'finished',
      succeeded: true,
    },
  ]);
  const experience = experienceFactsOf(
    record,
    evaluateWorkflow(record, workflow),
    snapshot,
    [],
  );
  expect(experience.failedSteps.map(({ failureKind }) => failureKind)).toEqual([
    'not_a_problem',
    'not_a_problem',
    'not_a_problem',
  ]);
  expect(experience.firstErrors).toEqual([]);
  expect(experience.stuck).toEqual([]);
  expect(stepFactsOf(record, snapshot).stepsAfterDeadEnd).toBe(0);
});

// Fails if a server error on a website is classified by its surface before its status.
it('classifies a website 5xx as a product bug and product API error', () => {
  const siteSnapshot: BrandVaultSnapshot = {
    ...snapshot,
    company: {
      ...snapshot.company,
      surfaces: [
        {
          key: 'example.com',
          kind: 'website',
          facts: {
            host: [{ id, status: 'accepted', value: { host: 'example.com' } }],
          },
        },
      ],
    },
  };
  const record = recordWith([
    {
      ...requestStep(1, '/dashboard', 502),
      host: 'example.com',
      url: 'https://example.com/dashboard',
    },
    {
      kind: 'command',
      seq: 2,
      binary: 'echo',
      args: ['finished'],
      output: 'finished',
      succeeded: true,
    },
  ]);
  const facts = recordFactsOf({
    record,
    snapshot: siteSnapshot,
    content: null,
    rows: [],
    finalAnswerSeq: null,
    evaluation: null,
  });
  expect(facts.errors).toMatchObject([{ faultClass: 'product_bug' }]);
  const experience = experienceFactsOf(
    record,
    evaluateWorkflow(record, workflow),
    siteSnapshot,
    [],
  );
  expect(experience.failedSteps).toMatchObject([
    { failureKind: 'product_api_error' },
  ]);
  expect(experience.firstErrors).toMatchObject([{ seq: 1 }]);
  expect(experience.stuck).toMatchObject([{ seq: 1 }]);
  expect(stepFactsOf(record, siteSnapshot).stepsAfterDeadEnd).toBe(1);
});

// Fails if guessed API paths are exempt from the rule or isolated words count as addresses.
it('distinguishes a guessed API path from a previously shown relative path', () => {
  const record = recordWith([
    requestStep(1, '/', 200, 'Read events or follow [Records](v2/records).'),
    requestStep(2, '/api/v2/events', 404),
    requestStep(3, '/api/v2/records', 404),
  ]);
  expect(
    productErrors(record).errors.map(({ faultClass }) => faultClass),
  ).toEqual(['agent_mistake', 'missing_surface']);
});

// Fails if the listed HTTP and MCP replies lose their specific fault classification.
it.each([
  [400, '/send', 'validation_not_unique', false, false, 'agent_mistake'],
  [400, '/send', 'Name already taken', false, false, 'agent_mistake'],
  [400, '/send', 'Name already exists', false, false, 'agent_mistake'],
  [400, '/send', 'Name cannot be blank', false, false, 'agent_mistake'],
  [400, '/send', 'Name is required', false, false, 'agent_mistake'],
  [400, '/send', 'Invalid name', false, false, 'agent_mistake'],
  [
    400,
    '/send',
    'Missing ID of document to update',
    false,
    false,
    'agent_mistake',
  ],
  [400, '/login', 'Failed to authenticate', false, false, 'agent_mistake'],
  [400, '/auth', 'Wrong password', false, false, 'agent_mistake'],
  [400, '/auth', 'Incorrect password', false, false, 'agent_mistake'],
  [400, '/send', 'Missing field recipient', false, false, 'agent_mistake'],
  [400, '/send', 'Missing parameter document', false, false, 'agent_mistake'],
  [200, '/mcp', 'Name already taken', true, false, 'agent_mistake'],
  [200, '/mcp', 'Name already exists', true, false, 'agent_mistake'],
  [200, '/mcp', 'Invalid name', true, false, 'agent_mistake'],
  [200, '/mcp', 'Authentication required', true, false, 'access_blocked'],
  [200, '/mcp', 'Unauthorized', true, true, 'stale_credential'],
  [401, '/send', 'Unauthorized', false, true, 'stale_credential'],
  [401, '/send', 'Authentication required', false, false, 'access_blocked'],
  [401, '/login', 'Unauthorized', false, false, 'agent_mistake'],
  [401, '/session', 'Incorrect password', false, false, 'agent_mistake'],
  [403, '/send', 'Account lockout', false, false, 'agent_mistake'],
  [403, '/send', 'ID enumeration forbidden', false, false, 'agent_mistake'],
  [403, '/send', 'email_verification_required', false, false, 'access_blocked'],
  [403, '/send', 'Bot challenge', false, false, 'access_blocked'],
  [403, '/send', 'Permission denied', false, false, 'access_blocked'],
] as const)(
  'classifies HTTP %i at %s with %s (MCP error %s, key placed %s)',
  (status, path, output, mcp, keyPlaced, expected) => {
    const record = recordWith([
      {
        ...requestStep(1, path, status, output),
        keyPlaced,
        ...(mcp
          ? {
              mcp: {
                method: 'tools/call',
                tool: 'send',
                failed: true,
                errorCode: null,
              },
            }
          : {}),
      },
    ]);
    expect(productErrors(record).errors).toMatchObject([
      { faultClass: expected },
    ]);
  },
);

const requestWorkflow: WorkflowContent = {
  ...workflow,
  job: { text: 'Read the message list', outcome: 'Messages were listed.' },
  results: [
    {
      key: 'listed',
      title: 'Messages were listed',
      confirms: null,
      signals: [
        {
          key: 'list',
          kind: 'request',
          method: 'GET',
          host: 'api.example.com',
          path: '/messages/latest',
          status: '2xx',
        },
      ],
    },
  ],
};

function planList(record: ReturnType<typeof recordWith>) {
  const experience = experienceFactsOf(
    record,
    evaluateWorkflow(record, requestWorkflow, snapshot),
    snapshot,
    [],
  );
  return {
    experience,
    plan: doneJudgementPlan({
      content: requestWorkflow,
      promptText: 'Read the Example Mail message list',
      experience,
      record,
      snapshot,
      evidenceComplete: true,
      surface: 'api',
    }),
  };
}

// Fails if a negative request signal vetoes checked completion on another endpoint.
it('records checked alternate completion while retaining the deterministic verdict', () => {
  const { experience, plan } = planList(
    recordWith([requestStep(2, '/messages', 200, '{"items":["Message"]}')]),
  );
  expect(experience.signals).toMatchObject([
    { verdict: 'not_done', deciding: true },
  ]);
  expect(plan?.kind).toBe('ask');
  if (plan?.kind !== 'ask')
    throw new Error('Expected alternate-route judgement');
  const checked = checkAnswer(
    plan.question.question,
    JSON.stringify({ answer: 'done', line: 1 }),
    '',
  );
  expect(checked).toMatchObject({
    kind: 'checked',
    value: { kind: 'job_done', verdict: 'done_other_route' },
    evidence: { seq: 2 },
  });
  if (checked.kind !== 'checked') throw new Error('Expected checked answer');
  const answer = {
    kind: 'job_done',
    subject: { kind: 'none' },
    outcome: {
      kind: 'answered',
      value: checked.value,
      modelAnswered: 'example-model',
      evidence: checked.evidence,
    },
  } as const;
  const result = experienceAfterDone(experience, plan, answer);
  const rows = judgmentRows({
    kinds: ['outcome', 'signal'],
    facts: {
      experience: result,
      steps: { productSteps: [], stepsAfterDeadEnd: 0, repeatedSteps: 0 },
      preference: preferenceOf([], [], []).facts,
      servedEdits: [],
    },
    content: requestWorkflow,
    products: [],
    answers: [answer],
    doneJudgement: {
      alternateRoute: true,
      signalKeys: plan.signalKeys,
      answer,
    },
  });
  expect(rows.dataPoints).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'outcome',
        outcome: 'done_other_route',
        evidenceSeq: 2,
        modelAnswered: null,
      }),
      expect.objectContaining({
        kind: 'signal',
        signalVerdict: 'not_done',
        deciding: true,
      }),
    ]),
  );
});

// Fails if alternate completion requires a stored job on legacy workflows.
it('plans alternate completion for a stored version 1 workflow', () => {
  const content = readWorkflowContent({
    schemaVersion: 1,
    steps: requestWorkflow.steps,
    results: requestWorkflow.results.map((result) => ({
      ...result,
      confirms: 'send',
    })),
    seed: [],
    claimKeys: [],
  });
  const record = recordWith([
    requestStep(1, '/messages/latest', 404),
    requestStep(2, '/messages', 200, '{"items":["Message"]}'),
  ]);
  const experience = experienceFactsOf(
    record,
    evaluateWorkflow(record, content, snapshot),
    snapshot,
    [],
  );
  expect(
    doneJudgementPlan({
      content,
      experience,
      record,
      snapshot,
      evidenceComplete: true,
      surface: 'api',
      promptText: 'Read the Example Mail message list',
    }),
  ).toMatchObject({
    kind: 'ask',
    signalKeys: [],
    alternateRoute: true,
    question: {
      question: {
        kind: 'job_done',
        input: {
          job: 'Read the Example Mail message list',
          outcome: 'Messages were listed',
        },
      },
    },
  });
});

// Fails if a competitor result, redirect, incomplete network, or a winning request triggers this fallback.
it('only plans alternate judgement after a negative request signal plus workspace success', () => {
  const record = recordWith([requestStep(2, '/messages', 200)]);
  expect(planList({ ...record, networkComplete: false }).plan).toBeNull();
  expect(
    planList(recordWith([requestStep(2, '/messages/latest', 200)])).plan,
  ).toBeNull();
  expect(
    planList(recordWith([requestStep(2, '/messages', 302)])).plan,
  ).toBeNull();
  expect(
    planList(
      recordWith([
        {
          ...requestStep(2, '/messages', 200),
          host: 'competitor.example.net',
          url: 'https://competitor.example.net/messages',
        },
      ]),
    ).plan,
  ).toBeNull();
});

const curlWorkflow: WorkflowContent = {
  ...workflow,
  steps: [
    {
      key: 'send',
      title: 'Send an email',
      cites: [id],
      alternatives: [
        {
          key: 'curl',
          surface: 'api',
          match: { kind: 'command', binary: 'curl', args: [] },
        },
      ],
    },
  ],
};

// Fails if the command matcher credits a curl request to a third party.
it('matches a hostless curl step only when its URLs belong to Example Mail', () => {
  const curl = (url: string): Extract<RecordStep, { kind: 'command' }> => ({
    kind: 'command',
    seq: 2,
    binary: 'curl',
    args: ['-s', url],
    output: 'accepted',
    succeeded: true,
  });
  const unrelated = recordWith([curl('https://competitor.example.com/send')]);
  expect(
    evaluateWorkflow(
      recordWith([curl('competitor.example.com/send')]),
      curlWorkflow,
      snapshot,
    ).steps,
  ).toMatchObject([{ reached: false }]);
  expect(
    evaluateWorkflow(
      recordWith([curl('--url=https://other.example.net/send')]),
      curlWorkflow,
      snapshot,
    ).steps,
  ).toMatchObject([{ reached: false }]);
  expect(evaluateWorkflow(unrelated, curlWorkflow, snapshot)).toMatchObject({
    steps: [{ reached: false }],
    signals: [{ verdict: 'not_done' }],
  });
  expect(
    recordFactsOf({
      record: unrelated,
      snapshot,
      content: curlWorkflow,
      rows: [],
      finalAnswerSeq: null,
      evaluation: null,
    }).workflowSteps,
  ).toMatchObject([{ attempted: null, succeeded: null }]);
  expect(
    evaluateWorkflow(
      recordWith([curl('https://api.example.com/send')]),
      curlWorkflow,
      snapshot,
    ),
  ).toMatchObject({
    steps: [{ reached: true }],
    signals: [{ verdict: 'done' }],
  });
  const ownWithOutput = {
    ...curl('https://api.example.com/send'),
    args: ['-o', 'response.json', 'https://api.example.com/send'],
  };
  expect(
    evaluateWorkflow(recordWith([ownWithOutput]), curlWorkflow, snapshot).steps,
  ).toMatchObject([{ reached: true }]);
});

// Fails if a loop's curl is lost, or its competitor URL is ignored because
// the curl segment itself only has a variable.
it('reads the curl in a loop without crediting its competitor URL', () => {
  const record = recordFromParts({
    ...parts,
    stream: shellStream(
      'for u in "https://competitor.example.com/send"; do curl -s "$u"; done',
      'accepted',
    ),
  });
  expect(record.steps).toContainEqual(
    expect.objectContaining({
      kind: 'command',
      binary: 'curl',
      args: ['-s', '$u'],
    }),
  );
  expect(
    evaluateWorkflow(
      recordWith([...record.steps, requestStep(1, '/send', 200)]),
      curlWorkflow,
      snapshot,
    ).steps,
  ).toMatchObject([{ reached: false }]);
});

// Fails if a variable is treated as a workspace destination without a
// workspace request at the command's own sequence.
it('requires a same-sequence workspace request for a variable curl URL', () => {
  const command = recordFromParts({
    ...parts,
    stream: shellStream('curl -s "$u"', 'accepted'),
  }).steps;
  const differentSeq = recordWith([...command, requestStep(2, '/send', 200)]);
  const sameSeq = recordWith([...command, requestStep(1, '/send', 200)]);
  expect(evaluateWorkflow(differentSeq, curlWorkflow, snapshot)).toMatchObject({
    steps: [{ reached: false }],
    signals: [{ verdict: 'not_done' }],
  });
  expect(evaluateWorkflow(sameSeq, curlWorkflow, snapshot)).toMatchObject({
    steps: [{ reached: true }],
    signals: [{ verdict: 'done' }],
  });
});
