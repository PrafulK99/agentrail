// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  SimulationAttemptListResponse,
  SimulationRunHeader,
} from '@agentrail/contracts';
import { ApiError } from '../../api/errors';
import type { Journey } from '../../features/executions/journey-view';
import { ReplayDetailScreen } from '../../features/session-replay/replay-detail-screen';
import { button, click, prepareDom, render, settle } from '../support/render';

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace' },
    role: 'member',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({
  toast: { success: toastSuccess, error: toastError },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => `/session-replay/${RUN}`,
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const RUN = '11111111-1111-4111-8111-111111111111';
let search = '';
let requested: string[] = [];
let currentHeader: SimulationRunHeader;
let attemptsResponse: () => Promise<SimulationAttemptListResponse>;
let headerFailure: ApiError | null = null;

const baseHeader: SimulationRunHeader = {
  runId: RUN,
  promptText: 'Sign up and start a first test',
  agent: 'claude-code',
  agentImageDigest: 'sha256:0',
  agentReportedVersion: null,
  agentModelId: '22222222-2222-4222-8222-222222222222',
  scenarioId: null,
  provider: 'anthropic',
  model: 'claude-sonnet-4.5',
  repository: null,
  timeBudgetSeconds: 1800,
  execution: {
    state: 'ended',
    ending: 'finished',
    cause: null,
    endedAt: '2026-10-18T09:00:46.000Z',
    attempt: 1,
    startedAt: '2026-10-18T09:00:00.000Z',
    stages: [],
  },
  evidence: null,
  evaluation: { state: 'not_available', reason: 'Not evaluated' },
  usage: {
    tokensIn: '100',
    tokensOut: '20',
    cacheReadTokens: null,
    cacheWriteTokens: null,
    providerCalls: 2,
    cost: '0.01',
  },
  createdAt: '2026-10-18T08:59:00.000Z',
  testSide: null,
};

const baseAttempts: SimulationAttemptListResponse = {
  attempts: [
    {
      attempt: 1,
      startedAt: '2026-10-18T09:00:00.000Z',
      endedAt: '2026-10-18T09:00:46.000Z',
      ending: 'finished',
      cause: null,
      repositoryCommit: null,
      usage: baseHeader.usage,
      evidence: { complete: true, note: null },
      stages: [],
    },
  ],
};

const journey: Journey = {
  attempt: 1,
  steps: 1,
  seconds: 46,
  stages: [
    {
      stage: 'install',
      state: 'reached',
      seconds: 46,
      entries: [
        {
          after: null,
          startSeconds: 0,
          seconds: 46,
          steps: [
            {
              seq: 4,
              lastSeq: 4,
              count: 1,
              startSeconds: 0,
              action: 'browse',
              tool: 'browser',
              input: 'https://example.com/signup',
              subject: 'https://example.com/signup',
              files: [],
              check: null,
              failed: false,
              surface: 'signup',
              web: null,
              network: [],
            },
          ],
        },
      ],
    },
  ],
  networkRecorded: 'Requests the agent made.',
  damagedLines: [],
  browser: {
    video: false,
    videoStartSeconds: null,
    pages: [{ seconds: 0, url: 'https://example.com/signup', screenshot: 1 }],
    inputs: [],
  },
};

function api(path: string) {
  requested.push(path);
  const url = new URL(path, 'https://api.example.com');
  if (url.pathname.endsWith(`/${RUN}`)) {
    if (headerFailure) return Promise.reject(headerFailure);
    return Promise.resolve(currentHeader);
  }
  if (url.pathname.endsWith('/attempts')) return attemptsResponse();
  if (url.pathname.endsWith('/journey')) return Promise.resolve(journey);
  if (url.pathname.endsWith('/browser-files'))
    return Promise.resolve(new Blob(['png']));
  if (url.pathname.endsWith('/network'))
    return Promise.resolve({
      rows: [],
      total: 0,
      nextSeq: null,
      recorded: 'Requests the agent made.',
      damagedLines: [],
    });
  if (url.pathname.endsWith('/logs'))
    return Promise.resolve({
      rows: [
        {
          seq: 4,
          at: '2026-10-18T09:00:00.000Z',
          kind: 'browser',
          content: [],
        },
      ],
      counts: { kinds: [], focus: 0, all: 0 },
      total: 1,
      nextSeq: null,
      damagedLines: [],
    });
  return Promise.reject(new Error(`unexpected ${path}`));
}

let unmount: () => void = () => undefined;

beforeEach(() => {
  search = '';
  requested = [];
  currentHeader = baseHeader;
  attemptsResponse = () => Promise.resolve(baseAttempts);
  headerFailure = null;
  toastSuccess.mockReset();
  toastError.mockReset();
  prepareDom();
  window.history.replaceState(null, '', `/session-replay/${RUN}`);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  vi.stubGlobal('SVGImageElement', class {});
});

afterEach(() => unmount());

// Fails if the dedicated /session-replay/[runId] page drops its All recordings
// back link, Open journey link, Share clipboard action, or direct SessionPlayer.
it('renders the dedicated session replay page with header actions and inline player', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });

  let container: HTMLElement;
  ({ container, unmount } = await render(<ReplayDetailScreen runId={RUN} />));
  await settle();

  expect(button(container, 'All recordings').getAttribute('href')).toBe(
    '/session-replay',
  );
  expect(container.querySelector('h1')?.textContent).toBe(
    'Sign up and start a first test',
  );
  expect(container.textContent).toContain('Finished');
  expect(container.textContent).toContain('Claude Code');
  expect(container.textContent).toContain('claude-sonnet-4.5');
  expect(container.textContent).toContain('0:46');
  expect(button(container, 'Open journey').getAttribute('href')).toBe(
    `/executions/${RUN}?tab=journey`,
  );
  expect(container.textContent).toContain('Moments');
  expect(container.textContent).toContain('Developer details');
  expect(container.textContent).not.toContain('Hide replay');

  await click(button(container, 'Share'));
  await settle();
  expect(writeText).toHaveBeenCalledWith(window.location.href);
  expect(toastSuccess).toHaveBeenCalledWith('Recording link copied.');
});

// Fails if Open journey strips an explicit ?attempt= param when it currently
// matches header.execution.attempt (allowing a later retry to hijack the link).
it('preserves an explicit attempt query param on Open journey even when it matches the latest attempt', async () => {
  search = 'attempt=1';
  let container: HTMLElement;
  ({ container, unmount } = await render(<ReplayDetailScreen runId={RUN} />));
  await settle();

  expect(button(container, 'Open journey').getAttribute('href')).toBe(
    `/executions/${RUN}?tab=journey&attempt=1`,
  );
});

// Fails if a pinned historical attempt leaks the newer current attempt's status
// or start time when the attempts request fails, or hides the metadata failure.
it('does not show the current attempt status or time for a pinned historical attempt when attempts fail', async () => {
  search = 'attempt=2';
  currentHeader = {
    ...baseHeader,
    execution: {
      ...baseHeader.execution,
      attempt: 3,
      ending: 'agent_failed',
      startedAt: '2026-10-19T12:00:00.000Z',
    },
  };
  attemptsResponse = () =>
    Promise.reject(new ApiError(503, 'unavailable', 'Attempts down.'));

  let container: HTMLElement;
  ({ container, unmount } = await render(<ReplayDetailScreen runId={RUN} />));
  await settle();

  expect(container.textContent).not.toContain('Failed');
  expect(container.querySelector('time')).toBeNull();
  expect(container.textContent).toContain(
    'Attempt details could not be loaded.',
  );
  expect(button(container, 'Try again')).toBeTruthy();
  expect(button(container, 'Open journey').getAttribute('href')).toBe(
    `/executions/${RUN}?tab=journey&attempt=2`,
  );
});

// Fails if Share throws or offers no selectable URL fallback when clipboard
// access is unavailable or denied.
it('exposes a selectable recording link fallback when clipboard access is unavailable', async () => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: undefined,
  });

  let container: HTMLElement;
  ({ container, unmount } = await render(<ReplayDetailScreen runId={RUN} />));
  await settle();

  await click(button(container, 'Share'));
  await settle();

  expect(toastError).toHaveBeenCalledWith('Could not copy the recording link.');
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Recording link"]',
  );
  expect(input?.readOnly).toBe(true);
  expect(input?.value).toBe(window.location.href);
});

// Fails if All recordings disappears on header error or an out-of-range attempt
// param is forwarded to the API.
it('keeps All recordings visible on error and ignores out-of-range attempt params', async () => {
  search = 'attempt=99999999999999';
  headerFailure = new ApiError(404, 'not_found', 'Recording not found.');
  let container: HTMLElement;
  ({ container, unmount } = await render(<ReplayDetailScreen runId={RUN} />));
  await settle();

  expect(button(container, 'All recordings').getAttribute('href')).toBe(
    '/session-replay',
  );
  expect(container.textContent).toContain('Recording not found.');
  unmount();

  headerFailure = null;
  requested = [];
  ({ container, unmount } = await render(<ReplayDetailScreen runId={RUN} />));
  await settle();

  const journeyRequest = requested.find((path) => path.includes('/journey'));
  expect(journeyRequest).toContain('attempt=1');
  expect(journeyRequest).not.toContain('99999999999999');
});
