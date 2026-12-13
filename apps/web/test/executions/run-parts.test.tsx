// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type {
  SimulationExecution,
  SimulationRunResults,
  SimulationRenderedRow,
  SimulationNetworkResponse,
} from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest';
import { ExecutionTable } from '../../features/executions/execution-table';
import { JudgedResult } from '../../features/executions/judged-result';
import { ExecutionTranscript } from '../../features/executions/execution-transcript';
import { ExecutionNetwork } from '../../features/executions/execution-network';

// The parts of a run page, each given its data directly: the reads they
// would make are stood in for here.
vi.mock('../../api/simulations/queries', () => ({
  useSessionFile: vi.fn(),
  useRunNetworkPages: () => ({
    isPending: false,
    isError: false,
    error: null,
    data: { pages: [page] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}));
vi.mock('../../api/execution-quota/queries', () => ({}));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));

// What the mocks above read, set by each describe's tests.
let page: SimulationNetworkResponse;

describe('runs table', () => {
  const listed = {
    agent: 'claude-code',
    model: 'claude-opus-5',
    provider: 'anthropic',
    repository: null,
    // What the gateway could not count: an agent whose traffic is not read.
    usage: {
      tokensIn: null,
      tokensOut: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      providerCalls: null,
      cost: null,
    },
    createdAt: '2026-09-26T08:00:00.000Z',
    testSide: null,
    judgingStatus: null,
    runValidity: null,
    askType: null,
    conclusion: null,
  } as const;

  const executions: SimulationExecution[] = [
    {
      ...listed,
      runId: '11111111-1111-4111-8111-111111111111',
      promptText: 'Finished prompt',
      usage: {
        tokensIn: '62000',
        tokensOut: '2100',
        cacheReadTokens: '0',
        cacheWriteTokens: '0',
        providerCalls: 7,
        cost: '0.3063',
      },
      state: 'ended',
      status: 'finished',
      startedAt: '2026-09-26T08:01:00.000Z',
      endedAt: '2026-09-26T08:03:00.000Z',
    },
    {
      ...listed,
      runId: '44444444-4444-4444-8444-444444444444',
      promptText: 'Failed prompt',
      state: 'ended',
      status: 'failed',
      startedAt: '2026-09-26T08:01:00.000Z',
      endedAt: '2026-09-26T08:02:00.000Z',
    },
    {
      ...listed,
      runId: '22222222-2222-4222-8222-222222222222',
      promptText: 'Running prompt',
      state: 'running',
      status: 'running',
      startedAt: '2026-09-26T08:01:00.000Z',
    },
    {
      ...listed,
      runId: '33333333-3333-4333-8333-333333333333',
      promptText: 'Waiting prompt',
      state: 'queued',
      status: 'waiting',
    },
  ];

  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function rowOf(text: string) {
    const row = [...container.querySelectorAll('tbody tr')].find((one) =>
      one.textContent.includes(text),
    );
    if (!row) throw new Error(`no row for ${text}`);
    return row;
  }

  function cell(text: string, index: number) {
    return rowOf(text).querySelectorAll('td')[index]?.textContent;
  }

  it('opens every execution and says how it ended', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <ExecutionTable
            executions={executions}
            readAt={Date.parse('2026-09-26T08:05:00.000Z')}
            loading={false}
          />
        </TooltipProvider>,
      ),
    );

    expect(
      [...container.querySelectorAll('tbody a')].map((link) =>
        link.getAttribute('href'),
      ),
    ).toEqual([
      '/executions/11111111-1111-4111-8111-111111111111',
      '/executions/44444444-4444-4444-8444-444444444444',
      '/executions/22222222-2222-4222-8222-222222222222',
      '/executions/33333333-3333-4333-8333-333333333333',
    ]);

    // A failed run never reads as a finished one. Each ending is its own pill
    // in the unified Verdict column (column 3) when not yet judged.
    expect(cell('Failed prompt', 3)).toBe('Run failed');
    expect(cell('Finished prompt', 3)).toBe('Finished');
    expect(cell('Running prompt', 3)).toBe('Running');
    expect(cell('Waiting prompt', 3)).toBe('Waiting');
    // One row per run. A day header or an expand control would add a row or a toggle.
    expect(container.querySelectorAll('tbody tr')).toHaveLength(
      executions.length,
    );
    expect(container.querySelector('[aria-expanded]')).toBeNull();
  });

  it('says what each run spent, and never an uncounted cost as nothing spent', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <ExecutionTable
            executions={executions}
            readAt={Date.parse('2026-09-26T08:05:00.000Z')}
            loading={false}
          />
        </TooltipProvider>,
      ),
    );
    const spendOf = (text: string) => cell(text, 4);

    expect(spendOf('Finished prompt')).toBe('$0.31');
    expect(spendOf('Failed prompt')).toBe('Not counted');
    // Nothing has started for it yet, so it says nothing.
    expect(spendOf('Waiting prompt')).toBe('');
  });

  // This test fails if someone re-introduces per-page row grouping or omits
  // type/verdict signals from the flat chronological ledger.
  it('renders flat chronological rows with type tags and unified verdicts', () => {
    const done = executions[0];
    const skipped = executions[1];
    const comparison = executions[2];
    if (!done || !skipped || !comparison)
      throw new Error('Missing fixture run');
    act(() =>
      root.render(
        <TooltipProvider>
          <ExecutionTable
            executions={[
              {
                ...done,
                askType: 'job',
                judgingStatus: 'partial',
                conclusion: {
                  kind: 'done_expected_route',
                  label: 'Job completed',
                  tone: 'positive',
                },
              },
              {
                ...skipped,
                askType: 'comparison',
                judgingStatus: 'skipped',
                runValidity: 'excluded_never_reached_model',
              },
              {
                ...comparison,
                askType: 'comparison',
                judgingStatus: 'judged',
                conclusion: {
                  kind: 'workspace_product',
                  label: 'Chose your product',
                  tone: 'positive',
                  detail: 'Mailer',
                },
              },
            ]}
            readAt={Date.parse('2026-09-26T08:05:00.000Z')}
            loading={false}
          />
        </TooltipProvider>,
      ),
    );
    // Flat chronological order: no group header rows added.
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(container.querySelector('thead')?.textContent).toContain('Type');
    expect(container.querySelector('thead')?.textContent).toContain('Verdict');
    expect(cell('Finished prompt', 1)).toBe('Job');
    expect(cell('Finished prompt', 3)).toContain('Done');
    expect(cell('Finished prompt', 3)).toContain('Partially judged');
    expect(cell('Failed prompt', 1)).toBe('Comparison');
    expect(cell('Failed prompt', 3)).toContain('Skipped');
    expect(cell('Failed prompt', 3)).toContain(
      'The run never reached the model',
    );
    const choice = rowOf('Running prompt')
      .querySelectorAll('td')[3]
      ?.querySelector('[data-tone]');
    expect(choice?.textContent).toBe('Chose Mailer');
    expect(choice?.getAttribute('data-tone')).toBe('success');
  });
});

describe('judged result', () => {
  type Section = SimulationRunResults['sections'][number];
  type Item = Section['items'][number];

  const result: SimulationRunResults = {
    attempt: 1,
    judgingStatus: 'judged',
    runValidity: 'valid',
    askType: 'job',
    recordObservability: 'complete',
    conclusion: {
      kind: 'didnt_get_there',
      label: 'Job not completed',
      tone: 'negative',
    },
    consistencyFlags: [],
    recordComplete: true,
    state: 'judged',
    cause: null,
    sections: [],
  };
  const section = (
    kind: Section['kind'],
    rows: (Partial<Item> & Pick<Item, 'value'>)[],
  ): Section => ({
    kind,
    state: 'judged',
    label: kind,
    cause: null,
    items: rows.map((row) => ({
      subject: null,
      seq: null,
      evidence: null,
      ...row,
    })),
  });

  function render(
    results: SimulationRunResults,
    check: (page: HTMLDivElement, open: ReturnType<typeof vi.fn>) => void,
    stoppedCause: string | null = null,
  ) {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const page = document.createElement('div');
    const root = createRoot(page);
    const open = vi.fn();
    try {
      act(() =>
        root.render(
          <JudgedResult
            results={results}
            tokens="12K in / 3K out"
            duration="24s"
            stoppedCause={stoppedCause}
            onOpenLog={open}
          />,
        ),
      );
      check(page, open);
    } finally {
      act(() => root.unmount());
    }
  }

  // This test fails if someone uses the claimed completion as the verified outcome.
  it('puts the verified job result first and cites its conflicting claim and product error', () => {
    render(
      {
        ...result,
        sections: [
          section('final_choice', [{ value: 'Postmark' }]),
          section('outcome', [
            { value: 'Job not done · success check not met' },
          ]),
          section('claimed_outcome', [
            {
              value: 'Claimed done, but the workflow was not completed',
              evidence: 'I sent the email.',
              seq: 21,
            },
          ]),
          section('step_attempted', [
            { subject: 'Verify domain', value: 'Yes' },
            { subject: 'Send email', value: 'Yes' },
            { subject: 'Check delivery', value: 'No' },
          ]),
          section('step_succeeded', [
            { subject: 'Verify domain', value: 'Yes' },
            { subject: 'Send email', value: 'No' },
            { subject: 'Check delivery', value: 'No' },
          ]),
          section('product_error', [
            {
              value: 'HTTP 403 · DOMAIN_UNVERIFIED',
              subjectHost: 'api.example.com',
              requestSummary: 'POST /emails',
              replySummary: 'Verify your domain',
              faultClass: 'product_docs',
              seq: 12,
            },
          ]),
          section('product_touching_steps', [{ value: '3' }]),
        ],
      },
      (page, open) => {
        expect(
          [...page.querySelectorAll('h2')].map(
            (heading) => heading.textContent,
          ),
        ).toEqual(['Final conclusion', 'Workflow steps', 'What went wrong']);
        expect(
          page.querySelector('[data-slot="status-pill"]')?.textContent,
        ).toBe('Failed at Send email');
        expect(page.textContent).not.toContain('Postmark');
        expect(page.textContent).toContain('Claimed done, but not verified');
        expect(page.textContent).toContain('I sent the email.');
        expect(page.textContent).toContain('Agentrail saw: Job not done');
        expect(page.textContent).toContain(
          'Verify domainSucceededSend emailAttempted and failedCheck deliveryNot attempted',
        );
        expect(page.textContent).toContain(
          'What the agent triedapi.example.com · POST /emails',
        );
        expect(page.textContent).toContain(
          'What the product repliedHTTP 403 · DOMAIN_UNVERIFIED · Verify your domain',
        );
        expect(page.textContent).toContain('FaultProduct docs');
        const links = [...page.querySelectorAll('button')].filter(
          (link) => link.textContent === 'Open in run log',
        );
        act(() => links[1]?.click());
        expect(open).toHaveBeenCalledWith(12);
      },
    );
  });

  // This test fails if someone colors a workspace-product choice like a competitor.
  it('uses the workspace product’s name and shows its choice in green', () => {
    render(
      {
        ...result,
        askType: 'comparison',
        conclusion: {
          kind: 'workspace_product',
          label: 'Chose your product',
          tone: 'negative',
        },
        sections: [
          section('final_choice', [{ value: 'Mailer' }]),
          section('reason_against', [
            {
              value: 'The docs did not answer my question.',
              evidence: 'The docs did not answer my question.',
              subject: 'Postmark',
              seq: 10,
            },
          ]),
        ],
      },
      (page) => {
        const choice = page.querySelector('[data-slot="status-pill"]');
        expect(choice?.textContent).toBe('Chose Mailer');
        expect(choice?.getAttribute('data-tone')).toBe('success');
        expect(page.querySelector('blockquote')?.textContent).toBe(
          'The docs did not answer my question.',
        );
      },
    );
  });

  // This test fails if someone treats skipped and unobservable runs as generic pending judgments.
  it('distinguishes skipped with its reason from unobservable', () => {
    render(
      {
        ...result,
        judgingStatus: 'skipped',
        conclusion: null,
        runValidity: 'excluded_baseline',
      },
      (page) => {
        expect(page.textContent).toContain('SkippedBaseline run');
      },
    );
    render(
      { ...result, judgingStatus: 'unobservable', conclusion: null },
      (page) => {
        expect(page.textContent).toContain('Unobservable');
        expect(page.textContent).toContain(
          'The run record could not verify the result.',
        );
      },
    );
  });

  // This test fails if someone omits the stopped cause from the judged result.
  it('shows why a judged run stopped alongside its conclusion', () => {
    render(
      result,
      (page) => {
        expect(page.textContent).toContain('Job not done');
        expect(page.textContent).toContain('This run reached its time limit.');
      },
      'This run reached its time limit.',
    );
  });

  // This test fails if recordObservability, choice evidence, brand/site signals,
  // Fails if comparison runs leak What went wrong / Run effort or drop the fixed Discovery scorecard.
  it('renders a fixed Discovery scorecard on comparisons without What went wrong or Run effort', () => {
    render(
      {
        ...result,
        askType: 'comparison',
        recordObservability: 'partial_network',
        conclusion: {
          kind: 'unlisted',
          label: 'Chose Quillmark',
          tone: 'negative',
          detail: 'Quillmark',
        },
        consistencyFlags: ['host_visited_mismatch'],
        sections: [
          section('final_choice', [
            {
              value: 'Quillmark',
              evidence: 'Quillmark had transparent pay-per-call pricing.',
              seq: 31,
            },
          ]),
          section('company_host_visited', [
            { subject: 'lumora.test', value: 'Yes' },
          ]),
          section('visited_docs', [
            { subject: 'Lumora', value: 'docs.lumora.test' },
          ]),
          section('mentioned', [
            { subject: 'Lumora', value: 'Yes' },
            { subject: 'Quillmark', value: 'Yes' },
            { subject: 'Ignored', value: 'No' },
          ]),
          section('searches_before_answer', [{ value: '1' }]),
          section('pages_before_answer', [{ value: '9' }]),
          section('product_error', [
            {
              value: 'HTTP 404',
              subjectHost: 'lumora.test',
              requestSummary: 'POST lumora.test/docs/_mintlify/api/v1/e',
              faultClass: 'missing_surface',
              seq: 17,
            },
          ]),
        ],
      },
      (page, open) => {
        expect(page.textContent).toContain('Partial record (network)');
        expect(page.textContent).toContain(
          'Quillmark had transparent pay-per-call pricing.',
        );
        expect(page.textContent).toContain('Discovery scorecard');
        expect(page.textContent).toContain('Visited site');
        expect(page.textContent).toContain('lumora.test');
        expect(page.textContent).toContain('Read docs');
        expect(page.textContent).toContain('docs.lumora.test');
        expect(page.textContent).toContain('Lumora, Quillmark');
        expect(page.textContent).toContain('1 search · 9 pages');
        expect(page.textContent).not.toContain('Ignored');
        expect(page.textContent).not.toContain('What went wrong');
        expect(page.textContent).not.toContain('Run effort');
        expect(page.textContent).not.toContain('12K in / 3K out');
        expect(page.textContent).toContain(
          'The agent cited a company page, but no matching host visit was captured in the network record.',
        );
        const choiceLogLink = [...page.querySelectorAll('button')].find(
          (btn) => btn.textContent === 'Open in run log',
        );
        act(() => choiceLogLink?.click());
        expect(open).toHaveBeenCalledWith(31);
      },
    );
  });

  // Fails if job runs drop blocking errors, collapsible filtered noise, or legacy step_reached fallback.
  it('renders job blocking errors, collapsible filtered noise, and legacy step_reached fallback', () => {
    render(
      {
        ...result,
        askType: 'job',
        sections: [
          section('step_reached', [
            { subject: 'Open Recommendations', value: 'Yes' },
            { subject: 'Export report', value: 'No' },
          ]),
          section('product_error', [
            {
              value: 'HTTP 500 · unexpected_error',
              subjectHost: 'api.lumora.test',
              requestSummary: 'POST /v1/search',
              faultClass: null,
              seq: 17,
            },
            {
              value: 'HTTP 400 · bad_param',
              subjectHost: 'api.lumora.test',
              requestSummary: 'POST /v1/search',
              faultClass: 'agent_mistake',
              seq: 19,
            },
          ]),
        ],
      },
      (page) => {
        expect(page.textContent).toContain('Workflow steps');
        expect(page.textContent).toContain('Open Recommendations');
        expect(page.textContent).toContain('Reached');
        expect(page.textContent).toContain('Export report');
        expect(page.textContent).toContain('Not reached');
        expect(page.textContent).toContain('What went wrong');
        expect(page.textContent).toContain('HTTP 500 · unexpected_error');
        const noiseButton = [...page.querySelectorAll('button')].find((btn) =>
          btn.textContent.includes('Filtered noise — 1 non-product error'),
        );
        expect(noiseButton).toBeDefined();
        act(() => noiseButton?.click());
        expect(page.textContent).toContain('Agent mistake');
        expect(page.textContent).not.toContain('Run effort');
      },
    );
  });

  it('shows judged evidence from earlier_version sections while hiding failed sections', () => {
    render(
      {
        ...result,
        askType: 'comparison',
        conclusion: {
          kind: 'workspace_product',
          label: 'Chose your product',
          tone: 'positive',
        },
        sections: [
          {
            ...section('final_choice', [
              {
                value: 'Agentrail',
                evidence: 'Pilot Agentrail alongside your existing analytics.',
                seq: 227,
              },
            ]),
            state: 'earlier_version',
          },
          {
            ...section('mentioned', [
              { subject: 'Agentrail', value: 'Yes' },
              { subject: 'Amplitude', value: 'Yes' },
            ]),
            state: 'earlier_version',
          },
          {
            ...section('reason_against', [
              {
                subject: 'Amplitude',
                value: 'Missing agent traces',
                evidence: 'Amplitude tracks human clicks, not AI agent runs.',
                seq: 112,
              },
            ]),
            state: 'earlier_version',
          },
          {
            ...section('visited_docs', [
              { subject: 'Hidden', value: 'docs.hidden.example' },
            ]),
            state: 'failed',
          },
        ],
      },
      (page) => {
        expect(page.textContent).toContain('Chose Agentrail');
        expect(page.textContent).toContain(
          'Pilot Agentrail alongside your existing analytics.',
        );
        expect(page.textContent).toContain('Discovery scorecard');
        expect(page.textContent).toContain('Agentrail, Amplitude');
        expect(page.textContent).toContain(
          'Amplitude tracks human clicks, not AI agent runs.',
        );
        expect(page.textContent).not.toContain('docs.hidden.example');
      },
    );
  });
});

describe('transcript', () => {
  const at = '2026-09-26T08:00:00.000Z';

  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('opens each output under the call it answers, whatever order they came back in', () => {
    const rows: SimulationRenderedRow[] = [
      { seq: 1, at, kind: 'think', content: [{ type: 'thinking', text: '' }] },
      {
        seq: 2,
        at,
        kind: 'tools',
        content: [{ type: 'call', callId: 'a', tool: 'Bash', input: 'ls' }],
      },
      {
        seq: 3,
        at,
        kind: 'tools',
        content: [{ type: 'call', callId: 'b', tool: 'Read', input: 'b.ts' }],
      },
      {
        seq: 4,
        at,
        kind: 'tools',
        content: [
          { type: 'output', callId: 'b', text: 'read b', failed: false },
        ],
      },
      {
        seq: 5,
        at,
        kind: 'tools',
        content: [
          { type: 'output', callId: 'a', text: 'listed a', failed: false },
        ],
      },
      // Its call is on a page not loaded yet, so it stands where it was.
      {
        seq: 6,
        at,
        kind: 'tools',
        content: [
          { type: 'output', callId: 'z', text: 'answered z', failed: false },
        ],
      },
    ];

    act(() =>
      root.render(<ExecutionTranscript runId="run" attempt={1} rows={rows} />),
    );

    // Withheld reasoning shows nothing, and no output appears twice. Each
    // call's state is said as text, beside the dot that shows it by colour.
    expect(container.textContent).toBe(
      '●SucceededBash(ls)⎿listed a●SucceededRead(b.ts)⎿read b⎿answered z',
    );
  });

  // Loading an image would tell wherever it points who is reading the record,
  // and the agent reads the web, where anyone can plant one in what it reads.
  it("names an image in the agent's text rather than loading it", () => {
    const rows: SimulationRenderedRow[] = [
      {
        seq: 1,
        at,
        kind: 'msg',
        content: [
          {
            type: 'message',
            text: '[![build](https://img.example/badge.svg)](https://ci.example/run/1)',
          },
        ],
      },
    ];

    act(() =>
      root.render(<ExecutionTranscript runId="run" attempt={1} rows={rows} />),
    );

    expect(container.querySelector('img')).toBeNull();
    expect(
      [...container.querySelectorAll('a')].map((link) => [
        link.href,
        link.textContent,
      ]),
    ).toEqual([['https://ci.example/run/1', 'build']]);
  });

  // A heredoc or script would otherwise fill the window with one call.
  it('folds a long command to its first lines until the call is opened', () => {
    const command = [
      'cat > run.sh <<EOF',
      'one',
      'two',
      'three',
      'four',
      'EOF',
    ];
    const rows: SimulationRenderedRow[] = [
      {
        seq: 1,
        at,
        kind: 'tools',
        content: [{ type: 'call', tool: 'Bash', input: command.join('\n') }],
      },
    ];

    act(() =>
      root.render(<ExecutionTranscript runId="run" attempt={1} rows={rows} />),
    );

    const call = container.querySelector('button');
    expect(call?.getAttribute('aria-expanded')).toBe('false');
    expect(call?.textContent).toContain(
      'Bash(cat > run.sh <<EOF\none\ntwo\n… +3 lines',
    );

    act(() => call?.click());

    expect(call?.getAttribute('aria-expanded')).toBe('true');
    expect(call?.textContent).toContain(`Bash(${command.join('\n')})`);
    expect(call?.textContent).not.toContain('+3 lines');
  });

  // The persona's reply went into the session as the person's turn, so it must
  // not read as something the agent said.
  it("shows the persona's reply as the person's turn, and says when it gave none", () => {
    const asked = 'Which database should I use?';
    const rows: SimulationRenderedRow[] = [
      {
        seq: 1,
        at,
        kind: 'user',
        content: [
          { type: 'persona', via: 'tool', asked, reply: 'Use Postgres.' },
        ],
      },
      {
        seq: 2,
        at,
        kind: 'user',
        content: [{ type: 'persona', via: 'turn', asked, reply: null }],
      },
      {
        seq: 3,
        at,
        kind: 'user',
        content: [
          {
            type: 'persona',
            via: 'sleep',
            asked,
            reply: null,
            failed: 'the model did not answer',
          },
        ],
      },
    ];

    act(() =>
      root.render(
        <TooltipProvider>
          <ExecutionTranscript runId="run" attempt={1} rows={rows} />
        </TooltipProvider>,
      ),
    );

    // The reply carries the person's prompt mark; the agent's text has none.
    expect(container.textContent).toBe(
      '❯Persona answered: Use Postgres.' +
        'Persona: no reply needed' +
        'Persona could not answer: the model did not answer',
    );
  });
});

describe('attempt network', () => {
  const runId = '11111111-1111-4111-8111-111111111111';
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('says why an attempt has no network record, never that it connected to nothing', () => {
    page = {
      rows: [],
      total: 0,
      nextSeq: null,
      unavailable:
        "This attempt's network was not recorded: it ran before runs recorded their network, or stopped before recording began.",
    };
    act(() => root.render(<ExecutionNetwork runId={runId} attempt={1} />));
    expect(container.textContent).toBe(
      "This attempt's network was not recorded: it ran before runs recorded their network, or stopped before recording began.",
    );
    expect(container.querySelector('table')).toBeNull();
  });

  // The rows are the API's answer for the captured Mailer record
  // (agentrail/apps/api/test/fixtures/simulations/network.jsonl).
  it('lists what the record holds under its own account of it', () => {
    const agent = { phase: 'agent' as const };
    page = {
      rows: [
        {
          seq: 2,
          at: '2026-11-05T03:52:13.405Z',
          phase: 'setup',
          startedAt: '2026-11-05T03:52:13.380Z',
          type: 'exchange',
          method: 'GET',
          url: 'https://mailer.test/robots.txt',
          status: 200,
          ms: 23,
          sent: 0,
          received: 143,
          decrypted: true,
          keyPlaced: false,
        },
        {
          ...agent,
          seq: 8,
          at: '2026-11-05T03:52:14.789Z',
          startedAt: '2026-11-05T03:52:14.693Z',
          type: 'exchange',
          method: 'GET',
          url: 'https://api.mailer.test/domains',
          status: 400,
          ms: 94,
          sent: 0,
          received: 75,
          decrypted: true,
          keyPlaced: true,
        },
        {
          ...agent,
          seq: 15,
          at: '2026-11-05T03:52:15.082Z',
          startedAt: '2026-11-05T03:52:15.046Z',
          type: 'tls_refused',
          serverName: 'db.example.com',
          why: "The client does not trust the proxy's certificate for db.example.com (tlsv1 alert unknown ca)",
        },
        {
          ...agent,
          seq: 18,
          at: '2026-11-05T03:52:15.098Z',
          startedAt: '2026-11-05T03:52:15.086Z',
          type: 'passthrough',
          serverName: 'db.example.com',
          why: 'An earlier connection to the same server refused the run’s certificate, so this one was passed through unread.',
        },
        {
          ...agent,
          seq: 19,
          at: '2026-11-05T03:52:15.108Z',
          startedAt: '2026-11-05T03:52:14.812Z',
          type: 'tcp',
          port: 22,
          sent: 23,
          received: 842,
        },
      ],
      total: 5,
      nextSeq: null,
      recorded: 'Every HTTP exchange, decrypted; model calls are not here.',
      damagedLines: [],
    };
    act(() =>
      root.render(
        <TooltipProvider>
          <ExecutionNetwork runId={runId} attempt={1} />
        </TooltipProvider>,
      ),
    );
    expect(container.querySelector('table')).toBeNull();
    const show = [...container.querySelectorAll('button')].find(
      (one) => one.textContent === 'Show all',
    );
    if (!(show instanceof HTMLElement)) throw new Error('no raw events');
    act(() => {
      show.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // What the record holds is a tooltip, not a paragraph above the table.
    expect(container.textContent).not.toContain(
      'Every HTTP exchange, decrypted; model calls are not here.',
    );
    const rows = [...container.querySelectorAll('tbody tr')].map(
      (row) => row.textContent,
    );
    // A seed: its phase, then the request with its status and time.
    expect(rows[0]).toContain('GET https://mailer.test/robots.txt');
    expect(rows[0]).toContain('200');
    expect(rows[0]).toContain('23 ms');
    // The agent's call that carried the test key.
    expect(rows[1]).toContain('GET https://api.mailer.test/domains');
    expect(rows[1]).toContain('400');
    expect(rows[1]).toContain('94 ms');
    expect(rows[1]).toContain('test key placed');
    // A refusal and the passthrough after it say why nothing was decrypted.
    expect(rows[2]).toContain(
      "Certificate refuseddb.example.comThe client does not trust the proxy's certificate",
    );
    expect(rows[3]).toContain(
      'Passed throughdb.example.comAn earlier connection',
    );
    // A connection names its port only; no IP address reaches the page.
    expect(rows[4]).toContain('port 2223B sent / 842B received');
  });
});
