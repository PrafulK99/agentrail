// @vitest-environment jsdom
import { act, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
  focusManager,
} from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type {
  ExecutionQuota,
  Scenario,
  WorkflowDetail,
  WorkflowSummary,
} from '@agentrail/contracts';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { ApiError } from '../../api/errors';
import { executionQuotaCopy } from '../../features/execution-quota/copy';
import { WorkflowsScreen } from '../../features/workflows/screen';
import { WorkflowAsks } from '../../features/workflows/asks';
import { workflowCopy as copy } from '../../features/workflows/copy';
import { settingsRunCount } from '../../features/executions/copy';
import { toast } from '@agentrail/ui/components/sonner';
import { TopBarActionsContext } from '../../components/layout/top-bar-actions';
import { controlText } from '../support/render';

vi.mock('next/navigation', () => ({
  usePathname: () => '/workflows',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (notify) => {
          window.addEventListener('popstate', notify);
          return () => window.removeEventListener('popstate', notify);
        },
        () => window.location.search,
      ),
    ),
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
const session = vi.hoisted((): { role: 'admin' | 'member' } => ({
  role: 'admin',
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: {
      id: 'workspace',
      name: 'Mailer',
      normalizedDomain: 'mailer.test',
    },
    role: session.role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
// Menus render their items in place, so a test reads what a menu offers
// without driving Radix's pointer handling.
vi.mock('@agentrail/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => children,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => children,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div role="menu">{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
  }: {
    children: ReactNode;
    onSelect?: () => void;
  }) => (
    <div role="menuitem" onClick={onSelect}>
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => <hr />,
}));
vi.mock('../../features/setup/stage-notice', () => ({
  StageNotice: () => null,
}));
vi.mock('../../features/ask-agentrail/chat-state', () => ({
  useChat: () => ({
    canAsk: true,
    writing: false,
    asking: { isPending: false },
    unavailableReason: null,
    ask: vi.fn(),
  }),
  useChatPageRecord: () => undefined,
}));

const ACTIVE_WORKFLOW = '10000000-0000-4000-8000-000000000001';
const PAUSED_WORKFLOW = '10000000-0000-4000-8000-000000000002';
const CLAUDE = '20000000-0000-4000-8000-000000000001';
const CODEX = '20000000-0000-4000-8000-000000000002';
const IN_ACTIVE = '30000000-0000-4000-8000-000000000001';
const HELD_IN_ACTIVE = '30000000-0000-4000-8000-000000000002';
const IN_PAUSED = '30000000-0000-4000-8000-000000000003';
const ALONE = '30000000-0000-4000-8000-000000000004';
const ALONE_PAUSED = '30000000-0000-4000-8000-000000000005';
const ALONE_HELD = '30000000-0000-4000-8000-000000000006';
const TOPIC = '40000000-0000-4000-8000-000000000001';
const VERSION = '50000000-0000-4000-8000-000000000001';
const RUN = '60000000-0000-4000-8000-000000000001';

function workflow(id: string, title: string, paused: boolean): WorkflowSummary {
  return {
    id,
    title,
    productKey: 'mailer',
    capabilityKey: null,
    surface: 'api',
    scenarioCount: 1,
    signUp: null,
    currentVersion: { id: VERSION, version: 1, productStart: 'none' },
    lastAttempt: null,
    paused,
  };
}
const workflows = [
  workflow(ACTIVE_WORKFLOW, 'Send a transactional email', false),
  workflow(PAUSED_WORKFLOW, 'Verify a sending domain', true),
];
function scenario(
  id: string,
  ask: string,
  options: {
    workflowId?: string;
    heldOut?: boolean;
    paused?: boolean;
    agentModelIds?: string[];
  } = {},
): Scenario {
  return {
    id,
    productKey: 'mailer',
    workflowId: options.workflowId ?? null,
    topicId: TOPIC,
    kind: 'named',
    competitorKey: null,
    heldOut: options.heldOut ?? false,
    paused: options.paused ?? false,
    surface: options.workflowId ? 'api' : 'any',
    starterMode: 'auto',
    starterRepositoryId: null,
    browser: false,
    currentVersion: {
      id: VERSION,
      version: 1,
      ask,
      persona: null,
      judgeInstructions: null,
    },
    tagIds: [],
    agentModelIds: options.agentModelIds ?? [CLAUDE],
  };
}
const scenarios = [
  scenario(IN_ACTIVE, 'Send a receipt', { workflowId: ACTIVE_WORKFLOW }),
  scenario(HELD_IN_ACTIVE, 'Send a held-out receipt', {
    workflowId: ACTIVE_WORKFLOW,
    heldOut: true,
    agentModelIds: [CODEX],
  }),
  scenario(IN_PAUSED, 'Verify my domain', {
    workflowId: PAUSED_WORKFLOW,
    agentModelIds: [CODEX],
  }),
  scenario(ALONE, 'Which email API should I use?'),
  scenario(ALONE_PAUSED, 'Pick an email provider', {
    paused: true,
    agentModelIds: [CLAUDE, CODEX],
  }),
  scenario(ALONE_HELD, 'A held-out question', {
    heldOut: true,
    agentModelIds: [CODEX],
  }),
];

interface Write {
  method: string;
  path: string;
  body: unknown;
  idempotencyKey: string | undefined;
}
let writes: Write[] = [];
/** Bulk run requests that lose their answer before one succeeds. */
let lostBulkRuns = 0;
/** Agent model changes that lose their answer. */
let lostModelChanges = 0;
/** Scenario deletes the API refuses. */
let refusedDeletes: string[] = [];
/** Scenario deletes whose answer is lost. */
let lostDeletes: string[] = [];
/** The workflow list read fails. */
let failWorkflows = false;
/** Current execution quota returned by GET /v1/execution-quota. */
let quotaResponse: ExecutionQuota = {
  tier: 'custom',
  used: 0,
  limit: null,
  remaining: null,
  resetsAt: '2026-12-01T00:00:00.000Z',
  bookingUrl: null,
  isCapped: false,
};
/** Bulk run requests refused by the server for exceeding quota. */
let quotaRefusedBulkRuns = false;
/** How many times GET /v1/execution-quota was called. */
let quotaReads = 0;
/** Whether a bulk run skips the paused workflow's scenario. */
let bulkSkipped = true;
/** More rows, listed after the fixed ones, to fill a second page. */
let extraWorkflows: WorkflowSummary[] = [];
let extraScenarios: Scenario[] = [];
/** Each list read's query string, in order. */
let workflowListQueries: URLSearchParams[] = [];
let scenarioListQueries: URLSearchParams[] = [];
/** The facet counts the workflow list answers with, as the API computed them. */
const noWorkflowCounts = {
  product: {},
  surface: {},
  status: { active: 0, paused: 0 },
  lastAttempt: { done: 0, located: 0, stopped: 0, not_made: 0, none: 0 },
};
let workflowCounts: unknown = noWorkflowCounts;
/** Counts the standalone list answers with instead of computing them. */
let scenarioCounts: unknown;
/** What a bulk run starts, when it starts. */
let bulkRuns = [
  { id: RUN, agentModelId: CLAUDE, agent: 'claude-code', model: 'claude-opus' },
];

function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: {
    method?: string;
    body?: unknown;
    idempotencyKey?: string;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  if (method !== 'GET') {
    writes.push({
      method,
      path,
      body: options.body,
      idempotencyKey: options.idempotencyKey,
    });
    return Promise.resolve().then(() => schema.parse(answer(method, path)));
  }
  if (path === '/v1/execution-quota') {
    quotaReads += 1;
    return Promise.resolve(schema.parse(quotaResponse));
  }
  if (path.includes('/scenario-options'))
    return Promise.resolve(
      schema.parse({
        products: [{ key: 'mailer', name: 'Mailer' }],
        competitors: [],
        workflows: [],
        agentModels: [
          { id: CLAUDE, agent: 'claude-code', model: 'claude-opus' },
          { id: CODEX, agent: 'codex', model: 'gpt-5.5' },
        ],
        starterRepositories: [],
      }),
    );
  if (path.includes('/workflows/options'))
    return Promise.resolve(
      schema.parse({
        brandVaultVersionId: VERSION,
        products: [{ key: 'mailer', name: 'Mailer', surfaces: ['api'] }],
        facts: [],
        preparationOperations: [],
      }),
    );
  if (path.includes('/simulations/settings'))
    return Promise.resolve(schema.parse({ samples: 1, cadence: 'daily' }));
  if (path.includes('/tags?') || path.includes('/topics?'))
    return Promise.resolve(
      schema.parse({ items: [], total: 0, page: 1, pageSize: 100 }),
    );
  if (path.startsWith('/v1/workspaces/workspace/scenarios?'))
    return Promise.resolve(schema.parse(scenarioList(path)));
  const detail = workflowDetail(path);
  if (detail) return Promise.resolve(schema.parse(detail));
  if (path.startsWith('/v1/workspaces/workspace/workflows?')) {
    if (failWorkflows)
      return Promise.reject(new ApiError(500, 'INTERNAL', 'Server error'));
    return Promise.resolve(schema.parse(workflowList(path)));
  }
  return Promise.reject(new Error(`Unexpected request ${path}`));
}

/** The standalone or workflow scenarios a list read matches, with its counts. */
function scenarioList(path: string) {
  const query = new URLSearchParams(path.split('?')[1]);
  scenarioListQueries.push(query);
  const searched = [...scenarios, ...extraScenarios].filter(
    (item) =>
      (query.get('unassigned') !== 'true' || item.workflowId === null) &&
      item.currentVersion.ask
        .toLowerCase()
        .includes((query.get('q') ?? '').toLowerCase()),
  );
  const statuses = query.get('status')?.split(',');
  const surface = query.get('surface');
  const statusOf = (item: Scenario) => (item.paused ? 'paused' : 'active');
  const surfaceOf = (item: Scenario) => item.surface ?? 'any';
  const byStatus = (item: Scenario) =>
    statuses === undefined || statuses.includes(statusOf(item));
  const bySurface = (item: Scenario) =>
    surface === null || surfaceOf(item) === surface;
  return {
    items: searched.filter((item) => byStatus(item) && bySurface(item)),
    nextCursor: null,
    // Each facet counts with the other facet applied, not its own.
    counts: scenarioCounts ?? {
      status: {
        active: searched.filter(
          (item) => bySurface(item) && statusOf(item) === 'active',
        ).length,
        paused: searched.filter(
          (item) => bySurface(item) && statusOf(item) === 'paused',
        ).length,
      },
      surface: Object.fromEntries(
        [...new Set(searched.filter(byStatus).map(surfaceOf))].map((each) => [
          each,
          searched.filter((item) => byStatus(item) && surfaceOf(item) === each)
            .length,
        ]),
      ),
    },
  };
}

/** A workflow's detail, for any listed workflow. */
function workflowDetail(path: string): WorkflowDetail | undefined {
  const detailPath = /^\/v1\/workspaces\/workspace\/workflows\/([^/?]+)$/.exec(
    path,
  );
  const listed = [...workflows, ...extraWorkflows].find(
    ({ id }) => id === detailPath?.[1],
  );
  if (!listed) return undefined;
  const value: WorkflowDetail = {
    ...listed,
    versions: [],
    scenarios: [...scenarios, ...extraScenarios]
      .filter((item) => item.workflowId === listed.id)
      .map((item) => ({
        id: item.id,
        kind: item.kind,
        ask: item.currentVersion.ask,
        persona: null,
        version: 1,
        heldOut: item.heldOut,
        paused: item.paused,
      })),
  };
  return value;
}

/** The workflows a list read matches, filtered as the API filters them. */
function workflowList(path: string) {
  const query = new URLSearchParams(path.split('?')[1]);
  workflowListQueries.push(query);
  const q = query.get('q') ?? '';
  const statuses = query.get('status')?.split(',');
  const surfaces = query.get('surface')?.split(',');
  return {
    items: [...workflows, ...extraWorkflows].filter(
      (item) =>
        item.title.toLowerCase().includes(q.toLowerCase()) &&
        (statuses === undefined ||
          statuses.includes(item.paused ? 'paused' : 'active')) &&
        (surfaces === undefined ||
          (item.surface !== null && surfaces.includes(item.surface))),
    ),
    nextCursor: null,
    counts: workflowCounts,
  };
}

/** What a bulk run answers: a quota refusal, a lost answer, or what started. */
function bulkRunAnswer() {
  if (quotaRefusedBulkRuns)
    throw new ApiError(
      403,
      'EXECUTION_QUOTA_EXCEEDED',
      'This batch needs 2 runs, but only 1 of your organization’s 10 monthly runs remain.',
    );
  if (lostBulkRuns > 0) {
    lostBulkRuns--;
    throw new ApiError(0, 'API_REQUEST_FAILED', 'No answer');
  }
  return {
    runs: bulkRuns,
    skipped: bulkSkipped
      ? [{ scenarioId: IN_PAUSED, reason: 'Its workflow is not ready.' }]
      : [],
  };
}

/** A scenario archive or delete, answered or refused; undefined for anything else. */
function deleteAnswer(
  method: string,
  path: string,
  body: Record<string, unknown>,
): unknown {
  if (path.endsWith('/scenarios/archive')) {
    const ids = (body.scenarioIds as string[] | undefined) ?? [];
    if (ids.some((id) => lostDeletes.includes(id)))
      throw new ApiError(0, 'API_REQUEST_FAILED', 'No answer');
    if (ids.some((id) => refusedDeletes.includes(id)))
      throw new ApiError(409, 'CONFLICT', 'This scenario is running.');
    return { archivedScenarioIds: ids, missingScenarioIds: [] };
  }
  if (method === 'DELETE' && path.includes('/scenarios/')) {
    const id = path.split('/').at(-1) ?? '';
    if (lostDeletes.includes(id))
      throw new ApiError(0, 'API_REQUEST_FAILED', 'No answer');
    if (refusedDeletes.includes(id))
      throw new ApiError(409, 'CONFLICT', 'This scenario is running.');
    return { deletedScenarioId: id };
  }
  return undefined;
}

function answer(method: string, path: string): unknown {
  const body = writes.at(-1)?.body as Record<string, unknown>;
  if (path.endsWith('/simulations/runs/bulk')) return bulkRunAnswer();
  if (path.endsWith('/workflows/pause'))
    return {
      paused: body.paused,
      updatedWorkflowIds: body.workflowIds,
      unchangedWorkflowIds: [],
    };
  if (path.endsWith('/scenarios/pause'))
    return {
      paused: body.paused,
      updatedScenarioIds: body.scenarioIds,
      unchangedScenarioIds: [],
    };
  if (path.endsWith('/scenarios/agent-models')) {
    if (lostModelChanges > 0) {
      lostModelChanges--;
      throw new ApiError(0, 'API_REQUEST_FAILED', 'No answer');
    }
    return { updatedScenarioIds: body.scenarioIds ?? [] };
  }
  const deleted = deleteAnswer(method, path, body);
  if (deleted !== undefined) return deleted;
  throw new Error(`Unexpected write ${method} ${path}`);
}

let root: Root | undefined;
let client: QueryClient;
async function settle() {
  for (let round = 0; round < 3; round++)
    await act(async () => {
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    });
}
async function render(children: ReactNode) {
  // The shell's top bar, where the page puts its actions.
  const topBar = document.createElement('div');
  topBar.dataset.testid = 'top-bar';
  document.body.append(topBar);
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  act(() =>
    root?.render(
      <QueryClientProvider client={client}>
        <TopBarActionsContext value={topBar}>
          <TooltipProvider>{children}</TooltipProvider>
        </TopBarActionsContext>
      </QueryClientProvider>,
    ),
  );
  await settle();
}
async function click(element: Element | undefined | null) {
  expect(element).toBeTruthy();
  act(() => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}
/** The floating bulk pill, while rows are ticked. */
function bar() {
  return document.querySelector('[data-slot="floating-bar"]');
}
/** A button of the bulk pill, by its words. */
function barButton(label: string) {
  return [...(bar()?.querySelectorAll('button') ?? [])].find(
    (button) => controlText(button) === label,
  );
}
function barLabels() {
  return [...(bar()?.querySelectorAll('button') ?? [])].map(controlText);
}
function dialogButton(label: string) {
  return [
    ...document.querySelectorAll(
      '[role="dialog"] button, [role="alertdialog"] button',
    ),
  ].find((button) => controlText(button) === label);
}
function topBarButton(label: string) {
  return [...document.querySelectorAll('[data-testid="top-bar"] button')].find(
    (button) => controlText(button) === label,
  );
}
/** Opens the Filter sheet, presses each chip named, and shows the results. */
async function filterBy(...labels: string[]) {
  await click(
    [...document.querySelectorAll('button')].find((button) =>
      (button.getAttribute('aria-label') ?? '').startsWith(copy.filter),
    ),
  );
  for (const label of labels) await pressChip(label);
  await click(dialogButton(copy.showResults));
}
function checkbox(label: string) {
  return document.querySelector(`[role="checkbox"][aria-label="${label}"]`);
}
async function type(label: string, value: string) {
  const field = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  );
  expect(field).toBeTruthy();
  // The search commits after its debounce; fake the timer it waits on.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(field, value);
      field?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => vi.advanceTimersByTimeAsync(350));
  } finally {
    vi.useRealTimers();
  }
  await settle();
}
async function openTab(label: string) {
  const trigger = [...document.querySelectorAll('[role="tab"]')].find((item) =>
    item.textContent.replace(/\s+/g, ' ').trim().startsWith(label),
  );
  expect(trigger).toBeTruthy();
  act(() => {
    trigger?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  await settle();
}
/** The rows of the page shown, by their checkboxes' labels. */
function rowsShown<T>(items: readonly T[], labelOf: (item: T) => string) {
  const labels = [...document.querySelectorAll('tbody [role="checkbox"]')].map(
    (box) => box.getAttribute('aria-label'),
  );
  return items.filter((item) => labels.includes(copy.select(labelOf(item))));
}
function nextPage() {
  return click(document.querySelector('button[aria-label="Go to next page"]'));
}
async function navigate(url: string) {
  act(() => window.history.replaceState(null, '', url));
  await settle();
}
function pressChip(label: string) {
  return click(
    [...document.querySelectorAll('[data-slot="filter-chip"]')].find((chip) =>
      chip.textContent.startsWith(label),
    ),
  );
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  notifyManager.setScheduler(queueMicrotask);
  focusManager.setFocused(true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  window.history.replaceState(null, '', '/workflows');
  const replace = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, 'replaceState').mockImplementation((...args) => {
    replace(...args);
    window.dispatchEvent(new Event('popstate'));
  });
  session.role = 'admin';
  writes = [];
  lostBulkRuns = 0;
  lostModelChanges = 0;
  refusedDeletes = [];
  lostDeletes = [];
  failWorkflows = false;
  quotaResponse = {
    tier: 'custom',
    used: 0,
    limit: null,
    remaining: null,
    resetsAt: '2026-12-01T00:00:00.000Z',
    bookingUrl: null,
    isCapped: false,
  };
  quotaRefusedBulkRuns = false;
  quotaReads = 0;
  extraWorkflows = [];
  extraScenarios = [];
  workflowListQueries = [];
  scenarioListQueries = [];
  workflowCounts = noWorkflowCounts;
  scenarioCounts = undefined;
  bulkSkipped = true;
  bulkRuns = [
    {
      id: RUN,
      agentModelId: CLAUDE,
      agent: 'claude-code',
      model: 'claude-opus',
    },
  ];
  vi.mocked(toast.success).mockClear();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  client.clear();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
});

// Fails if the ticked rows' actions go back into a bar that replaces the
// search row, or a search that hides the selected workflow leaves it
// selected, so a later bulk action could reach a row the person no longer sees.
it('floats the bulk pill over the list while rows are ticked and drops a selection the search hides', async () => {
  await render(<WorkflowsScreen />);
  expect(bar()).toBeNull();
  await click(checkbox(copy.select('Send a transactional email')));
  expect(bar()?.getAttribute('aria-label')).toBe(copy.bulkActions);
  expect(bar()?.textContent).toContain(copy.selected(1));
  // The search row stays usable while the pill is shown.
  expect(
    document
      .querySelector(`input[aria-label="${copy.findWorkflow}"]`)
      ?.closest('[inert]'),
  ).toBeNull();
  await click(barButton(copy.clear));
  expect(bar()).toBeNull();
  await click(checkbox(copy.select('Send a transactional email')));
  await type(copy.findWorkflow, 'Verify');
  expect(bar()).toBeNull();
  await type(copy.findWorkflow, '');
  expect(
    checkbox(copy.select('Send a transactional email'))?.getAttribute(
      'aria-checked',
    ),
  ).toBe('false');
  expect(bar()).toBeNull();
});

// Fails if a Member loses Run now, agents and models, or Pause on either tab,
// or gains Archive, which the API keeps for Admins.
it('gives a Member every bulk action but Archive on workflows, and Delete on standalone scenarios', async () => {
  session.role = 'member';
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseWorkflow));
  expect(barLabels()).toEqual([
    copy.runNow,
    copy.changeModels,
    copy.pause,
    copy.resume,
    copy.clear,
  ]);
  await openTab(copy.standaloneAsks);
  expect(bar()).toBeNull();
  await click(checkbox(copy.chooseScenario));
  expect(barLabels()).toEqual([
    copy.runNow,
    copy.changeModels,
    copy.pause,
    copy.resume,
    copy.deleteSelected,
    copy.clear,
  ]);
  act(() => root?.unmount());
  client.clear();
  document.body.innerHTML = '';
  window.history.replaceState(null, '', '/workflows');
  session.role = 'admin';
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseWorkflow));
  expect(barLabels()).toContain(copy.bulkLabels.archive);
});

// Fails if the standalone Status filter goes back to filtering rows in the
// browser instead of asking the API, or leaves a now-hidden active scenario
// selected.
it('drops a standalone selection the Paused filter hides', async () => {
  window.history.replaceState(null, '', '/workflows?view=standalone');
  await render(<WorkflowsScreen />);
  expect(document.body.textContent).not.toContain('A held-out question');
  await click(checkbox(copy.select('Which email API should I use?')));
  expect(bar()?.textContent).toContain(copy.selected(1));
  await filterBy(copy.runStatuses.paused);
  expect(scenarioListQueries.at(-1)?.get('status')).toBe('paused');
  expect(document.body.textContent).not.toContain(
    'Which email API should I use?',
  );
  expect(bar()).toBeNull();
  await filterBy(copy.runStatuses.paused);
  expect(scenarioListQueries.at(-1)?.has('status')).toBe(false);
  expect(document.body.textContent).toContain('Which email API should I use?');
  expect(bar()).toBeNull();
});

// Fails if Run now stops saying a paused workflow stays paused, sends a new
// idempotency key on a retry after a lost answer (two batches, paid twice),
// reuses the key in a new attempt, stops naming the scenarios not run, or
// stops saying what started.
it('runs the selected workflows with one key per attempt and names the scenarios it skipped', async () => {
  lostBulkRuns = 1;
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseWorkflow));
  await click(barButton(copy.runNow));
  const dialog = () => document.querySelector('[role="dialog"]');
  expect(dialog()?.textContent).toContain(copy.bulkRunWorkflows(2, 2));
  expect(dialog()?.textContent).toContain(copy.bulkRunPausedWorkflows(1));
  await click(dialogButton(copy.runRuns(2)));
  expect(dialog()?.textContent).toContain(copy.bulkRunUnconfirmed);
  await click(dialogButton(copy.runRuns(2)));
  const runs = writes.filter(({ path }) => path.endsWith('/runs/bulk'));
  expect(runs).toHaveLength(2);
  expect(runs[0]?.body).toEqual({
    workflowIds: [ACTIVE_WORKFLOW, PAUSED_WORKFLOW],
    mcpSetting: 'found',
  });
  expect(runs[0]?.idempotencyKey).toBeTruthy();
  expect(runs[1]?.idempotencyKey).toBe(runs[0]?.idempotencyKey);
  const [message, options] = vi.mocked(toast.success).mock.lastCall ?? [];
  expect(message).toBe(copy.runsStarted(1, 1));
  expect(options?.action).toMatchObject({ label: copy.viewRuns });
  // A skipped scenario keeps the dialog open on what was not run.
  expect(dialog()?.textContent).toContain(
    copy.bulkRunSkippedItem('Verify my domain', 'Its workflow is not ready.'),
  );
  await click(dialogButton(copy.close));
  await click(barButton(copy.runNow));
  await click(dialogButton(copy.runRuns(2)));
  const again = writes.filter(({ path }) => path.endsWith('/runs/bulk'));
  expect(again).toHaveLength(3);
  expect(again[2]?.idempotencyKey).not.toBe(runs[0]?.idempotencyKey);
});

// Fails if the toast counts each run's agent and model as an agent (two
// Codex models would read as two agents), or stops counting every run.
it('says how many runs started on how many agents, each agent once', async () => {
  bulkSkipped = false;
  bulkRuns = [
    { id: RUN, agentModelId: CODEX, agent: 'codex', model: 'gpt-5.5' },
    {
      id: extraId(9, 1),
      agentModelId: CODEX,
      agent: 'codex',
      model: 'gpt-6.1-sol',
    },
    {
      id: extraId(9, 2),
      agentModelId: CLAUDE,
      agent: 'claude-code',
      model: 'claude-opus',
    },
  ];
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseWorkflow));
  await click(barButton(copy.runNow));
  await click(dialogButton(copy.runRuns(2)));
  expect(toast.success).toHaveBeenCalledWith(
    copy.runsStarted(3, 2),
    expect.anything(),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

// Fails if the agents-and-models dialog adds to or diffs against each
// scenario's models instead of setting exactly the ones picked, or sends the
// standalone selection as workflows.
it('sets exactly the picked agent models on the selected standalone scenarios', async () => {
  window.history.replaceState(null, '', '/workflows?view=standalone');
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseScenario));
  await click(barButton(copy.changeModels));
  // The two have different models, so the picker starts empty.
  await click(checkbox('Claude Code · claude-opus'));
  await click(dialogButton(copy.applyModels));
  expect(writes).toEqual([
    {
      method: 'PATCH',
      path: '/v1/workspaces/workspace/scenarios/agent-models',
      body: { scenarioIds: [ALONE, ALONE_PAUSED], agentModelIds: [CLAUDE] },
      idempotencyKey: undefined,
    },
  ]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

// Fails if a mixed selection hides Resume or Pause, or Resume is sent as a
// pause, or only the paused workflow is sent.
it('offers both Pause and Resume for a mixed selection and resumes them', async () => {
  await render(<WorkflowsScreen />);
  expect(document.body.textContent).toContain(copy.paused);
  await click(checkbox(copy.chooseWorkflow));
  await click(barButton(copy.resume));
  expect(writes).toEqual([
    {
      method: 'POST',
      path: '/v1/workspaces/workspace/workflows/pause',
      body: { workflowIds: [ACTIVE_WORKFLOW, PAUSED_WORKFLOW], paused: false },
      idempotencyKey: undefined,
    },
  ]);
});

// Fails if a refused bulk archive is dropped silently instead of keeping the
// selection open to retry with the error shown.
it('archives the selected standalone scenarios in one request and keeps failed ones to retry', async () => {
  refusedDeletes = [ALONE_PAUSED];
  window.history.replaceState(null, '', '/workflows?view=standalone');
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseScenario));
  await click(barButton(copy.deleteSelected));
  expect(document.body.textContent).toContain(copy.bulkDeleteTitle(2));
  await click(dialogButton(copy.deleteSelected));
  expect(
    writes.map(({ method, path, body }) => ({
      method,
      tail: path.split('/').at(-1),
      body,
    })),
  ).toEqual([
    {
      method: 'POST',
      tail: 'archive',
      body: { scenarioIds: [ALONE, ALONE_PAUSED] },
    },
  ]);
  expect(document.body.textContent).toContain(
    copy.bulkFailed('Pick an email provider', 'This scenario is running.'),
  );
  expect(document.body.textContent).toContain(copy.bulkDeleteTitle(2));
});

// Fails if Run settings goes back to counting held-out, paused, or
// paused-workflow scenarios in the runs a day it estimates.
it('estimates scheduled runs from active scenarios only', async () => {
  await render(<WorkflowsScreen />);
  await click(topBarButton(copy.runSettings));
  // Only "Send a receipt" and "Which email API should I use?" are scheduled,
  // both on Claude Code.
  expect(document.body.textContent).toContain(
    settingsRunCount(2, 1, 1, 'daily'),
  );
});

/** A uuid for the nth extra row of a kind. */
function extraId(kind: number, index: number) {
  return `${String(kind)}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

// Fails if the Workflows tab goes back to paging (a page cuts a surface's
// group), a group's count stops counting the whole group, folding a group
// stops hiding its rows, or select-all stops reaching every listed row.
it('lists every workflow on one page under its surface, and a group folds', async () => {
  extraWorkflows = Array.from({ length: 30 }, (_, index) =>
    workflow(extraId(7, index), `Track a delivery ${String(index)}`, false),
  );
  const all = [...workflows, ...extraWorkflows];
  await render(<WorkflowsScreen />);
  expect(rowsShown(all, ({ title }) => title)).toHaveLength(32);
  expect(document.querySelector('button[aria-label="Go to next page"]')).toBe(
    null,
  );
  expect(document.body.textContent).toContain(`${copy.surfaces.api} · 32`);
  await click(checkbox(copy.chooseWorkflow));
  expect(bar()?.textContent).toContain(copy.selected(32));
  await click(barButton(copy.clear));
  await click(
    document.querySelector(
      `button[aria-label="${copy.collapseGroup(copy.surfaces.api)}"]`,
    ),
  );
  expect(rowsShown(all, ({ title }) => title)).toHaveLength(0);
  expect(document.body.textContent).toContain(`${copy.surfaces.api} · 32`);
  await click(
    document.querySelector(
      `button[aria-label="${copy.expandGroup(copy.surfaces.api)}"]`,
    ),
  );
  expect(rowsShown(all, ({ title }) => title)).toHaveLength(32);
});

// Fails if the Workflows filter goes back to filtering and counting the rows
// already loaded: the API's counts must be shown, nothing is sent until Show
// results, and the chosen filters reach the API.
it('filters workflows on the server and shows the API’s counts', async () => {
  workflowCounts = {
    product: { mailer: 12 },
    surface: { api: 9, cli: 3 },
    status: { active: 10, paused: 2 },
    lastAttempt: { done: 7, located: 0, stopped: 1, not_made: 0, none: 4 },
  };
  await render(<WorkflowsScreen />);
  await click(
    [...document.querySelectorAll('button')].find(
      (button) => button.getAttribute('aria-label') === copy.filterButton(0),
    ),
  );
  const chip = (label: string) =>
    [...document.querySelectorAll('[data-slot="filter-chip"]')].find((each) =>
      each.textContent.startsWith(label),
    );
  expect(chip(copy.lastAttempts.done)?.textContent).toBe(
    `${copy.lastAttempts.done}7`,
  );
  expect(chip(copy.surfaces.cli)?.textContent).toBe(`${copy.surfaces.cli}3`);
  const reads = workflowListQueries.length;
  await pressChip(copy.surfaces.cli);
  await pressChip(copy.runStatuses.paused);
  // A draft: nothing is asked of the API until Show results.
  expect(workflowListQueries).toHaveLength(reads);
  await click(dialogButton(copy.showResults));
  const sent = workflowListQueries.at(-1);
  expect([sent?.get('surface'), sent?.get('status')]).toEqual([
    'cli',
    'paused',
  ]);
  expect(new URLSearchParams(window.location.search).get('surface')).toBe(
    'cli',
  );
  expect(
    document.querySelector(`button[aria-label="${copy.filterButton(2)}"]`)
      ?.textContent,
  ).toContain('2');
  expect(document.body.textContent).toContain(copy.noWorkflowMatches);
  await click(
    [...document.querySelectorAll('button')].find(
      (each) => controlText(each) === copy.clearSearch,
    ),
  );
  expect(workflowListQueries.at(-1)?.has('surface')).toBe(false);
});

// Fails if the standalone list keeps a selection across a page change, or a
// bulk action takes selected rows the page shown does not hold.
it('clears the standalone selection on a page change and acts only on the page shown', async () => {
  extraScenarios = Array.from({ length: 10 }, (_, index) =>
    scenario(extraId(8, index), `Which SMTP relay fits ${String(index)}?`),
  );
  const all = [...scenarios, ...extraScenarios];
  window.history.replaceState(
    null,
    '',
    '/workflows?view=standalone&askPerPage=10',
  );
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseScenario));
  expect(bar()?.textContent).toContain(copy.selected(10));
  await nextPage();
  expect(new URLSearchParams(window.location.search).get('askPage')).toBe('2');
  expect(bar()).toBeNull();
  const second = rowsShown(all, (item) => item.currentVersion.ask);
  expect(second).toHaveLength(2);
  await click(checkbox(copy.chooseScenario));
  expect(bar()?.textContent).toContain(copy.selected(2));
  await click(barButton(copy.pause));
  expect(writes).toEqual([
    {
      method: 'POST',
      path: '/v1/workspaces/workspace/scenarios/pause',
      body: { scenarioIds: second.map(({ id }) => id), paused: true },
      idempotencyKey: undefined,
    },
  ]);
  await navigate('/workflows?view=standalone&askPerPage=10');
  expect(bar()).toBeNull();
});

// Fails if closing Run now after a lost answer and opening it again mints a
// second idempotency key, or rebuilds the body from what is selected now:
// the lost batch could then start twice, and be paid for twice.
it('sends a lost Run now batch again with its own key and body after the dialog is closed and opened again', async () => {
  lostBulkRuns = 1;
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseWorkflow));
  await click(barButton(copy.runNow));
  await click(dialogButton(copy.runRuns(2)));
  const dialog = () => document.querySelector('[role="dialog"]');
  expect(dialog()?.textContent).toContain(copy.bulkRunUnconfirmed);
  await click(dialogButton(copy.cancel));
  expect(dialog()).toBeNull();
  // The selection changes while the batch's answer is still lost.
  await click(checkbox(copy.select('Verify a sending domain')));
  expect(bar()?.textContent).toContain(copy.selected(1));
  await click(barButton(copy.runNow));
  expect(dialog()?.textContent).toContain(copy.bulkRunResend);
  await click(dialogButton(copy.runRuns(1)));
  const runs = writes.filter(({ path }) => path.endsWith('/runs/bulk'));
  expect(runs).toHaveLength(2);
  expect(runs[0]?.body).toEqual({
    workflowIds: [ACTIVE_WORKFLOW, PAUSED_WORKFLOW],
    mcpSetting: 'found',
  });
  expect(runs[1]?.body).toEqual(runs[0]?.body);
  expect(runs[1]?.idempotencyKey).toBe(runs[0]?.idempotencyKey);
  expect(toast.success).toHaveBeenLastCalledWith(
    copy.runsStarted(1, 1),
    expect.anything(),
  );
  // Settled: the next Run now is a new batch of what is selected now.
  await click(dialogButton(copy.close));
  await click(barButton(copy.runNow));
  expect(dialog()?.textContent).not.toContain(copy.bulkRunResend);
  await click(dialogButton(copy.runRuns(1)));
  const again = writes.filter(({ path }) => path.endsWith('/runs/bulk'));
  expect(again).toHaveLength(3);
  expect(again[2]?.body).toEqual({
    workflowIds: [ACTIVE_WORKFLOW],
    mcpSetting: 'found',
  });
  expect(again[2]?.idempotencyKey).not.toBe(runs[0]?.idempotencyKey);
});

// Fails if a lost answer to Change agents & models leaves the picker and
// Apply live: applying again could overwrite a change made since.
it('locks Change agents & models after a lost answer', async () => {
  lostModelChanges = 1;
  window.history.replaceState(null, '', '/workflows?view=standalone');
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseScenario));
  await click(barButton(copy.changeModels));
  await click(checkbox('Claude Code · claude-opus'));
  await click(dialogButton(copy.applyModels));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    copy.modelsUnconfirmed,
  );
  expect(
    (dialogButton(copy.applyModels) as HTMLButtonElement | undefined)?.disabled,
  ).toBe(true);
  expect(
    (checkbox('Claude Code · claude-opus') as HTMLButtonElement | null)
      ?.disabled,
  ).toBe(true);
  await click(dialogButton(copy.applyModels));
  expect(
    writes.filter(({ path }) => path.endsWith('/agent-models')),
  ).toHaveLength(1);
});

// Fails if scenarios whose archive answer was lost can be sent again from a
// new confirmation once the first one is closed: they may already be archived.
it('keeps scenarios whose archive answer was lost out of a later bulk delete', async () => {
  lostDeletes = [ALONE];
  window.history.replaceState(null, '', '/workflows?view=standalone');
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.chooseScenario));
  await click(barButton(copy.deleteSelected));
  await click(dialogButton(copy.deleteSelected));
  expect(
    writes.map(({ method, path }) => `${method} ${path.split('/').at(-1)}`),
  ).toEqual(['POST archive']);
  await click(dialogButton(copy.cancel));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  // Both scenarios from the lost batch are still listed; choosing them again
  // leaves both out of a second delete attempt.
  await click(checkbox(copy.select('Which email API should I use?')));
  await click(checkbox(copy.select('Pick an email provider')));
  expect(bar()?.textContent).toContain(copy.selected(2));
  await click(barButton(copy.deleteSelected));
  expect(document.body.textContent).toContain(copy.bulkUnsettled);
  expect(
    (dialogButton(copy.deleteSelected) as HTMLButtonElement | undefined)
      ?.disabled,
  ).toBe(true);
});

// Fails if Run settings estimates while the workflows are unread: without
// them a paused workflow's scenarios count as scheduled.
it('gives no Run settings estimate while the workflows could not be read', async () => {
  failWorkflows = true;
  await render(<WorkflowsScreen />);
  await click(topBarButton(copy.runSettings));
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  expect(document.body.textContent).not.toContain(
    settingsRunCount(3, 2, 1, 'daily'),
  );
  expect(document.body.textContent).not.toContain(
    settingsRunCount(2, 1, 1, 'daily'),
  );
});

/** A workflow with one scenario, as its detail answers. */
const detail: WorkflowDetail = {
  ...workflow(ACTIVE_WORKFLOW, 'Send a transactional email', false),
  versions: [],
  scenarios: [
    {
      id: IN_ACTIVE,
      kind: 'named',
      ask: 'Send a receipt',
      persona: null,
      version: 1,
      heldOut: false,
      paused: false,
    },
  ],
};
/** The items the scenario card's menu offers. */
function cardMenuItems() {
  const menu = document
    .querySelector(`button[aria-label="${copy.actionsFor('Send a receipt')}"]`)
    ?.parentElement?.querySelector('[role="menu"]');
  expect(menu).toBeTruthy();
  return [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) =>
    item.textContent.trim(),
  );
}

// Fails if a Member is offered Delete on a workflow's scenario, which the
// API keeps for Admins, or loses Pause there.
it('offers a Member Pause but not Delete on a workflow’s scenario', async () => {
  session.role = 'member';
  await render(<WorkflowAsks workflow={detail} onRun={vi.fn()} />);
  expect(cardMenuItems()).toEqual([copy.pause]);
});

// Fails if hiding Delete from Members hides it from Admins too.
it('offers an Admin Pause, Edit and Delete on a workflow’s scenario', async () => {
  await render(<WorkflowAsks workflow={detail} onRun={vi.fn()} />);
  expect(cardMenuItems()).toEqual([copy.pause, copy.editAsk, copy.deleteAsk]);
});

// Fails if BulkRunDialog allows submitting a batch that already exceeds the
// organization's remaining monthly quota or omits the booking link.
it('blocks bulk Run upfront when the selection would cross the monthly quota', async () => {
  quotaResponse = {
    tier: 'custom',
    used: 9,
    limit: 10,
    remaining: 1,
    resetsAt: '2026-12-01T00:00:00.000Z',
    bookingUrl: 'https://cal.test/increase',
    isCapped: false,
  };
  await render(<WorkflowsScreen />);
  // Both workflows together have 2 visible scenarios (1 model each) -> needs 2 runs, 1 remaining.
  await click(checkbox(copy.select('Send a transactional email')));
  await click(checkbox(copy.select('Verify a sending domain')));
  await click(barButton(copy.runNow));
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain(copy.bulkRunQuotaExceeded(2, 1, 10));
  expect(dialogButton(copy.runRuns(2))?.hasAttribute('disabled')).toBe(true);
  const link = dialog?.querySelector<HTMLAnchorElement>(
    'a[href="https://cal.test/increase"]',
  );
  expect(link?.textContent.trim()).toBe(executionQuotaCopy.bookCall);
  expect(writes).toHaveLength(0);
});

// Fails if a server 403 EXECUTION_QUOTA_EXCEEDED omits the booking link, or
// if a successful bulk Run does not invalidate the execution quota query.
it('shows the booking link on quota refusal and refreshes quota after bulk Run', async () => {
  quotaResponse = {
    tier: 'custom',
    used: 5,
    limit: 10,
    remaining: 5,
    resetsAt: '2026-12-01T00:00:00.000Z',
    bookingUrl: 'https://cal.test/increase',
    isCapped: false,
  };
  quotaRefusedBulkRuns = true;
  await render(<WorkflowsScreen />);
  await click(checkbox(copy.select('Send a transactional email')));
  await click(barButton(copy.runNow));
  await click(dialogButton(copy.runRuns(1)));
  const dialog = document.querySelector('[role="dialog"]');
  expect(
    dialog
      ?.querySelector<HTMLAnchorElement>('a[href="https://cal.test/increase"]')
      ?.textContent.trim(),
  ).toBe(executionQuotaCopy.bookCall);
  // Now let the batch succeed and verify execution quota refetches.
  quotaRefusedBulkRuns = false;
  const readsBefore = quotaReads;
  await click(dialogButton(copy.runRuns(1)));
  expect(quotaReads).toBeGreaterThan(readsBefore);
});

// Fails if the standalone Surface or Status filter goes back to the browser:
// the surface (one at most) and the statuses must reach the API, and each
// chip must show the API's count rather than one from the rows on screen.
it('filters standalone scenarios on the server by one surface and status, with the API’s counts', async () => {
  scenarioCounts = {
    status: { active: 14, paused: 5 },
    surface: { any: 11, cli: 8 },
  };
  window.history.replaceState(null, '', '/workflows?view=standalone');
  await render(<WorkflowsScreen />);
  await click(
    [...document.querySelectorAll('button')].find(
      (button) => button.getAttribute('aria-label') === copy.filterButton(0),
    ),
  );
  const chip = (label: string) =>
    [...document.querySelectorAll('[data-slot="filter-chip"]')].find((each) =>
      each.textContent.startsWith(label),
    );
  expect(chip(copy.surfaces.cli)?.textContent).toBe(`${copy.surfaces.cli}8`);
  expect(chip(copy.runStatuses.paused)?.textContent).toBe(
    `${copy.runStatuses.paused}5`,
  );
  // One surface at most: choosing another replaces it.
  await pressChip(copy.surfaces.cli);
  await pressChip('Any surface');
  await pressChip(copy.runStatuses.active);
  await click(dialogButton(copy.showResults));
  const sent = scenarioListQueries.at(-1);
  expect([sent?.get('surface'), sent?.get('status')]).toEqual([
    'any',
    'active',
  ]);
  expect(document.body.textContent).toContain('Which email API should I use?');
  expect(document.body.textContent).not.toContain('Pick an email provider');
});

// Fails if the detail page's arrows stop following the list's order, the
// position stops counting it, or the URL stops following the workflow shown.
it('steps through the listed workflows from the detail page', async () => {
  window.history.replaceState(
    null,
    '',
    `/workflows?workflow=${ACTIVE_WORKFLOW}`,
  );
  await render(<WorkflowsScreen />);
  const page = () =>
    document.querySelector(`section[aria-label="${copy.inspect}"]`);
  expect(page()?.textContent).toContain(copy.position(1, 2));
  expect(page()?.querySelector('h1')?.textContent).toBe(
    'Send a transactional email',
  );
  await click(
    page()?.querySelector(`button[aria-label="${copy.nextWorkflow}"]`),
  );
  expect(new URLSearchParams(window.location.search).get('workflow')).toBe(
    PAUSED_WORKFLOW,
  );
  expect(page()?.textContent).toContain(copy.position(2, 2));
  expect(page()?.querySelector('h1')?.textContent).toBe(
    'Verify a sending domain',
  );
  // The last has no next; the wrapper stands in for the disabled arrow.
  expect(
    page()
      ?.querySelector(`[aria-label="${copy.nextWorkflow}"]`)
      ?.getAttribute('aria-disabled'),
  ).toBe('true');
});

// Fails if the header's Run now runs anything but this workflow, stops
// counting its runs from each scenario's agents and models, or drops the
// paused note on a paused workflow.
it('runs one workflow from its header, counting each scenario’s runs', async () => {
  bulkSkipped = false;
  window.history.replaceState(
    null,
    '',
    `/workflows?workflow=${PAUSED_WORKFLOW}`,
  );
  await render(<WorkflowsScreen />);
  await click(
    [...document.querySelectorAll('header button')].find(
      (button) => controlText(button) === copy.runNow,
    ),
  );
  const dialog = document.querySelector(
    '[role="dialog"][data-slot="dialog-content"]',
  );
  expect(dialog?.textContent).toContain(copy.workflowRunTitle);
  expect(dialog?.textContent).toContain(copy.runsCounted(1));
  expect(dialog?.textContent).toContain(copy.pausedRunsOnce);
  expect(dialog?.textContent).toContain('Verify my domain');
  await click(dialogButton(copy.runRuns(1)));
  expect(
    writes
      .filter(({ path }) => path.endsWith('/runs/bulk'))
      .map(({ body }) => body),
  ).toEqual([{ workflowIds: [PAUSED_WORKFLOW], mcpSetting: 'found' }]);
});

// Fails if Run now on a scenario card sends the whole workflow.
it('runs only the scenario selected on its card', async () => {
  bulkSkipped = false;
  window.history.replaceState(
    null,
    '',
    `/workflows?workflow=${PAUSED_WORKFLOW}`,
  );
  await render(<WorkflowsScreen />);
  await click(
    [...document.querySelectorAll('article button')].find(
      (button) => controlText(button) === copy.runNow,
    ),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    copy.scenarioRunTitle,
  );
  await click(dialogButton(copy.runRuns(1)));
  expect(
    writes
      .filter(({ path }) => path.endsWith('/runs/bulk'))
      .map(({ body }) => body),
  ).toEqual([{ scenarioIds: [IN_PAUSED], mcpSetting: 'found' }]);
});

// Fails if the composer opens the scenario form without the typed prompt.
it('carries the inline scenario draft into the create form', async () => {
  window.history.replaceState(
    null,
    '',
    `/workflows?workflow=${ACTIVE_WORKFLOW}`,
  );
  await render(<WorkflowsScreen />);
  const composer = document.querySelector<HTMLInputElement>(
    `input[aria-label="${copy.addScenarioRow}"]`,
  );
  if (!composer?.form) throw new Error('Missing scenario composer.');
  const prompt = 'Send a Northwind receipt to ops@example.com';
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(composer, prompt);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => {
    composer.form?.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
  await settle();
  expect(
    document.querySelector<HTMLTextAreaElement>('#scenario-ask')?.value,
  ).toBe(prompt);
  expect(writes).toEqual([]);
});
