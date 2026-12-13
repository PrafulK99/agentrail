// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest';
import type { z } from 'zod';
import {
  type SimulationAttemptListResponse,
  type SimulationRunHeader,
  type SimulationRunResults,
} from '@agentrail/contracts';
import {
  executionDetailCopy,
  runAgainCopy,
} from '../../features/executions/copy';
import { ExecutionScreen } from '../../features/executions/execution-screen';
import { button, click, prepareDom, render, settle } from '../support/render';
import { journey } from './journey-fixture';
import { ExecutionLogs } from '../../features/executions/execution-logs';
import {
  useRunLogPages,
  useWholeRunNetwork,
} from '../../api/simulations/queries';
import { ApiError } from '../../api/errors';

// Each describe answers reads with its own fake API and sets where the page
// is and who is looking; the mocks read whichever is current.
const mocked = vi.hoisted(
  (): {
    api: unknown;
    organization: unknown;
    pathname: string;
    search: () => string;
  } => ({
    api: undefined,
    organization: undefined,
    pathname: '/executions',
    search: () => '',
  }),
);
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => mocked.organization,
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => mocked.api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => mocked.pathname,
  useSearchParams: () => new URLSearchParams(mocked.search()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

describe('run journey', () => {
  const RUN = '11111111-1111-4111-8111-111111111111';
  const at = '2026-10-18T09:00:00.000Z';
  const ended = '2026-10-18T09:04:40.000Z';
  const usage = {
    tokensIn: '61200',
    tokensOut: '2400',
    cacheReadTokens: null,
    cacheWriteTokens: null,
    providerCalls: 14,
    cost: '0.3063',
  };

  const header: SimulationRunHeader = {
    runId: RUN,
    promptText: 'Send an email with Mailer when an invoice is created.',
    agent: 'claude-code',
    agentImageDigest: 'sha256:0',
    agentReportedVersion: null,
    agentModelId: '22222222-2222-4222-8222-222222222222',
    scenarioId: null,
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    repository: null,
    timeBudgetSeconds: 1800,
    execution: {
      state: 'ended',
      ending: 'finished',
      cause: 'agent exited 0',
      endedAt: ended,
      attempt: 1,
      startedAt: at,
      stages: [],
    },
    evidence: null,
    evaluation: { state: 'not_available', reason: 'Not evaluated' },
    usage,
    createdAt: at,
    testSide: null,
  };

  const attempts: SimulationAttemptListResponse = {
    attempts: [
      {
        attempt: 1,
        startedAt: at,
        endedAt: ended,
        ending: 'finished',
        cause: 'agent exited 0',
        repositoryCommit: null,
        usage,
        evidence: { complete: true, note: null },
        stages: [],
      },
    ],
  };

  // Each read answered by what its path ends with; the rest of the page's
  // reads are not what this test is about.
  function api(path: string) {
    const route = path.split('?')[0] ?? path;
    if (route.endsWith(`/${RUN}`)) return Promise.resolve(header);
    if (route.endsWith('/attempts')) return Promise.resolve(attempts);
    if (route.endsWith('/journey')) return Promise.resolve(served);
    if (route.endsWith('/results'))
      return Promise.resolve({
        attempt: 1,
        judgingStatus: 'judged',
        runValidity: 'valid',
        askType: 'job',
        recordObservability: 'complete',
        conclusion: {
          kind: 'not_reached',
          label: 'Job not completed',
          tone: 'negative',
        },
        consistencyFlags: [],
        state: 'judged',
        cause: null,
        recordComplete: true,
        sections: [
          {
            kind: 'outcome',
            label: 'Workflow completion',
            state: 'judged',
            cause: null,
            items: [
              {
                subject: null,
                value: 'Not reached',
                evidence: null,
                seq: null,
              },
            ],
          },
        ],
      } satisfies SimulationRunResults);
    if (route.endsWith('/logs'))
      return Promise.resolve({
        rows: [],
        counts: { kinds: [], focus: 0, all: 0 },
        total: 0,
        nextSeq: null,
        damagedLines: [],
      });
    if (route.endsWith('/network'))
      return Promise.resolve({
        rows: [],
        total: 0,
        nextSeq: null,
        recorded: 'Nothing was recorded.',
        damagedLines: [],
      });
    if (route.endsWith('/diff')) return Promise.resolve({ files: [] });
    return Promise.reject(new Error(`unexpected ${path}`));
  }

  let unmount: () => void;
  // The journey the page is served; a test may serve another.
  let served: typeof journey = journey;
  beforeEach(() => {
    mocked.api = api;
    mocked.organization = {
      organization: { id: 'org' },
      workspace: { id: 'workspace' },
      role: 'member',
    };
    mocked.pathname = `/executions/${RUN}`;
    mocked.search = () => '';
    served = journey;
    prepareDom();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    // The path lays its chips out to its card's width, which jsdom never
    // measures: a card 900 pixels wide.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(
          private readonly report: (
            entries: { contentRect: { width: number } }[],
          ) => void,
        ) {}
        observe() {
          this.report([{ contentRect: { width: 900 } }]);
        }
        disconnect() {}
      },
    );
  });
  afterEach(() => unmount());

  // Follows a link as far as the page goes: jsdom cannot load another document.
  async function follow(link: HTMLElement) {
    link.addEventListener('click', (event) => event.preventDefault());
    await act(async () => {
      link.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
  }

  // Results is the tab shown first; these tests are about the Journey tab.
  async function openJourney(container: HTMLElement) {
    const tab = [...container.querySelectorAll('[role="tab"]')].find((one) =>
      one.textContent.startsWith('Journey'),
    );
    if (!(tab instanceof HTMLElement)) throw new Error('no journey tab');
    await act(async () => {
      tab.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0 }),
      );
      await Promise.resolve();
    });
    await settle();
  }

  it('opens the log at a journey step, on the attempt the journey read', async () => {
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    // The default Result tab shows the judged conclusion.
    expect(container.textContent).toContain('Never reached');
    expect(container.textContent).not.toContain('Workflow completion');
    await openJourney(container);
    expect(container.querySelector('[aria-label="View"]')).toBeNull();

    const lint = [...container.querySelectorAll('button')].find((one) =>
      one.textContent.includes('Ran lint'),
    );
    if (!(lint instanceof HTMLElement)) throw new Error('no lint step');
    await click(lint);
    const link = button(container, 'Open in log at step 19');
    expect(link.getAttribute('href')).toBe(
      `/executions/${RUN}?attempt=1&step=19`,
    );

    await follow(link);
    await settle();
    const logs = [...container.querySelectorAll('[role="tab"]')].find((one) =>
      one.textContent.startsWith('Log'),
    );
    if (!(logs instanceof HTMLElement)) throw new Error('no log tab');
    expect(logs.getAttribute('aria-selected')).toBe('true');
  });

  it('says an attempt kept no network record, rather than showing no traffic', async () => {
    served = { ...journey, networkRecorded: null };
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    await openJourney(container);

    expect(container.textContent).toContain(
      'No network record for this attempt',
    );
  });

  it('says which stage the agent came back after, on the step it came back with', async () => {
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    await openJourney(container);

    expect(container.textContent).toContain('Back after Verify');
    expect(container.querySelector('[aria-label="View"]')).toBeNull();
  });

  it('keeps the replay on the run clock, and has no path or map switch', async () => {
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    await openJourney(container);

    expect(container.querySelector('[aria-label="View"]')).toBeNull();
    expect(container.querySelector('input[type="range"]')).not.toBeNull();
  });

  it('moves to the next step with the right arrow key', async () => {
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    await openJourney(container);

    // The first step is chosen; the next is reading Next.js's docs at 10.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      await Promise.resolve();
    });
    expect(button(container, 'Open in log at step 10')).toBeTruthy();
  });
});

describe('log step links', () => {
  const at = '2026-09-26T08:00:00.000Z';

  // The log's first page ends before the linked step; every read of the next
  // page fails, as it would through an outage.
  const nextPageReads: string[] = [];
  function api(path: string) {
    const fromSeq = new URLSearchParams(path.split('?')[1]).get('fromSeq');
    if (fromSeq !== '0') {
      nextPageReads.push(path);
      return Promise.reject(new Error('The service is unavailable.'));
    }
    return Promise.resolve({
      rows: [
        { seq: 1, at, kind: 'msg', content: [{ type: 'message', text: 'hi' }] },
      ],
      counts: { kinds: [], focus: 1, all: 1 },
      total: 2,
      nextSeq: 2,
      damagedLines: [],
    });
  }

  const header: SimulationRunHeader = {
    runId: '11111111-1111-4111-8111-111111111111',
    promptText: 'Add build caching',
    agent: 'claude-code',
    agentImageDigest: 'sha256:0',
    agentReportedVersion: null,
    agentModelId: '22222222-2222-4222-8222-222222222222',
    scenarioId: null,
    provider: 'anthropic',
    model: 'claude-opus-5',
    repository: null,
    timeBudgetSeconds: 600,
    execution: {
      state: 'ended',
      ending: 'finished',
      cause: null,
      endedAt: at,
      attempt: 1,
      startedAt: at,
      stages: [],
    },
    evidence: null,
    evaluation: { state: 'not_available', reason: 'Not evaluated' },
    usage: {
      tokensIn: null,
      tokensOut: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      providerCalls: null,
      cost: null,
    },
    createdAt: at,
    testSide: null,
  };

  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;

  beforeEach(() => {
    mocked.api = api;
    mocked.organization = {
      organization: { id: 'org' },
      workspace: { id: 'workspace' },
    };
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    // Loading on reaching the end watches the log's end; jsdom never reaches it.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    nextPageReads.length = 0;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
  });

  async function settle() {
    for (let turn = 0; turn < 10; turn += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  }

  it('asks once for the page holding a linked step, then waits for a retry when it fails', async () => {
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <ExecutionLogs
            header={header}
            attempt={1}
            kinds={undefined}
            onKindsChange={() => undefined}
            network={false}
            onNetworkChange={() => undefined}
            step={40}
          />
        </QueryClientProvider>,
      ),
    );
    await settle();

    expect(nextPageReads).toHaveLength(1);
    expect(container.textContent).toContain('The log could not be loaded.');
    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Try again',
    );
    expect(retry).toBeDefined();

    // The person's retry is what asks again.
    act(() => retry?.click());
    await settle();
    expect(nextPageReads).toHaveLength(2);
  });
});

describe('run log pages', () => {
  const at = '2026-09-26T08:00:00.000Z';

  // The first read answers with one row; every later one is still on its way.
  let reads: number;
  function api() {
    reads += 1;
    if (reads > 1) return new Promise(() => undefined);
    return Promise.resolve({
      rows: [
        { seq: 1, at, kind: 'msg', content: [{ type: 'message', text: 'hi' }] },
      ],
      counts: { kinds: [], focus: 1, all: 1 },
      total: 1,
      nextSeq: null,
      damagedLines: [],
    });
  }

  function Harness({
    attempt,
    kinds,
  }: {
    attempt: number;
    kinds: readonly string[] | undefined;
  }) {
    const pages = useRunLogPages('run', attempt, kinds);
    const rows =
      pages.data?.pages.flatMap((page) => page.rows.map((row) => row.seq)) ??
      [];
    return (
      <output>{JSON.stringify({ rows, kept: pages.isPlaceholderData })}</output>
    );
  }

  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;

  beforeEach(() => {
    mocked.api = api;
    mocked.organization = {
      organization: { id: 'org' },
      workspace: { id: 'workspace' },
    };
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    reads = 0;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
  });

  async function show(attempt: number, kinds?: readonly string[]) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness attempt={attempt} kinds={kinds} />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
  }

  async function expectShown(expected: { rows: number[]; kept: boolean }) {
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(JSON.parse(container.textContent)).toEqual(expected);
    });
  }

  it('keeps the rows on screen while other kinds of the same attempt load', async () => {
    await show(1);
    await expectShown({ rows: [1], kept: false });
    await show(1, ['web']);
    await expectShown({ rows: [1], kept: true });
  });

  it('never shows one attempt’s rows while another attempt loads', async () => {
    await show(1);
    await expectShown({ rows: [1], kept: false });
    await show(2);
    await expectShown({ rows: [], kept: false });
  });
});

describe('whole-run network', () => {
  const lookup = (seq: number) => ({
    type: 'lookup',
    seq,
    at: '2026-10-07T08:00:00.000Z',
    name: `host-${String(seq)}.test`,
    record: 'A',
    answers: ['192.0.2.1'],
  });

  // A record of two pages. The second answers only once `release` is called,
  // or fails at once after `secondFails`; after `failing`, every read is a
  // server error.
  let release: () => void;
  let failing: boolean;
  let secondFails: boolean;
  function api(path: string) {
    if (failing || (secondFails && !path.includes('fromSeq=0')))
      return Promise.reject(new ApiError(503, 'unavailable', 'Try again.'));
    if (path.includes('fromSeq=0'))
      return Promise.resolve({
        rows: [lookup(1)],
        total: 2,
        nextSeq: 2,
        recorded: {},
        damagedLines: [],
      });
    return new Promise((resolve) => {
      release = () =>
        resolve({
          rows: [lookup(2)],
          total: 2,
          nextSeq: null,
          recorded: {},
          damagedLines: [],
        });
    });
  }

  function Harness() {
    const record = useWholeRunNetwork('run', 1, true);
    return (
      <output>
        {JSON.stringify({
          kind: record.kind,
          rows: record.kind === 'read' ? record.rows.map((row) => row.seq) : [],
          refreshFailed: record.kind === 'read' && record.refreshError !== null,
        })}
      </output>
    );
  }

  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;

  beforeEach(() => {
    mocked.api = api;
    mocked.organization = {
      organization: { id: 'org' },
      workspace: { id: 'workspace' },
    };
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    failing = false;
    secondFails = false;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
  });

  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  async function expectShown(expected: {
    kind: string;
    rows: number[];
    refreshFailed: boolean;
  }) {
    await vi.waitFor(async () => {
      await settle();
      expect(JSON.parse(container.textContent)).toEqual(expected);
    });
  }

  it('gives nothing to place until every page of the record is read', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    // The first page is in, the second is not: none of it is placed yet.
    await expectShown({ kind: 'loading', rows: [], refreshFailed: false });

    await act(async () => {
      release();
      await Promise.resolve();
    });
    await expectShown({ kind: 'read', rows: [1, 2], refreshFailed: false });
  });

  it('keeps a record it read when reading it again fails', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    await vi.waitFor(async () => {
      await settle();
      expect(container.textContent).toContain('loading');
    });
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await expectShown({ kind: 'read', rows: [1, 2], refreshFailed: false });

    // As when the window comes back into focus and the server is down.
    failing = true;
    await act(async () => {
      await client.refetchQueries();
    });
    await expectShown({ kind: 'read', rows: [1, 2], refreshFailed: true });
  });

  it('says the record could not be read when a later page fails, rather than reading on forever', async () => {
    secondFails = true;
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });

    await expectShown({ kind: 'failed', rows: [], refreshFailed: false });
  });
});

describe('run header', () => {
  const RUN = '11111111-1111-4111-8111-111111111111';
  const SCENARIO = '33333333-3333-4333-8333-333333333333';
  const CODEX_SOL = '22222222-2222-4222-8222-222222222222';
  const CODEX_MINI = '44444444-4444-4444-8444-444444444444';
  const CLAUDE = '55555555-5555-4555-8555-555555555555';
  const at = '2026-10-18T09:00:00.000Z';
  const ended = '2026-10-18T09:04:40.000Z';
  const usage = {
    tokensIn: '61200',
    tokensOut: '2400',
    cacheReadTokens: null,
    cacheWriteTokens: null,
    providerCalls: 14,
    cost: '0.3063',
  };
  // The run's scenario: null for a gate run or a deleted scenario.
  let scenarioId: string | null;
  let posts: { path: string; body: unknown }[];

  function header(): SimulationRunHeader {
    return {
      runId: RUN,
      promptText: 'Send an email with Mailer when an invoice is created.',
      agent: 'codex',
      agentImageDigest: 'sha256:0',
      agentReportedVersion: null,
      agentModelId: CODEX_MINI,
      scenarioId,
      provider: 'openai',
      model: 'gpt-5.5-mini',
      repository: {
        url: 'https://github.com/example/invoices',
        revision: 'main',
        commit: 'a1b2c3d4e5f6a7b8c9d0',
      },
      timeBudgetSeconds: 1800,
      execution: {
        state: 'ended',
        ending: 'finished',
        cause: 'agent exited 0',
        endedAt: ended,
        attempt: 1,
        startedAt: at,
        stages: [],
      },
      evidence: null,
      evaluation: { state: 'not_available', reason: 'Not evaluated' },
      usage,
      createdAt: at,
      testSide: null,
    };
  }

  function api<T>(
    path: string,
    schema: z.ZodType<T>,
    options: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const route = path.split('?')[0] ?? path;
    if (options.method === 'POST') {
      posts.push({ path: route, body: options.body });
      return Promise.resolve(
        schema.parse({
          runs: [
            {
              id: '66666666-6666-4666-8666-666666666666',
              agentModelId: CODEX_SOL,
              agent: 'codex',
              model: 'gpt-6.1-sol',
            },
          ],
        }),
      );
    }
    if (route.endsWith(`/simulations/${RUN}`))
      return Promise.resolve(schema.parse(header()));
    if (route.endsWith('/attempts'))
      return Promise.resolve(
        schema.parse({
          attempts: [
            {
              attempt: 1,
              startedAt: at,
              endedAt: ended,
              ending: 'finished',
              cause: 'agent exited 0',
              repositoryCommit: null,
              usage,
              evidence: { complete: true, note: null },
              stages: [],
            },
          ],
        } satisfies SimulationAttemptListResponse),
      );
    if (route.endsWith(`/scenarios/${SCENARIO}`))
      return Promise.resolve(
        schema.parse({
          id: SCENARIO,
          productKey: 'mailer',
          workflowId: null,
          topicId: '77777777-7777-4777-8777-777777777777',
          kind: 'named',
          competitorKey: null,
          heldOut: false,
          paused: false,
          surface: 'any',
          starterMode: 'auto',
          starterRepositoryId: null,
          browser: false,
          currentVersion: {
            id: '88888888-8888-4888-8888-888888888888',
            version: 2,
            ask: 'Send an email with Mailer when an invoice is created.',
            persona: null,
            judgeInstructions: null,
          },
          tagIds: [],
          // The scenario runs on these now, the run's own pair among them.
          agentModelIds: [CODEX_SOL, CODEX_MINI],
        }),
      );
    if (route.endsWith('/scenario-options'))
      return Promise.resolve(
        schema.parse({
          products: [{ key: 'mailer', name: 'Mailer' }],
          competitors: [],
          workflows: [],
          agentModels: [
            { id: CODEX_SOL, agent: 'codex', model: 'gpt-6.1-sol' },
            { id: CODEX_MINI, agent: 'codex', model: 'gpt-5.5-mini' },
            { id: CLAUDE, agent: 'claude-code', model: 'claude-opus-5' },
          ],
          starterRepositories: [],
        }),
      );
    // The tabs' reads are not what these tests are about.
    return Promise.reject(new ApiError(404, 'NOT_FOUND', 'Not here.'));
  }

  let unmount: () => void;
  beforeEach(() => {
    mocked.api = api;
    mocked.organization = {
      organization: { id: 'org' },
      workspace: { id: 'workspace' },
      role: 'member',
    };
    mocked.pathname = `/executions/${RUN}`;
    mocked.search = () => '';
    scenarioId = SCENARIO;
    posts = [];
    prepareDom();
    // The agent-and-model select scrolls its chosen option into view.
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => unmount());

  // Fails if Run again opens on another pair than the run's own, offers a
  // pair the scenario no longer runs on, or sends anything but the chosen
  // agent model to the scenario's run route.
  it('runs the scenario again from the run, preset to its own agent and model', async () => {
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    await click(button(container, runAgainCopy.open));
    await settle();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(runAgainCopy.title);
    expect(dialog?.textContent).toContain(runAgainCopy.counts);
    const pair = dialog?.querySelector(
      `[role="combobox"][aria-label="${runAgainCopy.agentModel}"]`,
    );
    expect(pair?.textContent).toBe('Codex · gpt-5.5-mini');
    for (let tries = 0; tries < 5; tries++) {
      if (document.querySelector('[role="listbox"]')) break;
      act(() => {
        pair?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        );
      });
      await settle();
    }
    expect(
      [...document.querySelectorAll('[role="option"]')].map((option) =>
        option.textContent.trim(),
      ),
    ).toEqual(['Codex · gpt-6.1-sol', 'Codex · gpt-5.5-mini']);
    act(() => {
      document
        .querySelector('[role="listbox"]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
    });
    await settle();
    await click(button(document.body, runAgainCopy.run));
    await settle();
    expect(posts).toEqual([
      {
        path: `/v1/workspaces/workspace/scenarios/${SCENARIO}/runs`,
        body: { agentModelId: CODEX_MINI, mcpSetting: 'found' },
      },
    ]);
    expect(document.body.textContent).toContain(
      runAgainCopy.started('Codex · gpt-6.1-sol'),
    );
    expect(
      button(document.body, runAgainCopy.openRun).getAttribute('href'),
    ).toBe('/executions/66666666-6666-4666-8666-666666666666');
  });

  // Fails if Run again shows for a run with no scenario to run (a gate or
  // baseline run, or a deleted scenario): the route would refuse it.
  it('offers no Run again when the run has no scenario', async () => {
    scenarioId = null;
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    expect(container.textContent).toContain(
      executionDetailCopy.session('Codex'),
    );
    expect(() => button(container, runAgainCopy.open)).toThrow();
  });

  // Fails if the attempt facts leave Run details or the start time is
  // removed from the attempt shown.
  it('shows the start time inside Run details on Result', async () => {
    mocked.search = () => '?tab=results';
    let container: HTMLElement;
    ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
    await settle();
    const details = [...container.querySelectorAll('aside')].find(
      (aside) =>
        aside.querySelector('h2')?.textContent ===
        executionDetailCopy.runDetails,
    );
    const facts = [...(details?.querySelectorAll('dt') ?? [])].map((term) =>
      term.textContent.trim(),
    );
    expect(facts).toContain(executionDetailCopy.repository);
    expect(facts).not.toContain('Commit');
    expect(facts).toContain(executionDetailCopy.started);
    expect(details?.querySelector('time')?.getAttribute('datetime')).toBe(at);
    expect(container.textContent).not.toContain('a1b2c3d');
    expect(container.textContent).not.toMatch(/Ran (today|Oct)/);
  });
});
