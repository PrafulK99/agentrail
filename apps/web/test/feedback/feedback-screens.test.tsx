// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type {
  FeedbackPlacement,
  FeedbackProject,
  FeedbackReport,
  FeedbackSigningSecret,
} from '@agentrail/contracts';
import { toast } from '@agentrail/ui/components/sonner';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { aboutLabel } from '../../copy/tooltips';
import { feedbackCopy as copy } from '../../features/feedback/copy';
import { FeedbackProjectScreen } from '../../features/feedback/project-screen';
import { FeedbackScreen } from '../../features/feedback/screen';

const state = vi.hoisted(
  (): {
    role: 'admin' | 'member';
    domain: string;
    push: (to: string) => void;
  } => ({
    role: 'admin',
    domain: 'acme.test',
    push: () => undefined,
  }),
);

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: {
      id: 'workspace',
      name: 'Acme Workspace',
      normalizedDomain: state.domain,
    },
    role: state.role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: (to: string) => state.push(to),
    replace: () => undefined,
  }),
  usePathname: () => '/feedback',
  useSearchParams: () => new URLSearchParams(),
}));

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const SECRET = `fbsec_${'s'.repeat(39)}wxyz`;

function project(overrides: Partial<FeedbackProject> = {}): FeedbackProject {
  return {
    id: PROJECT_ID,
    slug: 'acme',
    name: 'Acme',
    invitation: null,
    status: 'accepting',
    slugFixed: true,
    surfaces: [],
    signedOnly: false,
    suspended: false,
    limits: { perHour: 600, perDay: 5_000 },
    refusals: { last7Days: 0, latestHour: null },
    pageUrl: 'https://feedback.test/p/acme',
    cardUrl: 'https://feedback.test/v1/feedback/acme',
    collectionUrl: 'https://feedback.test/v1/feedback/acme/reports',
    createdAt: '2026-10-01T10:00:00.000Z',
    ...overrides,
  };
}

const report: FeedbackReport = {
  id: '22222222-2222-4222-8222-222222222222',
  receivedAt: '2026-10-02T10:00:00.000Z',
  observation: 'I found CSV export but could not find PDF export.',
  goal: 'Export a report as PDF',
  outcome: 'blocked',
  category: 'missing_capability',
  reference: 'export_report',
  surface: 'mcp',
  productVersion: null,
  requestReference: null,
  agent: 'Claude Code',
  invite: null,
  route: 'forwarded',
  provenance: 'customer',
  redactions: [],
  repeatCount: 0,
  metadata: null,
  test: false,
};

let shown: FeedbackProject;
let reports: FeedbackReport[];
let secrets: FeedbackSigningSecret[];
let requests: { path: string; method: string; body?: unknown }[];
let placements: FeedbackPlacement[];
// Naming another placement is refused: the project has its 50.
let placementLimitReached: boolean;
let deleted: boolean;
// The create's answer never arrives: after it committed, or before.
let loseCreateAnswer: false | 'committed' | 'not committed';
// The list read is refused, as when the API has the feature off.
let listRefused: ApiError | undefined;
// Reading the project's signing secrets fails.
let secretsUnreadable: boolean;

const BASE = '/v1/workspaces/workspace/feedback-projects';
const PROJECT_PATH = `${BASE}/${PROJECT_ID}`;
const SECRETS_PATH = `${PROJECT_PATH}/signing-secrets`;

// The project's signing secrets: listed, created (its answer possibly lost)
// and revoked.
function secretsAnswer(path: string, method: string): Promise<unknown> {
  if (method === 'POST') {
    const created = {
      id: '33333333-3333-4333-8333-333333333333',
      hint: 'wxyz',
      createdAt: '2026-10-03T10:00:00.000Z',
    };
    if (loseCreateAnswer !== 'not committed') secrets = [...secrets, created];
    return loseCreateAnswer
      ? Promise.reject(
          new ApiError(0, 'UNCONFIRMED_RESPONSE', apiCopy.unconfirmed),
        )
      : Promise.resolve({ ...created, secret: SECRET });
  }
  if (method === 'DELETE') {
    const secretId = path.slice(path.lastIndexOf('/') + 1);
    secrets = secrets.filter((secret) => secret.id !== secretId);
    return Promise.resolve({ revokedSecretId: secretId });
  }
  return secretsUnreadable
    ? Promise.reject(new ApiError(503, 'UNAVAILABLE', 'Try again shortly.'))
    : Promise.resolve({ items: secrets });
}

// The project's placements: listed, and named.
function placementsAnswer(method: string, body: unknown): Promise<unknown> {
  if (method === 'POST') {
    const { label } = body as { label: string };
    if (placementLimitReached) {
      return Promise.reject(
        new ApiError(
          409,
          'FEEDBACK_PLACEMENT_LIMIT',
          'This project already has 50 placements. Remove one before naming another.',
        ),
      );
    }
    if (placements.some((placement) => placement.label === label)) {
      return Promise.reject(
        new ApiError(
          409,
          'FEEDBACK_PLACEMENT_EXISTS',
          'This project already has a placement with that label. Use it, or choose another label.',
        ),
      );
    }
    const named: FeedbackPlacement = {
      id: '44444444-4444-4444-8444-444444444444',
      label,
      pageViews: 0,
      firstReportAt: null,
      quiet: false,
    };
    placements = [...placements, named];
    return Promise.resolve(named);
  }
  return Promise.resolve({ items: placements });
}

// The project and what is read from it; once deleted, the project answers
// 404 and what is read from it never answers.
function projectAnswer(
  path: string,
  method: string,
  body: unknown,
): Promise<unknown> {
  if (path === `${PROJECT_PATH}/placements` && !deleted) {
    return placementsAnswer(method, body);
  }
  if (path.startsWith(SECRETS_PATH) && !deleted) {
    return secretsAnswer(path, method);
  }
  if (method === 'DELETE') {
    deleted = true;
    return Promise.resolve({ deletedProjectId: PROJECT_ID });
  }
  if (deleted) {
    return path === PROJECT_PATH
      ? Promise.reject(
          new ApiError(
            404,
            'NOT_FOUND',
            'This feedback project does not exist.',
          ),
        )
      : new Promise(() => undefined);
  }
  if (path.startsWith(`${PROJECT_PATH}/reports?`)) {
    return Promise.resolve({ items: reports, nextCursor: null });
  }
  return Promise.resolve(shown);
}

// The API as these screens reach it, for one workspace with one project.
async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  requests.push({ path, method, body: options.body });
  if (path.startsWith(`${BASE}?`)) {
    if (listRefused) throw listRefused;
    const items = deleted ? [] : [shown];
    return schema.parse({
      items,
      total: items.length,
      page: 1,
      pageSize: 10,
    });
  }
  if (path.startsWith(PROJECT_PATH)) {
    return schema.parse(await projectAnswer(path, method, options.body));
  }
  throw new Error(`Unexpected ${method} ${path}`);
}

let root: Root | undefined;
let container: HTMLElement;

async function render(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>{node}</TooltipProvider>
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
  await settle();
}

// Lets every pending answer and the renders it causes settle.
async function settle() {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
  }
}

function button(name: string) {
  return [...document.body.querySelectorAll('button')].find(
    (one) =>
      one.textContent.trim() === name ||
      one.getAttribute('aria-label') === name,
  );
}

async function click(name: string) {
  const found = button(name);
  if (!found) throw new Error(`No button named ${name}`);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settle();
}

async function openMenu(name: string) {
  const trigger = button(name);
  if (!trigger) throw new Error(`No menu named ${name}`);
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await Promise.resolve();
  });
  await settle();
}

async function chooseMenuItem(name: string) {
  const item = [...document.querySelectorAll('[role="menuitem"]')].find(
    (one) => one.textContent.trim() === name,
  );
  if (!(item instanceof HTMLElement)) throw new Error(`No item named ${name}`);
  await act(async () => {
    item.click();
    await Promise.resolve();
  });
  await settle();
}

async function openTab(name: string) {
  const found = [...document.body.querySelectorAll('[role="tab"]')].find(
    (tab) => tab.textContent.includes(name),
  );
  if (!(found instanceof HTMLElement)) throw new Error(`No tab named ${name}`);
  await act(async () => {
    found.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, button: 0 }),
    );
    await Promise.resolve();
  });
  await settle();
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  notifyManager.setScheduler(queueMicrotask);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  state.role = 'admin';
  state.domain = 'acme.test';
  state.push = () => undefined;
  shown = project();
  reports = [report];
  secrets = [];
  requests = [];
  placements = [];
  placementLimitReached = false;
  deleted = false;
  loseCreateAnswer = false;
  listRefused = undefined;
  secretsUnreadable = false;
  vi.mocked(toast.success).mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

it('shows a Member the projects and their reports, and no control that changes them', async () => {
  state.role = 'member';
  await render(<FeedbackScreen />);
  expect(container.textContent).toContain('Acme');
  expect(button(copy.add)).toBeUndefined();
  act(() => root?.unmount());

  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await openTab(copy.reports);
  expect(container.textContent).toContain(report.observation);
  for (const name of [copy.moreActions('Acme'), copy.pause, copy.newSecret]) {
    expect(button(name), name).toBeUndefined();
  }
  expect(container.textContent).not.toContain(copy.signed);
  expect(
    requests.some((request) => request.path.endsWith('/signing-secrets')),
  ).toBe(false);
});

it('shows a new signing secret once, and afterwards only its last characters', async () => {
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await openTab(copy.settings);
  expect(container.textContent).toContain(copy.noSecrets);

  await click(copy.newSecret);
  expect(document.body.textContent).toContain(SECRET);

  await click(copy.secretDone);
  expect(document.body.textContent).not.toContain(SECRET);
  expect(container.textContent).toContain(copy.secretHint('wxyz'));
  // Focus goes back to what opened the dialog, which Radix does on a timer.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.activeElement).toBe(button(copy.newSecret));
});

it('locks Create after a secret create whose answer was lost, until the unseen secret is revoked', async () => {
  loseCreateAnswer = 'committed';
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await openTab(copy.settings);
  await click(copy.newSecret);
  expect(container.textContent).toContain(copy.secretUnconfirmed);
  expect(button(copy.newSecret)?.disabled).toBe(true);
  expect(container.textContent).toContain(copy.secretHint('wxyz'));

  await click(copy.revokeLabel('wxyz'));
  await click(copy.confirmRevoke);
  expect(button(copy.newSecret)?.disabled).toBe(false);
});

it('unlocks Create once a list read after a create whose answer was lost shows no new secret', async () => {
  loseCreateAnswer = 'not committed';
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await openTab(copy.settings);
  // The read after the failure fails too: there is no list to check.
  secretsUnreadable = true;
  await click(copy.newSecret);
  expect(button(copy.newSecret)?.disabled).toBe(true);
  expect(button(copy.secretNoneListed)).toBeUndefined();

  secretsUnreadable = false;
  await click(apiCopy.retry);
  expect(container.textContent).toContain(copy.noSecrets);
  await click(copy.secretNoneListed);
  expect(container.textContent).not.toContain(copy.secretUnconfirmed);
  expect(button(copy.newSecret)?.disabled).toBe(false);
  expect(document.activeElement).toBe(button(copy.newSecret));
});

it('returns to the list after a delete, though the deleted project can no longer be read', async () => {
  const pushed: string[] = [];
  state.push = (to) => pushed.push(to);
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await openMenu(copy.moreActions('Acme'));
  await chooseMenuItem(copy.deleteProject);
  await click(copy.confirmDelete);
  expect(pushed).toEqual(['/organization/feedback']);
  expect(toast.success).toHaveBeenCalledWith(copy.deletedToast);
});

it("shows a refused read in the API's own words", async () => {
  listRefused = new ApiError(
    404,
    'NOT_FOUND',
    'There is nothing at this address. Check the method and the path.',
  );
  await render(<FeedbackScreen />);
  expect(container.textContent).toContain('There is nothing at this address.');
  expect(container.textContent).not.toContain(copy.unavailable);
});

it.each([
  ['acme.test', 'acme'],
  ['x.ai', ''],
])(
  'opens a new project with the workspace name, and the address %s makes',
  async (domain, slug) => {
    state.domain = domain;
    await render(<FeedbackScreen />);
    await click(copy.add);
    const field = (id: string) =>
      document.getElementById(id) as HTMLInputElement | null;
    expect(field('feedback-name')?.value).toBe('Acme Workspace');
    expect(field('feedback-slug')?.value).toBe(slug);
  },
);

it("tells the project's Admins that Agentrail suspended it", async () => {
  shown = project({ suspended: true });
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  expect(container.textContent).toContain(copy.suspendedTitle);
  expect(container.textContent).toContain(copy.suspended);
});

it("tells the project's team it reached its limit, how many reports were refused, and the limits", async () => {
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  expect(container.textContent).not.toContain(copy.limitTitle);
  act(() => root?.unmount());

  shown = project({
    refusals: { last7Days: 42, latestHour: '2026-10-02T10:00:00.000Z' },
  });
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  expect(container.textContent).toContain(copy.limitTitle);
  expect(container.textContent).toContain('42 reports were refused');
  expect(container.textContent).toContain('600 reports an hour');
});

it('labels what a report says about its sender as self-reported, apart from who Agentrail knows sent it', async () => {
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await openTab(copy.reports);
  expect(container.textContent).toContain(copy.provenanceLabel('customer'));

  await click(copy.details);
  const details = container.textContent;
  expect(details).toContain(`${copy.agent} (${copy.selfReported})`);
  expect(details).toContain('Claude Code');
  expect(details).toContain(`${copy.surfaceLabel} (${copy.selfReported})`);
});

it('labels a test report Test and leaves it out of the Reports count', async () => {
  reports = [
    {
      ...report,
      id: '77777777-7777-4777-8777-777777777777',
      observation: 'Test report from the Agentrail feedback kit.',
      test: true,
    },
    report,
  ];
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await openTab(copy.reports);
  const tab = [...document.body.querySelectorAll('[role="tab"]')].find(
    (found) => found.textContent.startsWith(copy.reports),
  );
  expect(tab?.textContent).toBe(`${copy.reports}1`);
  const badges = [...container.querySelectorAll('[data-slot="badge"]')].map(
    (badge) => badge.textContent,
  );
  expect(badges.filter((text) => text === copy.testBadge)).toHaveLength(1);
});

it('offers the hosted test only while the page has a form, and the kit prompt always', async () => {
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  const link = () =>
    [...container.querySelectorAll('a')].find((anchor) =>
      anchor.textContent.startsWith(copy.sendTestReport),
    );
  expect(link()?.getAttribute('href')).toBe(
    'https://feedback.test/p/acme?test=1',
  );
  // It opens a new tab, and says so to a screen reader.
  expect(link()?.getAttribute('target')).toBe('_blank');
  expect(link()?.textContent).toContain(copy.opensInNewTab);

  // A signed-only project's page never has a form; a paused or
  // suspended project's page shows its notice instead.
  for (const changed of [
    { signedOnly: true },
    { status: 'paused' as const },
    { suspended: true },
  ]) {
    act(() => root?.unmount());
    shown = project(changed);
    await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
    expect(link(), JSON.stringify(changed)).toBeUndefined();
    expect(container.textContent).toContain(copy.copyTestPrompt);
  }
});

it('shows what each placement brought, and the hint for one quiet for a week', async () => {
  placements = [
    {
      id: '55555555-5555-4555-8555-555555555555',
      label: 'docs',
      pageViews: 312,
      firstReportAt: '2026-09-21T10:00:00.000Z',
      quiet: false,
    },
    {
      id: '66666666-6666-4666-8666-666666666666',
      label: 'dead_end',
      pageViews: 0,
      firstReportAt: null,
      quiet: true,
    },
  ];
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  expect(container.textContent).toContain('312');
  expect(container.textContent).toContain(copy.placementReporting);
  const tip = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${aboutLabel(copy.placementQuiet)}"]`,
  );
  if (!tip) throw new Error('No quiet placement tip');
  await act(async () => {
    tip.focus();
    await Promise.resolve();
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
    copy.placementQuietHint,
  );
});

it("names one of the kits' labels in one click, and offers a Member no way to change placements", async () => {
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  await click('+ docs');
  expect(requests).toContainEqual({
    path: `${PROJECT_PATH}/placements`,
    method: 'POST',
    body: { label: 'docs' },
  });
  act(() => root?.unmount());

  state.role = 'member';
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  expect(button(copy.addPlacement)).toBeUndefined();
  expect(button('+ docs')).toBeUndefined();
  expect(button(copy.removeLabel('docs'))).toBeUndefined();
});

it("puts a refused label's reason on the field, in the API's words", async () => {
  placements = [
    {
      id: '55555555-5555-4555-8555-555555555555',
      label: 'pricing',
      pageViews: 0,
      firstReportAt: null,
      quiet: false,
    },
  ];
  await render(<FeedbackProjectScreen projectId={PROJECT_ID} />);
  const input = document.body.querySelector<HTMLInputElement>(
    `input[aria-label="${copy.placementLabel}"]`,
  );
  if (!input) throw new Error('No label field');
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(input, 'pricing');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  await click(copy.addPlacement);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(
    document.getElementById(input.getAttribute('aria-describedby') ?? '')
      ?.textContent,
  ).toContain('already has a placement with that label');

  // A later refusal of a one-click label is shown too, not hidden behind it.
  placementLimitReached = true;
  await click('+ docs');
  expect(container.textContent).toContain('already has 50 placements');
});
