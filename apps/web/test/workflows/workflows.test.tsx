// @vitest-environment jsdom
import { act, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
  focusManager,
} from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import type { z } from 'zod';
import { aboutLabel } from '../../copy/tooltips';
import { routes } from '../../lib/routes';
import type {
  SimulationAnalyticsReport,
  WorkflowDetail,
  WorkflowSummary,
} from '@agentrail/contracts';
import { WorkflowDialog } from '../../features/workflows/workflow-dialog';
import { AddWorkflowDialog } from '../../features/workflows/add-workflow-dialog';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { WorkflowsScreen } from '../../features/workflows/screen';
import { LastAttempt } from '../../features/workflows/last-attempt';
import { workflowCopy as copy } from '../../features/workflows/copy';
import { controlText } from '../support/render';
vi.mock('next/navigation', () => ({
  usePathname: () => '/workflows',
  useRouter: () => ({ replace: vi.fn() }),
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
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: {
      id: 'workspace',
      name: 'Mailer',
      normalizedDomain: 'mailer.test',
    },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../../features/setup/stage-notice', () => ({
  StageNotice: () => null,
}));
// The chat lives above the pages; here its questions are only recorded.
const asked = vi.hoisted(() => [] as unknown[][]);
vi.mock('../../features/ask-agentrail/chat-state', () => ({
  useChat: () => ({
    canAsk: true,
    writing: false,
    asking: { isPending: false },
    unavailableReason: null,
    ask: (...args: unknown[]) => asked.push(args),
  }),
  useChatPageRecord: () => undefined,
}));
const VERSION = '11111111-1111-4111-8111-111111111111';
const NEXT_VERSION = '22222222-2222-4222-8222-222222222222';
const SEND_EMAIL = '33333333-3333-4333-8333-333333333333';
const CREATE_PROJECT = '44444444-4444-4444-8444-444444444444';
let complete = false;
// The last attempt every read of the workflow answers with.
let lastAttempt: WorkflowSummary['lastAttempt'] = {
  result: 'stopped',
  stoppedBy: 'Exports need the Pro plan.',
};
let posts = 0;
/** The same job's workflows on other surfaces, listed after it. */
let elsewhere: WorkflowSummary[] = [];
let lastPost: { path: string; body: unknown } | undefined;
let pendingCreate = false;
let namedAgents = false;
/** A read that answers 500, or never answers, keyed by its path fragment. */
let failing: string[] = [];
let pending: string[] = [];
/** The workspace has Mailer alone, not Mailer and Dbcloud. */
let singleProduct = false;
const AGENT_MODEL = '77777777-7777-4777-8777-777777777777';
const SCENARIO_ID = '88888888-8888-4888-8888-888888888888';
const TOPIC_ID = '99999999-9999-4999-8999-999999999999';
function summary(): WorkflowSummary {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    title: 'Send a transactional email',
    productKey: 'mailer',
    capabilityKey: 'send-email',
    surface: 'api',
    scenarioCount: 2,
    signUp: null,
    currentVersion: {
      id: complete ? NEXT_VERSION : VERSION,
      version: complete ? 2 : 1,
      productStart: 'test_account',
    },
    lastAttempt,
    paused: false,
  };
}
function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  if (['POST', 'PATCH', 'PUT'].includes(options.method ?? 'GET')) {
    posts++;
    lastPost = { path, body: options.body };
    if (pendingCreate) return new Promise(() => {});
    return Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'No response'));
  }
  if (pending.some((fragment) => path.includes(fragment)))
    return new Promise(() => {});
  if (failing.some((fragment) => path.includes(fragment)))
    return Promise.reject(
      new ApiError(
        500,
        'INTERNAL_ERROR',
        'Something went wrong on our side. Try again in a moment.',
      ),
    );
  if (path.includes('/scenario-options'))
    return Promise.resolve(
      schema.parse({
        products: [{ key: 'mailer', name: 'Mailer' }],
        competitors: [],
        workflows: [],
        agentModels: namedAgents
          ? [{ id: AGENT_MODEL, agent: 'claude-code', model: 'anthropic' }]
          : [],
        starterRepositories: [],
      }),
    );
  if (path.includes('/workflows/options'))
    return Promise.resolve(
      schema.parse({
        brandVaultVersionId: VERSION,
        products: editorProducts(),
        facts: [{ id: SEND_EMAIL, label: 'Mailer sends email' }],
        preparationOperations: [
          { productKey: 'mailer', id: SEND_EMAIL, label: 'POST /emails' },
          {
            productKey: 'dbcloud',
            id: CREATE_PROJECT,
            label: 'POST /projects',
          },
        ],
      }),
    );
  if (path.startsWith('/v1/simulation-starter-repositories'))
    return Promise.resolve(
      schema.parse({ items: [], total: 0, page: 1, pageSize: 100 }),
    );
  if (path === `/v1/workspaces/workspace/workflows/${summary().id}`) {
    const value: WorkflowDetail = {
      ...summary(),
      scenarios: [],
      versions: [
        {
          id: VERSION,
          version: 1,
          inUse: true,
          job: null,
          outcome: null,
          brandVaultVersionId: VERSION,
          starterRepositoryId: null,
          starterRevision: null,
          starterRepositoryName: null,
          productStart: 'none',
          browser: false,
          content: {
            job: null,
            steps: [
              {
                key: 'send',
                title: 'Send an email',
                cites: [SEND_EMAIL],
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
                ],
              },
            ],
            results: [
              {
                key: 'done',
                title: 'Email accepted',
                confirms: 'send',
                signals: [
                  {
                    key: 'accepted',
                    kind: 'request',
                    method: 'POST',
                    host: 'api.mailer.test',
                    path: '/emails',
                    status: '2xx',
                  },
                ],
              },
            ],
            claimKeys: [],
            seed: [],
          },
        },
      ],
    };
    return Promise.resolve(schema.parse(value));
  }
  if (path.includes('/simulation-analytics/report'))
    return Promise.resolve(schema.parse(emptyReport()));
  if (path.startsWith('/v1/workspaces/workspace/scenarios?'))
    return Promise.resolve(schema.parse(scenarioList()));
  if (path.startsWith('/v1/workspaces/workspace/workflows?')) {
    return Promise.resolve(
      schema.parse({
        items: [summary(), ...elsewhere],
        nextCursor: null,
        counts: {
          product: {},
          surface: {},
          status: { active: 0, paused: 0 },
          lastAttempt: {
            done: 0,
            located: 0,
            stopped: 0,
            not_made: 0,
            none: 0,
          },
        },
      }),
    );
  }
  return Promise.reject(new Error(`Unexpected request ${path}`));
}
/** A workflow's results with no runs judged yet. */
function emptyReport() {
  return {
    metrics: [],
    kpiBands: {
      researchedBeforeAnswering: null,
      organicChoice: null,
      headToHeadWinRate: null,
      jobCompletion: null,
    },
    research: {
      runs: 0,
      researchedRuns: 0,
      rate: null,
      avgSearches: null,
      avgPages: null,
    },
    topicBreakdown: [],
    effort: [],
    steps: [],
    tokens: [],
    failures: [],
  } satisfies SimulationAnalyticsReport;
}

/** The workspace's scenarios: one on the workflow when agents are named. */
function scenarioList() {
  return {
    items: namedAgents
      ? [
          {
            id: SCENARIO_ID,
            productKey: 'mailer',
            workflowId: summary().id,
            topicId: TOPIC_ID,
            kind: 'named',
            competitorKey: null,
            heldOut: false,
            paused: false,
            surface: 'api',
            starterMode: 'auto',
            starterRepositoryId: null,
            browser: true,
            currentVersion: {
              id: VERSION,
              version: 1,
              ask: 'Send a receipt',
              persona: null,
              judgeInstructions: null,
            },
            tagIds: [],
            agentModelIds: [AGENT_MODEL],
          },
        ]
      : [],
    nextCursor: null,
    counts: { surface: {}, status: { active: 0, paused: 0 } },
  };
}

/** The products the editor offers: Mailer, and Dbcloud unless there is one. */
function editorProducts() {
  const mailer = {
    key: 'mailer',
    name: 'Mailer',
    surfaces: ['api', 'cli', 'mcp_server'],
  };
  if (singleProduct) return [mailer];
  return [mailer, { key: 'dbcloud', name: 'Dbcloud', surfaces: ['api'] }];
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
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  act(() =>
    root?.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>{children}</TooltipProvider>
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
function button(label: string) {
  return [...document.body.querySelectorAll('button')].find(
    (button) => controlText(button) === label,
  );
}
async function select(label: string, option: string) {
  const trigger = [...document.body.querySelectorAll('[role="combobox"]')].find(
    (element) => element.getAttribute('aria-label') === label,
  );
  expect(trigger).toBeTruthy();
  // In jsdom a key press that reopens a select just closed (or opened after
  // another test's dialog) is sometimes lost: press until its list is open.
  for (let tries = 0; tries < 5; tries++) {
    if (document.querySelector('[role="listbox"]')) break;
    act(() => {
      trigger?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    await settle();
  }
  const choice = [...document.body.querySelectorAll('[role="option"]')].find(
    (element) => element.textContent === option,
  );
  expect(choice).toBeTruthy();
  act(() => {
    choice?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  await settle();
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
  complete = false;
  lastAttempt = { result: 'stopped', stoppedBy: 'Exports need the Pro plan.' };
  posts = 0;
  elsewhere = [];
  lastPost = undefined;
  pendingCreate = false;
  namedAgents = false;
  failing = [];
  pending = [];
  singleProduct = false;
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  client.clear();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
});
// Fails if a product change updates only productKey and leaves the previous product's stored seed attached.
it('visibly clears Mailer preparation when switching to Dbcloud and offers the new product operation', async () => {
  await render(
    <WorkflowDialog workflow={undefined} onClose={vi.fn()} onSaved={vi.fn()} />,
  );
  await click(button(copy.addSeed));
  expect(
    document.body.querySelectorAll(`[aria-label="${copy.fields.operation}"]`),
  ).toHaveLength(1);
  expect(document.body.textContent).toContain('POST /emails');
  await select(copy.product, 'Dbcloud');
  expect(
    document.body.querySelectorAll(`[aria-label="${copy.fields.operation}"]`),
  ).toHaveLength(0);
  expect(document.body.textContent).toContain(copy.preparationProductChanged);
  await click(button(copy.addSeed));
  expect(document.body.textContent).toContain('POST /projects');
  expect(document.body.textContent).not.toContain('POST /emails');
});
// Fails if a click on the row's agent mark stops opening the workflow, or the mark no longer names the agent.
it('opens a workflow from its row and names the agent on its icon', async () => {
  namedAgents = true;
  await render(<WorkflowsScreen />);
  const agent = document.querySelector<HTMLButtonElement>(
    '[data-slot="tooltip-trigger"][aria-label="Claude Code"]',
  );
  expect(agent).toBeTruthy();
  expect(document.querySelector('[data-slot="table-row-link"]')).toBeTruthy();
  await click(
    document.querySelector(`[aria-label="${copy.select(summary().title)}"]`),
  );
  expect(new URLSearchParams(window.location.search).get('workflow')).toBe(
    null,
  );
  await click(agent);
  expect(new URLSearchParams(window.location.search).get('workflow')).toBe(
    summary().id,
  );
});

// Fails if someone shows the product's own sentence a person would not
// understand, drops the surface group, or the "Why?" button stops asking
// Ask Agentrail about this workflow.
it('shows the last attempt in plain words under its surface, and asks Agentrail why', async () => {
  await render(<WorkflowsScreen />);
  const text = document.body.textContent;
  expect(text).toContain('API · 1');
  expect(text).toContain(copy.lastAttempts.stopped);
  expect(text).not.toContain('Exports need the Pro plan.');
  await click(button(copy.why));
  expect(asked).toEqual([
    [
      copy.whyQuestion('Send a transactional email'),
      {
        record: {
          kind: 'workflow',
          id: summary().id,
          name: 'Send a transactional email',
        },
      },
    ],
  ]);
});

function CreateWorkflowHarness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open create workflow</button>
      {open ? (
        <WorkflowDialog
          workflow={undefined}
          onClose={() => setOpen(false)}
          onSaved={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
async function input(label: string, value: string) {
  const fieldLabel = [...document.querySelectorAll('label')].find(
    (el) => el.textContent === label,
  );
  const field = fieldLabel ? document.getElementById(fieldLabel.htmlFor) : null;
  if (!(field instanceof HTMLInputElement))
    throw new Error(`Missing input ${label}`);
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}
async function fillWorkflow() {
  await input(copy.titleField, 'Send a Mailer email');
  await click(button(copy.addStep));
  await input(copy.stepTitle, 'Send the message');
  await click(
    [...document.querySelectorAll('label')]
      .find((el) => el.textContent === 'Mailer sends email')
      ?.querySelector('[role="checkbox"]'),
  );
  await click(button(copy.addResult));
  await input(copy.resultTitle, 'Message accepted');
}
// Fails if the dialog opens on its title's info tip, showing the tooltip
// and spending the first Escape on it, or if a tap no longer opens the
// notice that saving starts readiness checks.
it('opens on the job name, with the title tip shut until tapped', async () => {
  await render(<CreateWorkflowHarness />);
  expect(document.activeElement?.id).toBe('workflow-title');
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  await click(
    document.querySelector<HTMLButtonElement>(
      `button[aria-label="${aboutLabel(copy.createTitle)}"]`,
    ),
  );
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
    copy.formHint,
  );
});
// Fails if remounting authorizes a duplicate of an uncertain create.
it('retains an uncertain workflow create after dismissal and reopening', async () => {
  await render(<CreateWorkflowHarness />);
  await fillWorkflow();
  await click(button(copy.create));
  expect(posts).toBe(1);
  expect(document.body.textContent).toContain(apiCopy.unconfirmedCreate);
  expect(button(copy.cancel)?.hasAttribute('disabled')).toBe(false);
  await click(button(copy.cancel));
  await click(button(copy.discard));
  await click(button('Open create workflow'));
  expect(document.body.textContent).toContain(apiCopy.unconfirmedCreate);
  expect(button(copy.create)?.hasAttribute('disabled')).toBe(true);
  expect(posts).toBe(1);
});
// Fails if a new observer forgets the create still in flight.
it('retains a pending workflow create across dialog remounts', async () => {
  pendingCreate = true;
  await render(<CreateWorkflowHarness />);
  await fillWorkflow();
  await click(button(copy.create));
  expect(posts).toBe(1);
  act(() =>
    root?.render(
      <QueryClientProvider client={client}>
        <span>Other route</span>
      </QueryClientProvider>,
    ),
  );
  await settle();
  act(() =>
    root?.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <CreateWorkflowHarness />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
  expect(button(copy.saving)?.hasAttribute('disabled')).toBe(true);
  expect(button(copy.cancel)?.hasAttribute('disabled')).toBe(true);
  expect(posts).toBe(1);
});

async function openTab(label: string) {
  const trigger = [...document.querySelectorAll('[role="tab"]')].find((item) =>
    item.textContent.replace(/\s+/g, ' ').trim().startsWith(label),
  );
  if (!trigger) throw new Error(`Missing tab ${label}`);
  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  await settle();
}
// Fails if the detail page opens on Definition instead of Scenarios, its
// tab stops following the URL, or All workflows drops the rest of the URL.
it('opens the selected workflow on Scenarios and keeps the URL in step', async () => {
  window.history.replaceState(
    null,
    '',
    `${routes.workflow(summary().id)}&source=scenario`,
  );
  await render(<WorkflowsScreen />);
  expect(document.body.textContent).not.toContain('Email accepted');
  await openTab('Definition');
  expect(document.body.textContent).toContain('Email accepted');
  expect(new URLSearchParams(window.location.search).get('detail')).toBe(
    'definition',
  );
  await click(button(copy.allWorkflows));
  expect(document.querySelector('[data-slot="table-row-link"]')).not.toBeNull();
  const params = new URLSearchParams(window.location.search);
  expect([params.get('workflow'), params.get('detail')]).toEqual([null, null]);
  expect(params.get('source')).toBe('scenario');
});

// Fails if someone brings back the Production tab or the recorded steps
// above the tabs, or puts the workflow back in a sheet.
it('replaces the workflow list with Scenarios, Definition and Results', async () => {
  window.history.replaceState(null, '', routes.workflow(summary().id));
  await render(<WorkflowsScreen />);
  expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();
  expect(document.querySelector('[data-slot="table-row-link"]')).toBeNull();
  const detail = document.querySelector(
    `section[aria-label="${copy.inspect}"]`,
  );
  expect(detail?.querySelector('h1')?.textContent).toBe(summary().title);
  expect(
    [...(detail?.querySelectorAll('[role="tab"]') ?? [])].map((tab) =>
      tab.textContent.replace(/\d+$/, ''),
    ),
  ).toEqual([copy.asksTab, copy.definition, copy.resultsTab]);
  // The recorded steps were listed above the tabs: the step's name shows
  // only once its Definition tab is opened.
  expect(detail?.textContent).not.toContain('Send an email');
  expect(detail?.querySelector('a[href^="/workflow-attempts/"]')).toBeNull();
});

// Fails if definition failures lose their connection to editable controls.
it('marks missing definition names and supporting facts inline without schema paths', async () => {
  await render(<CreateWorkflowHarness />);
  await input(copy.titleField, 'Send a Mailer email');
  await click(button(copy.addStep));
  await click(button(copy.addResult));
  await click(button(copy.create));
  const names = [...document.querySelectorAll('input[aria-invalid="true"]')];
  expect(names).toHaveLength(2);
  for (const field of names) {
    const description = field.getAttribute('aria-describedby');
    expect(description).toBeTruthy();
    expect(document.getElementById(description ?? '')?.textContent).toBe(
      copy.requiredName,
    );
  }
  const citation = document.querySelector(
    '[role="checkbox"][aria-invalid="true"]',
  );
  expect(
    document.getElementById(citation?.getAttribute('aria-describedby') ?? '')
      ?.textContent,
  ).toBe(copy.chooseCitation);
  expect(document.body.textContent).not.toContain('content ·');
  expect(posts).toBe(0);
});

// Fails if a lost edit response is treated as a new create and locks the form.
it('keeps an uncertain edit classified as an edit', async () => {
  const workflow = await api(
    `/v1/workspaces/workspace/workflows/${summary().id}`,
    (await import('@agentrail/contracts')).workflowDetailSchema,
  );
  await render(
    <WorkflowDialog
      workflow={workflow}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  await input(copy.titleField, 'Send a Mailer notification');
  await click(button(copy.save));
  expect(posts).toBe(1);
  expect(document.body.textContent).toContain(apiCopy.unconfirmed);
  expect(document.body.textContent).not.toContain(apiCopy.unconfirmedCreate);
  expect(document.querySelector('fieldset')?.disabled).toBe(false);
  expect(button(copy.save)?.hasAttribute('disabled')).toBe(false);
});

// Fails if the edit form loads a newer definition the screen hides (one whose
// check failed, internal since 2026-11-16) instead of the active one it shows.
it('edits the active definition, not a newer one whose check failed', async () => {
  const shown = await api(
    `/v1/workspaces/workspace/workflows/${summary().id}`,
    (await import('@agentrail/contracts')).workflowDetailSchema,
  );
  const [active] = shown.versions;
  if (!active) throw new Error('Missing the active definition');
  const failed = {
    ...active,
    id: NEXT_VERSION,
    version: 2,
    inUse: false,
    content: {
      ...active.content,
      steps: active.content.steps.map((step) => ({
        ...step,
        title: 'A step the screen never showed',
      })),
    },
  };
  await render(
    <WorkflowDialog
      workflow={{ ...shown, versions: [failed, active] }}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  const values = [...document.querySelectorAll('input')].map(
    (field) => field.value,
  );
  expect(values).toContain('Send an email');
  expect(values).not.toContain('A step the screen never showed');
});

// Fails if deleting the last state assertion leaves its corrective action unmarked.
it('connects a missing product-state assertion to the add assertion button', async () => {
  const workflow = await api(
    `/v1/workspaces/workspace/workflows/${summary().id}`,
    (await import('@agentrail/contracts')).workflowDetailSchema,
  );
  await render(
    <WorkflowDialog
      workflow={workflow}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  await select(copy.signal, copy.evidenceTypes.state_read);
  const assertionCheck = document.querySelector(
    `[role="combobox"][aria-label="${copy.fields.op}"]`,
  );
  const assertion = assertionCheck?.closest(
    '[data-slot="field"]',
  )?.parentElement;
  await click(
    [...(assertion?.querySelectorAll('button') ?? [])].find(
      (control) => control.textContent === copy.remove,
    ),
  );
  await click(button(copy.save));
  const add = button(copy.fields.assertions);
  expect(add?.getAttribute('aria-invalid')).toBe('true');
  expect(
    document.getElementById(add?.getAttribute('aria-describedby') ?? '')
      ?.textContent,
  ).toBe(copy.requiredDefinitionField);
  expect(posts).toBe(0);
  await click(add);
  expect(add?.getAttribute('aria-invalid')).toBe('false');
});

// Fails if someone offers "Why?" beside an attempt that did the job or one
// that could not start on the surface (there is nothing to explain there),
// or stops offering it beside one that found where the job is done.
it.each([
  ['done', false],
  ['not_made', false],
  ['located', true],
  ['stopped', true],
] as const)(
  'offers "Why?" beside a %s attempt: %s',
  async (result, offered) => {
    await render(
      <LastAttempt
        workflow={{
          id: summary().id,
          title: 'Send a transactional email',
          lastAttempt: { result, stoppedBy: null },
        }}
      />,
    );
    expect(document.body.textContent).toContain(copy.lastAttempts[result]);
    expect(button(copy.why) !== undefined).toBe(offered);
  },
);

// Fails if someone hides "Try the job again" on an attempt that did not do
// the job, shows it on one that did, or the button stops asking for a new
// attempt (decided 2026-11-21).
it('offers "Try the job again" unless the last attempt did the job', async () => {
  window.history.replaceState(null, '', routes.workflow(summary().id));
  await render(<WorkflowsScreen />);
  const before = posts;
  await click(button(copy.tryAgain));
  expect(posts).toBe(before + 1);
  act(() => root?.unmount());
  document.body.innerHTML = '';
  lastAttempt = { result: 'done', stoppedBy: null };
  await render(<WorkflowsScreen />);
  expect(document.body.textContent).toContain(copy.lastAttemptBy);
  expect(button(copy.tryAgain)).toBeUndefined();
  act(() => root?.unmount());
  document.body.innerHTML = '';
  // Not tried yet: offered, though "Why?" is not.
  lastAttempt = null;
  await render(<WorkflowsScreen />);
  expect(button(copy.tryAgain)).toBeDefined();
  expect(button(copy.why)).toBeUndefined();
});

// Fails if a move onto a surface where the job already has a workflow is
// saved instead of linking to that workflow, or a free surface is not sent.
it('moves a workflow to a free surface, and links to the one already on a taken surface', async () => {
  elsewhere = [
    {
      ...summary(),
      id: '66666666-6666-4666-8666-666666666666',
      surface: 'mcp_server',
    },
  ];
  window.history.replaceState(null, '', routes.workflow(summary().id));
  await render(<WorkflowsScreen />);
  // The surface menu waits on the editor options, read after the detail.
  await settle();
  await select(copy.moveSurface, copy.surfaceTaken(copy.surfaces.mcp_server));
  expect(posts).toBe(0);
  expect(document.body.textContent).toContain(
    copy.alreadyOn(copy.surfaces.mcp_server),
  );
  expect(button(copy.openThatOne)).toBeDefined();
  await select(copy.moveSurface, copy.surfaces.cli);
  expect(lastPost).toEqual({
    path: `/v1/workspaces/workspace/workflows/${summary().id}/surface`,
    body: { surface: 'cli' },
  });
});

// Fails if the form offers surfaces the product does not have, starts any
// unticked, or sends a surface the person unticked.
it('adds a job on each of the product’s surfaces that stays ticked', async () => {
  pendingCreate = true;
  await render(
    <AddWorkflowDialog
      open
      onClose={vi.fn()}
      onAdded={vi.fn()}
      onFullDefinition={vi.fn()}
    />,
  );
  const options = () =>
    [
      ...document.querySelectorAll(
        '[aria-labelledby="add-workflow-surfaces"] label',
      ),
    ].map((label) => [
      label.textContent,
      label.querySelector('[role="checkbox"]')?.getAttribute('aria-checked'),
    ]);
  expect(options()).toEqual([
    [copy.surfaces.api, 'true'],
    [copy.surfaces.cli, 'true'],
    [copy.surfaces.mcp_server, 'true'],
  ]);
  await input(copy.jobLabel, 'export the list of bounced emails');
  await click(
    [
      ...document.querySelectorAll(
        '[aria-labelledby="add-workflow-surfaces"] label',
      ),
    ]
      .find((label) => label.textContent === copy.surfaces.cli)
      ?.querySelector('[role="checkbox"]'),
  );
  await click(button(copy.addWorkflow));
  expect(lastPost).toEqual({
    path: '/v1/workspaces/workspace/workflows/jobs',
    body: {
      job: 'export the list of bounced emails',
      productKey: 'mailer',
      surfaces: ['api', 'mcp_server'],
    },
  });
});

// Fails if the dialog goes back to reading the products as an empty list
// while that read is loading or has failed: it then tells the Admin, as fact,
// that research found no surface for the product.
it('says the products are loading or could not be loaded, never that the product has no surfaces', async () => {
  pending = ['/workflows/options'];
  await render(
    <AddWorkflowDialog
      open
      onClose={vi.fn()}
      onAdded={vi.fn()}
      onFullDefinition={vi.fn()}
    />,
  );
  expect(document.body.textContent).toContain(copy.loadingSurfaces);
  expect(document.body.textContent).not.toContain(copy.noSurfaces);
  act(() => root?.unmount());
  client.clear();
  document.body.innerHTML = '';
  pending = [];
  failing = ['/workflows/options'];
  await render(
    <AddWorkflowDialog
      open
      onClose={vi.fn()}
      onAdded={vi.fn()}
      onFullDefinition={vi.fn()}
    />,
  );
  expect(document.body.textContent).toContain(copy.optionsFailed);
  expect(document.body.textContent).not.toContain(copy.noSurfaces);
  failing = [];
  await click(button(apiCopy.retry));
  expect(document.body.textContent).not.toContain(copy.optionsFailed);
  expect(
    document.querySelectorAll(
      '[aria-labelledby="add-workflow-surfaces"] label',
    ),
  ).toHaveLength(3);
});

// Fails if a failed scenarios or scenario-options read on the Workflows tab
// goes back to blank counts and no agents with nothing said.
it('says when the scenarios or their agents could not be loaded', async () => {
  failing = ['/scenarios?', '/scenario-options'];
  await render(<WorkflowsScreen />);
  expect(document.body.textContent).toContain(copy.scenariosFailed);
  expect(document.body.textContent).toContain(copy.agentsFailed);
});

// Fails if the Create workflow dialog goes back to hiding Product when the
// workspace has one product, or stops counting the workflows it adds.
it('always shows Product in Create workflow, and counts the workflows it adds', async () => {
  singleProduct = true;
  await render(
    <AddWorkflowDialog
      open
      onClose={vi.fn()}
      onAdded={vi.fn()}
      onFullDefinition={vi.fn()}
    />,
  );
  expect(
    document.querySelector(
      `[role="combobox"][aria-label="${copy.filterProduct}"]`,
    )?.textContent,
  ).toBe('Mailer');
  expect(document.body.textContent).toContain(copy.addsWorkflows(3));
  await click(
    [
      ...document.querySelectorAll(
        '[aria-labelledby="add-workflow-surfaces"] label',
      ),
    ]
      .find((label) => label.textContent === copy.surfaces.cli)
      ?.querySelector('[role="checkbox"]'),
  );
  expect(document.body.textContent).toContain(copy.addsWorkflows(2));
});

// Fails if someone removes the grid column constraint, widened dialog max-width,
// or form min-w-0 that keeps AddWorkflowDialog inputs and footer actions inside
// the dialog padding.
it('constrains AddWorkflowDialog content grid and form width inside dialog padding', async () => {
  await render(
    <AddWorkflowDialog
      open
      onClose={vi.fn()}
      onAdded={vi.fn()}
      onFullDefinition={vi.fn()}
    />,
  );
  const content = document.querySelector('[data-slot="dialog-content"]');
  const form = content?.querySelector('form');
  expect(content?.className).toContain('grid-cols-[minmax(0,1fr)]');
  expect(content?.className).toContain('sm:max-w-xl');
  expect(form?.className).toContain('min-w-0');
});
