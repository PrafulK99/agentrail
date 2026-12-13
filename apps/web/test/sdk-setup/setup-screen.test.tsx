// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type {
  SdkSetupAttemptView,
  SdkSetupGithub,
  SdkSetupLocalPlan,
  SdkSetupPlanView,
  SdkSetupRepositoryChoices,
  SdkSetupServiceView,
} from '@agentrail/contracts';
import { ApiError } from '../../api/errors';
import { integrationKeys } from '../../api/integrations/keys';
import { integrationsCopy } from '../../features/integrations/copy';
import {
  discoveryFailureCopy,
  sdkSetupCopy,
  serviceKindCopy,
} from '../../features/sdk-setup/copy';
import { SdkSetupScreen } from '../../features/sdk-setup/screen';
import { routes } from '../../lib/routes';

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
const signedIn = vi.hoisted((): { role: 'member' | 'admin' } => ({
  role: 'admin',
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace' },
    role: signedIn.role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

const SETUP = '/v1/workspaces/workspace/sdk-setup';
const PLAN_ID = '11111111-1111-4111-8111-111111111111';
const WEB_ROW = '22222222-2222-4222-8222-222222222222';
const API_ROW = '33333333-3333-4333-8333-333333333333';
const SERVICE_ID = '44444444-4444-4444-8444-444444444444';
const SETTINGS_URL =
  'https://github.com/organizations/example-org/settings/installations/1';

interface Request {
  path: string;
  method: string;
  body: unknown;
}
// Every request the page made, in order.
let requests: Request[] = [];
// What each route answers; a test replaces the ones it is about.
let answers: Record<string, () => unknown> = {};

const connected = (
  capabilities: Partial<
    Extract<SdkSetupGithub, { state: 'connected' }>['capabilities']
  > = {},
  paused = false,
): SdkSetupGithub => ({
  state: 'connected',
  paused,
  settingsUrl: SETTINGS_URL,
  capabilities: {
    readCode: true,
    openPullRequests: true,
    readDeployments: true,
    ...capabilities,
  },
});

const choice = (
  githubRepositoryId: string,
  fullName: string,
  suggestedReason: string | null,
): SdkSetupRepositoryChoices['repositories'][number] => ({
  githubRepositoryId,
  fullName,
  private: false,
  pushedAt: '2026-11-28T10:00:00Z',
  inPlan: false,
  suggested: suggestedReason !== null,
  suggestedReason,
});

const choices: SdkSetupRepositoryChoices = {
  repositories: [
    choice('101', 'example-org/web', 'TypeScript, pushed 1 day ago'),
    choice('102', 'example-org/notes', null),
    choice('103', 'example-org/api', 'TypeScript, pushed 2 days ago'),
  ],
};

type PlanRepository = SdkSetupPlanView['repositories'][number];

function planWith(repositories: PlanRepository[]): SdkSetupPlanView {
  return {
    id: PLAN_ID,
    repositories,
    sources: [],
    contracts: [],
    mergeOrder: { kind: 'ordered', repositories: [] },
    orderSteps: [],
    deployNotes: [],
    warnings: [],
    cloudAttemptsLeftToday: 20,
  };
}

const scanned = (
  status: PlanRepository['discovery']['status'],
  failure: PlanRepository['discovery']['failure'] = null,
) => ({ status, failure, scannedAt: '2026-11-29T10:00:00Z' });

const repositoryInPlan = (
  id: string,
  githubRepositoryId: string,
  fullName: string,
  discovery = scanned('discovered'),
  services: SdkSetupServiceView[] = [],
): PlanRepository => ({
  id,
  githubRepositoryId,
  fullName,
  defaultBranch: 'main',
  discovery,
  unsupportedManifests: [],
  services,
  latestAttempt: null,
});

const webInPlan = (discovery = scanned('discovered')) =>
  repositoryInPlan(WEB_ROW, '101', 'example-org/web', discovery);

const apiServer: SdkSetupServiceView = {
  id: SERVICE_ID,
  appPath: '.',
  kind: 'server',
  runtime: 'javascript',
  framework: 'Fastify',
  manifestPath: 'package.json',
  existingSdk: null,
  selected: true,
  serviceName: 'api',
  hosts: ['api.example.com'],
  hostsFrom: 'brand_vault',
  planned: {
    sdk: 'agentrail-node',
    sdkVersion: '0.5.1',
    guideUrl: null,
    nameOption: 'serviceName',
    hosts: ['api.example.com'],
    firstParty: [],
    sessionCookieDomain: null,
    source: { kind: 'create', sourceKind: 'node' },
  },
};

function defaultAnswers(): Record<string, () => unknown> {
  return {
    [`GET ${SETUP}/availability`]: () => ({ available: true }),
    [`GET ${SETUP}/github`]: () => connected(),
    [`GET ${SETUP}/repositories`]: () => choices,
    [`GET ${SETUP}/plan`]: () => ({ plan: null }),
  };
}

// Answers as the transport does: parsed by the request's schema, or refused.
async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const method = init?.method ?? 'GET';
  requests.push({ path, method, body: init?.body });
  const answer = answers[`${method} ${path}`];
  if (!answer) throw new Error(`Unexpected request ${method} ${path}`);
  return schema.parse(await answer());
}

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

async function mount(
  role: 'member' | 'admin' = 'admin',
  prepare?: (client: QueryClient) => Promise<void>,
) {
  signedIn.role = role;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await prepare?.(queryClient);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <SdkSetupScreen />
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
}

const checkbox = (name: string) =>
  container.querySelector<HTMLButtonElement>(
    `button[role="checkbox"][aria-label="${sdkSetupCopy.repositories.choose(name)}"]`,
  );
const tickOf = (name: string) =>
  checkbox(name)?.getAttribute('aria-checked') ?? null;

const buttonNamed = (text: string) =>
  [...container.querySelectorAll('button')].find(
    (button) =>
      button.textContent === text || button.getAttribute('aria-label') === text,
  );

const posts = () =>
  requests
    .filter((request) => request.method === 'POST')
    .map((request) => request.body);

async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error('Nothing to click');
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

// Types into a field React reads through its own value tracker: the
// prototype's setter, called on the input, gets past the tracker.
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, 'value', value, input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  requests = [];
  replace.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('availability', () => {
  // Fails if someone reads a failed availability check as "not available":
  // an API-only rollback would send every Admin to Settings with no word.
  it('a failed availability check says so and stays on the page', async () => {
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/availability`]: () => {
        throw new ApiError(0, 'network', 'unreachable');
      },
    };
    await mount();
    await vi.waitFor(() =>
      expect(container.textContent).toContain(sdkSetupCopy.availabilityFailed),
    );
    expect(replace).not.toHaveBeenCalled();
  });

  // Fails if someone shows the page to an organization setup is not on for:
  // the allowlist would show it to everyone.
  it('goes on to Settings · Journeys when setup is not available', async () => {
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/availability`]: () => ({ available: false }),
    };
    await mount();
    await vi.waitFor(() =>
      expect(replace).toHaveBeenCalledWith(routes.sources),
    );
    expect(requests.map((request) => request.path)).toEqual([
      `${SETUP}/availability`,
    ]);
  });

  // Fails if someone drops the role check: a Member would be shown Admin
  // controls whose every read the API refuses.
  it('a Member sees that an Admin sets up the SDK, and nothing is read for them', async () => {
    answers = defaultAnswers();
    await mount('member');
    await vi.waitFor(() =>
      expect(container.textContent).toContain(sdkSetupCopy.memberNotice),
    );
    expect(requests.map((request) => request.path)).toEqual([
      `${SETUP}/availability`,
    ]);
  });
});

describe('GitHub', () => {
  // Fails if someone asks for the connect link without `returnTo`: the Admin
  // would come back to Integrations instead of this page.
  it('Connect GitHub asks to come back to this page', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/github`]: () => ({ state: 'not_connected' }),
      'POST /v1/workspaces/workspace/integrations/github/connect-link': () => ({
        url: 'https://github.com/apps/agentrail/installations/new',
      }),
    };
    await mount();
    await vi.waitFor(() =>
      expect(buttonNamed(sdkSetupCopy.github.connect)).toBeDefined(),
    );
    await click(buttonNamed(sdkSetupCopy.github.connect));
    await vi.waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        'https://github.com/apps/agentrail/installations/new',
      ),
    );
    expect(posts()).toEqual([{ returnTo: '/journeys/setup' }]);
  });

  // Fails if someone takes the callback notice off this page: a GitHub user
  // who asked an owner to approve the install comes back here and would be
  // told nothing.
  it('shows that a GitHub owner must approve, when the callback says so', async () => {
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/github`]: () => ({ state: 'not_connected' }),
    };
    await mount('admin', async (client) => {
      await client
        .getMutationCache()
        .build(client, {
          mutationKey: integrationKeys.callbacks({
            userId: 'user',
            orgId: 'org',
            workspaceId: 'workspace',
          }),
          gcTime: Infinity,
          mutationFn: () =>
            Promise.resolve({
              result: 'awaiting_owner_approval',
              provider: 'github',
              returnTo: '/journeys/setup',
            }),
        })
        .execute({
          provider: 'github',
          callback: { code: 'code', state: 'state' },
        });
    });
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        integrationsCopy.awaitingOwnerTitle,
      ),
    );
  });

  // Each fails if someone drops the capability check its row names.
  it.each([
    {
      name: 'paused: nothing can be chosen or scanned, and the list is not read',
      github: connected({}, true),
      notice: sdkSetupCopy.github.paused,
      absent: [sdkSetupCopy.github.readOnly],
      links: 0,
      picker: false,
      scanDisabled: true,
    },
    {
      name: 'read-only: Cloud is not offered, and an owner can approve write',
      github: connected({ openPullRequests: false }),
      notice: sdkSetupCopy.github.readOnly,
      absent: [sdkSetupCopy.github.cloud, sdkSetupCopy.github.noReadCode],
      links: 1,
      picker: true,
      scanDisabled: false,
    },
    {
      name: 'no code read: nothing can be chosen or scanned, and no read-only promise',
      github: connected({ readCode: false, openPullRequests: false }),
      notice: sdkSetupCopy.github.noReadCode,
      absent: [sdkSetupCopy.github.readOnly, sdkSetupCopy.github.cloud],
      links: 1,
      picker: true,
      scanDisabled: true,
    },
  ])('$name', async (row) => {
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/github`]: () => row.github,
      [`GET ${SETUP}/plan`]: () => ({ plan: planWith([webInPlan()]) }),
    };
    await mount();
    const scan = () =>
      buttonNamed(sdkSetupCopy.review.scanRepository('example-org/web'));
    await vi.waitFor(() => expect(scan()).toBeDefined());
    expect(container.textContent).toContain(row.notice);
    for (const text of row.absent)
      expect(container.textContent).not.toContain(text);
    expect(
      container.querySelectorAll(`a[href="${SETTINGS_URL}"]`),
    ).toHaveLength(row.links);
    expect(scan()?.disabled).toBe(row.scanDisabled);
    if (row.picker) {
      await vi.waitFor(() =>
        expect(checkbox('example-org/web')).not.toBeNull(),
      );
      expect(checkbox('example-org/web')?.disabled).toBe(row.scanDisabled);
    } else {
      expect(checkbox('example-org/web')).toBeNull();
      expect(requests.map((request) => request.path)).not.toContain(
        `${SETUP}/repositories`,
      );
    }
  });
});

describe('choosing repositories', () => {
  // Fails if someone starts the ticks from the plan alone: on a first visit
  // nothing would be ticked and the suggestions would only be words.
  it('ticks the suggested repositories, says why, and adds those ticked', async () => {
    answers = {
      ...defaultAnswers(),
      [`POST ${SETUP}/plan/repositories`]: () =>
        planWith([webInPlan(scanned('pending'))]),
    };
    await mount();
    await vi.waitFor(() => expect(checkbox('example-org/web')).not.toBeNull());
    expect(tickOf('example-org/web')).toBe('true');
    expect(tickOf('example-org/notes')).toBe('false');
    expect(container.textContent).toContain('TypeScript, pushed 1 day ago');
    // Untick one suggestion before sending.
    await click(checkbox('example-org/api'));
    await click(buttonNamed(sdkSetupCopy.repositories.start(1)));
    await vi.waitFor(() =>
      expect(posts()).toEqual([{ githubRepositoryId: '101' }]),
    );
  });

  // Fails if someone sends the whole proposal at once, or carries on past a
  // refusal: repositories after it would be added behind the Admin's back,
  // and the one refused would not be named.
  it('sends the edited proposal in turn and stops at the first refusal', async () => {
    let added = 0;
    answers = {
      ...defaultAnswers(),
      [`POST ${SETUP}/plan/repositories`]: () => {
        added += 1;
        if (added === 2)
          throw new ApiError(409, 'CONFLICT', 'The plan is full.');
        return planWith([webInPlan(scanned('pending'))]);
      },
    };
    await mount();
    await vi.waitFor(() => expect(checkbox('example-org/web')).not.toBeNull());
    // Tick one the scan did not suggest.
    await click(checkbox('example-org/notes'));
    await click(buttonNamed(sdkSetupCopy.repositories.start(3)));
    await vi.waitFor(() =>
      expect(container.textContent).toContain('The plan is full.'),
    );
    expect(posts()).toEqual([
      { githubRepositoryId: '101' },
      { githubRepositoryId: '102' },
    ]);
    expect(container.textContent).toContain(
      sdkSetupCopy.repositories.notAdded('example-org/notes'),
    );
  });

  // Fails if someone brings the proposal back whenever the plan is empty:
  // unticking the last repository would tick it, and every suggestion, again.
  it('unticking the last repository leaves nothing ticked', async () => {
    let plan = planWith([webInPlan()]);
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/plan`]: () => ({ plan }),
      [`DELETE ${SETUP}/plans/${PLAN_ID}/repositories/${WEB_ROW}`]: () => {
        plan = planWith([]);
        return plan;
      },
    };
    await mount();
    await vi.waitFor(() => expect(tickOf('example-org/web')).toBe('true'));
    await click(checkbox('example-org/web'));
    await vi.waitFor(() => expect(tickOf('example-org/web')).toBe('false'));
    expect(tickOf('example-org/api')).toBe('false');
    expect(container.textContent).not.toContain(
      sdkSetupCopy.repositories.start(2),
    );
  });

  // Fails if someone puts the page's own words over the refusal, or drops it:
  // the Admin would not learn the repository is being set up right now.
  it('an untick refused while a run is live shows why, and the next write clears it', async () => {
    const live =
      'This repository is being set up. Remove it once its run has ended.';
    let plan = planWith([webInPlan()]);
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/plan`]: () => ({ plan }),
      [`DELETE ${SETUP}/plans/${PLAN_ID}/repositories/${WEB_ROW}`]: () => {
        throw new ApiError(409, 'CONFLICT', live);
      },
      [`POST ${SETUP}/plan/repositories`]: () => {
        plan = planWith([
          webInPlan(),
          repositoryInPlan(API_ROW, '103', 'example-org/api'),
        ]);
        return plan;
      },
    };
    await mount();
    await vi.waitFor(() => expect(tickOf('example-org/web')).toBe('true'));
    await click(checkbox('example-org/web'));
    await vi.waitFor(() => expect(container.textContent).toContain(live));
    expect(tickOf('example-org/web')).toBe('true');
    expect(container.textContent).toContain(
      sdkSetupCopy.repositories.notRemoved('example-org/web'),
    );
    await click(checkbox('example-org/api'));
    await vi.waitFor(() => expect(tickOf('example-org/api')).toBe('true'));
    expect(container.textContent).not.toContain(live);
  });
});

describe('review', () => {
  // Fails if someone drops the ending's sentence: the Admin would see that a
  // scan failed but not why, nor what to do.
  it('a failed scan says why in words', async () => {
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/plan`]: () => ({
        plan: planWith([webInPlan(scanned('failed', 'repository_too_large'))]),
      }),
    };
    await mount();
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        discoveryFailureCopy.repository_too_large,
      ),
    );
  });

  // Fails if someone stops polling a scan still running, or never stops: the
  // page would sit on "Scanning" or read the plan every five seconds forever.
  it('reads the plan again while a scan runs, and stops once it settles or the page closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/plan`]: () => {
        reads += 1;
        return {
          plan: planWith([
            webInPlan(scanned(reads < 3 ? 'running' : 'discovered')),
          ]),
        };
      },
    };
    await mount();
    await vi.waitFor(() => expect(reads).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await vi.waitFor(() => expect(reads).toBe(2));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await vi.waitFor(() => expect(reads).toBe(3));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(reads).toBe(3);

    act(() => root.unmount());
    reads = 0;
    answers[`GET ${SETUP}/plan`] = () => {
      reads += 1;
      return { plan: planWith([webInPlan(scanned('running'))]) };
    };
    await mount();
    await vi.waitFor(() => expect(reads).toBe(1));
    act(() => root.unmount());
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(reads).toBe(1);
  });

  // Fails if someone sends every field on save: hosts the Admin left alone
  // would become theirs and stop being proposed by the next scan.
  it('a renamed service sends its name alone', async () => {
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/plan`]: () => ({
        plan: planWith([
          repositoryInPlan(
            API_ROW,
            '103',
            'example-org/api',
            scanned('discovered'),
            [apiServer],
          ),
        ]),
      }),
      [`PATCH ${SETUP}/plans/${PLAN_ID}/services/${SERVICE_ID}`]: () =>
        planWith([
          repositoryInPlan(
            API_ROW,
            '103',
            'example-org/api',
            scanned('discovered'),
            [{ ...apiServer, serviceName: 'public-api' }],
          ),
        ]),
    };
    await mount();
    const name = () =>
      [...container.querySelectorAll<HTMLInputElement>('input')].find(
        (input) => input.value === 'api',
      );
    await vi.waitFor(() => expect(name()).toBeDefined());
    const field = name();
    if (!field) throw new Error('No service name field');
    await type(field, 'public-api');
    await click(buttonNamed(sdkSetupCopy.review.save));
    await vi.waitFor(() =>
      expect(
        requests.find((request) => request.method === 'PATCH')?.body,
      ).toEqual({ serviceName: 'public-api' }),
    );
  });

  // Fails if someone labels a service's tick by its name alone: a Next.js
  // app's browser, edge and server share one name and could not be told apart.
  it("names each service's tick by its kind and folder", async () => {
    answers = {
      ...defaultAnswers(),
      [`GET ${SETUP}/plan`]: () => ({
        plan: planWith([
          repositoryInPlan(
            API_ROW,
            '103',
            'example-org/api',
            scanned('discovered'),
            [{ ...apiServer, appPath: 'apps/api' }],
          ),
        ]),
      }),
    };
    await mount();
    const label = sdkSetupCopy.review.selectService(
      'api',
      serviceKindCopy.server,
      'apps/api',
    );
    await vi.waitFor(() =>
      expect(
        container.querySelector(`button[aria-label="${label}"]`),
      ).not.toBeNull(),
    );
    expect(label).toContain('apps/api');
  });
});

const ATTEMPT_ID = '55555555-5555-4555-8555-555555555555';
const PR_URL = 'https://github.com/example-org/api/pull/42';
const START = `POST ${SETUP}/attempts`;
const LOCAL_PLAN = `${SETUP}/plans/${PLAN_ID}/repositories/${API_ROW}/local-plan`;

const attempt = (
  status: SdkSetupAttemptView['status'],
  fields: Partial<SdkSetupAttemptView> = {},
): SdkSetupAttemptView => ({
  id: ATTEMPT_ID,
  attemptNumber: 2,
  mode: 'cloud',
  status,
  failure: null,
  failureSentence: null,
  pullRequest: null,
  ...fields,
});

const apiInPlan = (latestAttempt: SdkSetupAttemptView | null = null) => ({
  ...repositoryInPlan(
    API_ROW,
    '103',
    'example-org/api',
    scanned('discovered'),
    [apiServer],
  ),
  latestAttempt,
});

const runnableWeb = () => ({ ...webInPlan(), services: [apiServer] });

const repo = (name = 'api') =>
  container.querySelector(`section[aria-label="example-org/${name}"]`);
const repoButton = (label: string, name = 'api') =>
  [...(repo(name)?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent === label,
  );

function showPlan(plan: SdkSetupPlanView) {
  answers = {
    ...defaultAnswers(),
    [`GET ${SETUP}/plan`]: () => ({ plan }),
  };
}

describe('starting setup', () => {
  // Fails if the batch includes repositories with an open PR or retry sends
  // the same list as the batch.
  it('batches eligible new PRs and retries an open PR by repository', async () => {
    const open = apiInPlan(
      attempt('pr_opened', {
        pullRequest: { state: 'open', number: 42, url: PR_URL },
      }),
    );
    const notes = {
      ...repositoryInPlan(
        '66666666-6666-4666-8666-666666666666',
        '102',
        'example-org/notes',
        scanned('discovered'),
        [apiServer],
      ),
      latestAttempt: attempt('queued', { mode: 'local' }),
    };
    const unscanned = {
      ...repositoryInPlan(
        '77777777-7777-4777-8777-777777777777',
        '104',
        'example-org/other',
        scanned('pending'),
        [apiServer],
      ),
    };
    let plan = planWith([runnableWeb(), open, notes, unscanned]);
    showPlan(plan);
    answers[`GET ${SETUP}/plan`] = () => ({ plan });
    answers[START] = () => {
      plan = planWith([
        { ...runnableWeb(), latestAttempt: attempt('queued') },
        open,
        { ...notes, latestAttempt: attempt('queued') },
        unscanned,
      ]);
      return plan;
    };
    await mount();
    await vi.waitFor(() =>
      expect(buttonNamed('Open pull requests')?.disabled).toBe(false),
    );
    expect(container.textContent).toContain(
      'Only repositories you start in Cloud are cloned and read by an AI model.',
    );
    await click(buttonNamed('Open pull requests'));
    await vi.waitFor(() =>
      expect(repo('web')?.textContent).toContain('Waiting for a runner'),
    );
    await vi.waitFor(() =>
      expect(repoButton('Run again')?.disabled).toBe(false),
    );
    await click(repoButton('Run again'));
    await vi.waitFor(() =>
      expect(posts()).toEqual([
        { planRepositoryIds: [WEB_ROW, notes.id], mode: 'cloud' },
        { planRepositoryIds: [API_ROW], mode: 'cloud' },
      ]),
    );
  });

  // Fails if the batch ignores the quota or a daily limit from a competing
  // start is replaced with a generic error.
  it('shows the daily quota, blocks oversized batches, and displays the API refusal', async () => {
    let plan = {
      ...planWith([runnableWeb(), apiInPlan()]),
      cloudAttemptsLeftToday: 1,
    };
    showPlan(plan);
    answers[`GET ${SETUP}/plan`] = () => ({ plan });
    const refusal =
      'The daily Cloud limit has been reached. Try again after 00:00 UTC.';
    answers[START] = () => {
      plan = { ...plan, cloudAttemptsLeftToday: 0 };
      throw new ApiError(429, 'SDK_SETUP_DAILY_LIMIT_REACHED', refusal);
    };
    await mount();
    await vi.waitFor(() =>
      expect(buttonNamed('Open pull requests')?.disabled).toBe(true),
    );
    expect(container.textContent).toContain('1 Cloud run left today');
    expect(container.textContent).toContain('Start repositories individually');
    await click(repoButton('Open pull request'));
    await vi.waitFor(() => expect(repo()?.textContent).toContain(refusal));
    await vi.waitFor(() =>
      expect(container.textContent).toContain('0 Cloud runs left today'),
    );
    expect(repoButton('Open pull request')).toBeUndefined();
  });

  // Fails if Cloud is offered without write access or local start uses the
  // Cloud route body and skips the instructions fetch.
  it('starts the Local Runner on a read-only installation and tracks the reported PR', async () => {
    const queued = attempt('queued', { mode: 'local' });
    const instructions = 'Install the SDK and save the setup report.';
    const localPlan: SdkSetupLocalPlan = {
      attemptId: queued.id,
      attemptNumber: queued.attemptNumber,
      snapshot: {
        planId: PLAN_ID,
        planRepositoryId: API_ROW,
        githubRepositoryId: '103',
        fullName: 'example-org/api',
        defaultBranch: 'main',
        discoveredCommit: 'a'.repeat(40),
        instructionPackVersion: '1',
        services: [
          {
            appPath: '.',
            kind: 'server',
            framework: 'Fastify',
            manifestPath: 'package.json',
            sdk: 'agentrail-node',
            sdkVersion: '0.5.1',
            existingSdkRange: null,
            serviceName: 'api',
            hosts: ['api.example.com'],
            firstParty: [],
            sessionCookieDomain: null,
            source: { id: null, kind: 'node', variables: [], publicKey: null },
          },
        ],
        contracts: [],
        mergeOrder: [],
        siblingRepositories: [],
      },
      instructionPackVersion: '1',
      instructions,
      reportPath: '.agentrail/setup-report.json',
    };
    let plan = { ...planWith([apiInPlan()]), cloudAttemptsLeftToday: 0 };
    showPlan(plan);
    answers[`GET ${SETUP}/github`] = () =>
      connected({ openPullRequests: false });
    answers[`GET ${SETUP}/plan`] = () => ({ plan });
    answers[START] = () => {
      plan = { ...plan, repositories: [apiInPlan(queued)] };
      return plan;
    };
    answers[`GET ${LOCAL_PLAN}`] = () => localPlan;
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, { clipboard: { value: { writeText } } }),
    );
    await mount();
    await vi.waitFor(() => expect(repoButton('Run locally')).toBeDefined());
    expect(buttonNamed('Open pull requests')).toBeUndefined();
    expect(repoButton('Open pull request')).toBeUndefined();
    await click(repoButton('Run locally'));
    const sheet = () => document.querySelector('[role="dialog"]');
    await vi.waitFor(() =>
      expect(sheet()?.textContent).toContain(instructions),
    );
    expect(posts()).toEqual([{ planRepositoryIds: [API_ROW], mode: 'local' }]);
    const apply = `agentrail setup apply --plan ${PLAN_ID} --repo example-org/api`;
    expect(sheet()?.textContent).toContain('agentrail login');
    expect(sheet()?.textContent).toContain(apply);
    expect(sheet()?.textContent).toContain('.agentrail/setup-report.json');
    for (const [label, value] of [
      ['Copy sign-in command', 'agentrail login'],
      ['Copy apply command', apply],
      ['Copy instructions', instructions],
    ]) {
      await click(
        sheet()?.querySelector<HTMLButtonElement>(
          `button[aria-label="${label}"]`,
        ),
      );
      expect(writeText).toHaveBeenLastCalledWith(value);
    }
    expect(requests).toContainEqual({
      method: 'GET',
      path: LOCAL_PLAN,
      body: undefined,
    });
    await click(
      sheet()?.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]'),
    );
    await vi.waitFor(() => expect(sheet()).toBeNull());
    await click(repoButton('View local command'));
    await vi.waitFor(() => expect(sheet()?.textContent).toContain(apply));
    expect(posts()).toHaveLength(1);
    plan = {
      ...plan,
      repositories: [
        apiInPlan(
          attempt('reported', {
            mode: 'local',
            pullRequest: { state: 'open', number: 42, url: PR_URL },
          }),
        ),
      ],
    };
    await act(() => queryClient.invalidateQueries());
    await vi.waitFor(() => expect(repo()?.textContent).toContain('Reported'));
    expect(repo()?.querySelector(`a[href="${PR_URL}"]`)?.textContent).toBe(
      '#42',
    );
  });

  // Fails if a GitHub write refusal leaves the capability cache stale or
  // only exposes a retry in Cloud.
  it('refreshes GitHub capability and offers a local fallback after write access is refused', async () => {
    showPlan(planWith([apiInPlan()]));
    let reads = 0;
    answers[`GET ${SETUP}/github`] = () =>
      connected({ openPullRequests: ++reads === 1 });
    const refusal = 'An owner must approve write access for Cloud setup.';
    answers[START] = () => {
      if (posts().length === 1)
        throw new ApiError(403, 'SDK_SETUP_WRITE_ACCESS_MISSING', refusal);
      const plan = planWith([apiInPlan(attempt('queued', { mode: 'local' }))]);
      answers[`GET ${SETUP}/plan`] = () => ({ plan });
      return plan;
    };
    answers[`GET ${LOCAL_PLAN}`] = () => {
      throw new ApiError(
        409,
        'CONFLICT',
        'The frozen instructions could not be read.',
      );
    };
    await mount();
    await vi.waitFor(() =>
      expect(repoButton('Open pull request')).toBeDefined(),
    );
    await click(repoButton('Open pull request'));
    await vi.waitFor(() => expect(repo()?.textContent).toContain(refusal));
    await vi.waitFor(() => expect(reads).toBe(2));
    expect(repoButton('Open pull request')).toBeUndefined();
    expect(repo()?.querySelector(`a[href="${SETTINGS_URL}"]`)).not.toBeNull();
    await click(repoButton('Run locally'));
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        'The frozen instructions could not be read.',
      ),
    );
    expect(posts()).toEqual([
      { planRepositoryIds: [API_ROW], mode: 'cloud' },
      { planRepositoryIds: [API_ROW], mode: 'local' },
    ]);
  });

  // Fails if a merged PR is treated as runnable, or it locks a sibling too.
  it('locks a merged repository and lets a sibling start independently', async () => {
    showPlan(
      planWith([
        runnableWeb(),
        apiInPlan(
          attempt('pr_updated', {
            pullRequest: { state: 'merged', number: 42, url: PR_URL },
          }),
        ),
      ]),
    );
    await mount();
    await vi.waitFor(() =>
      expect(repo()?.textContent).toContain(
        'This pull request was merged. Setup cannot run again for this repository.',
      ),
    );
    expect(repoButton('Run again')).toBeUndefined();
    expect(repoButton('Run locally')).toBeUndefined();
    expect(repoButton('Open pull request', 'web')?.disabled).toBe(false);
  });

  // Fails if the backend's sentence is replaced or the local action is only
  // shown outside the failure alert.
  it('shows the failure sentence with local recovery in the alert', async () => {
    const failureSentence =
      'GitHub withdrew write access before the pull request opened.';
    showPlan(
      planWith([
        apiInPlan(
          attempt('failed', {
            failure: 'write_access_missing',
            failureSentence,
          }),
        ),
      ]),
    );
    answers[START] = () => {
      const plan = planWith([apiInPlan(attempt('queued', { mode: 'local' }))]);
      answers[`GET ${SETUP}/plan`] = () => ({ plan });
      return plan;
    };
    answers[`GET ${LOCAL_PLAN}`] = () => {
      throw new ApiError(409, 'CONFLICT', 'Instructions unavailable.');
    };
    await mount();
    const alert = () => repo()?.querySelector('[role="alert"]');
    await vi.waitFor(() =>
      expect(alert()?.textContent).toContain(failureSentence),
    );
    await click(alert()?.querySelector<HTMLButtonElement>('button'));
    await vi.waitFor(() =>
      expect(posts()).toEqual([
        { planRepositoryIds: [API_ROW], mode: 'local' },
      ]),
    );
  });

  // Fails if live Cloud runs can be unticked or scanned again.
  it('locks repository selection and scan only for the live Cloud run', async () => {
    showPlan(planWith([runnableWeb(), apiInPlan(attempt('running'))]));
    await mount();
    await vi.waitFor(() =>
      expect(checkbox('example-org/api')?.disabled).toBe(true),
    );
    expect(checkbox('example-org/web')?.disabled).toBe(false);
    expect(
      buttonNamed(sdkSetupCopy.review.scanRepository('example-org/api'))
        ?.disabled,
    ).toBe(true);
  });
});

describe('attempt and service status', () => {
  const states = [
    ['queued', 'Waiting for a runner', 'Waiting', null],
    ['running', 'Running', 'Running', null],
    ['publishing', 'Opening pull request', 'Opening pull request', null],
    ['pr_opened', 'Pull request opened', 'In pull request', 'open'],
    ['pr_updated', 'Pull request updated', 'Merged', 'merged'],
    ['pr_opened', 'Pull request opened', 'In pull request', 'closed'],
    ['no_changes', 'No changes needed', 'No changes needed', null],
    ['failed', 'Failed', 'Failed', null],
    ['superseded', 'Superseded', 'Ready', null],
  ] as const;

  // Each case fails if its attempt or service label is omitted or if the
  // tracked PR state is flattened to Open.
  it.each(states)(
    'renders %s status (%s / %s / %s)',
    async (status, attemptLabel, serviceLabel, prState) => {
      showPlan(
        planWith([
          apiInPlan(
            attempt(status, {
              pullRequest: prState
                ? { state: prState, number: 42, url: PR_URL }
                : null,
            }),
          ),
        ]),
      );
      await mount();
      await vi.waitFor(() =>
        expect(repo()?.textContent).toContain('Attempt #2 · Cloud'),
      );
      const pills = [
        ...(repo()?.querySelectorAll('[data-slot="status-pill"]') ?? []),
      ].map((pill) => pill.textContent);
      expect(pills).toContain(attemptLabel);
      expect(
        repo()?.querySelector('li [data-slot="status-pill"]')?.textContent,
      ).toBe(serviceLabel);
      if (prState) {
        const link = repo()?.querySelector(`a[href="${PR_URL}"]`);
        expect(link?.textContent).toBe('#42');
        expect(link?.getAttribute('target')).toBe('_blank');
        expect(link?.getAttribute('rel')).toBe('noreferrer');
        expect(pills).toContain(
          prState.charAt(0).toUpperCase() + prState.slice(1),
        );
      }
    },
  );

  // Fails if attempt state overrides an unselected or guide-only service.
  it('keeps unselected and guide-only services distinct during a run', async () => {
    const repository = apiInPlan(attempt('queued'));
    repository.services = [
      { ...apiServer, selected: false },
      {
        ...apiServer,
        id: WEB_ROW,
        planned: apiServer.planned && {
          ...apiServer.planned,
          guideUrl: 'https://example.com/install',
        },
      },
    ];
    showPlan(planWith([repository]));
    await mount();
    await vi.waitFor(() =>
      expect(
        [
          ...(repo()?.querySelectorAll('li [data-slot="status-pill"]') ?? []),
        ].map((pill) => pill.textContent),
      ).toEqual(['Not selected', 'Install guide']),
    );
  });
});

describe('attempt polling', () => {
  // Each case fails if its live status or the local mode is dropped from
  // polling, or polling continues once the attempt is terminal.
  it.each([
    ['queued', 'local'],
    ['queued', 'cloud'],
    ['running', 'cloud'],
    ['publishing', 'cloud'],
  ] as const)(
    'polls a %s %s attempt until it becomes terminal',
    async (status, mode) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let reads = 0;
      showPlan(planWith([]));
      answers[`GET ${SETUP}/plan`] = () => ({
        plan: planWith([
          apiInPlan(attempt(++reads === 1 ? status : 'no_changes', { mode })),
        ]),
      });
      await mount();
      await vi.waitFor(() => expect(reads).toBe(1));
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(reads).toBe(2);
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(reads).toBe(2);
    },
  );

  // Each case fails if the refusal guard drops that status and a stale
  // active attempt keeps polling despite the refusal.
  it.each([401, 403, 404])(
    'stops polling an active attempt after HTTP %s',
    async (status) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let reads = 0;
      showPlan(planWith([]));
      answers[`GET ${SETUP}/plan`] = () => {
        if (++reads > 1)
          throw new ApiError(status, 'REFUSED', 'Setup is unavailable.');
        return { plan: planWith([apiInPlan(attempt('running'))]) };
      };
      await mount();
      await vi.waitFor(() => expect(reads).toBe(1));
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(reads).toBe(2);
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(reads).toBe(2);
    },
  );
});
