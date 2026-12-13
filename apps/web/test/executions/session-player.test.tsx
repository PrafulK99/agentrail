// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  SimulationAttemptListResponse,
  SimulationJourneyStep,
  SimulationNetworkRow,
  SimulationRunHeader,
} from '@agentrail/contracts';
import { ExecutionScreen } from '../../features/executions/execution-screen';
// Loaded up front, so the tab's lazy Browser card resolves as the page settles.
import '../../features/executions/journey-browser-card';
import type { Journey } from '../../features/executions/journey-view';
import { button, click, prepareDom, render, settle } from '../support/render';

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
vi.mock('next/navigation', () => ({
  usePathname: () => `/executions/${RUN}`,
  // Opened from a Session replay row: the recorded attempt, on its journey.
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

let search: string;
const RUN = '11111111-1111-4111-8111-111111111111';
const usage = {
  tokensIn: '100',
  tokensOut: '20',
  cacheReadTokens: null,
  cacheWriteTokens: null,
  providerCalls: 2,
  cost: '0.01',
};
const attempt = (number: number, startedAt: string, endedAt: string) => ({
  attempt: number,
  startedAt,
  endedAt,
  ending: 'agent_failed' as const,
  cause: 'agent exited 1',
  repositoryCommit: null,
  usage,
  evidence: { complete: true, note: null },
  stages: [],
});

// Attempt 2 drove the browser and was recorded; attempt 3, the newer retry,
// failed before its browser started.
const header: SimulationRunHeader = {
  runId: RUN,
  promptText: 'Sign up for Mailer and send a test email',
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
    ending: 'agent_failed',
    cause: 'agent exited 1',
    endedAt: '2026-10-18T09:20:00.000Z',
    attempt: 3,
    startedAt: '2026-10-18T09:15:00.000Z',
    stages: [],
  },
  evidence: null,
  evaluation: { state: 'not_available', reason: 'Not evaluated' },
  usage,
  createdAt: '2026-10-18T08:59:00.000Z',
  testSide: null,
};
const attempts: SimulationAttemptListResponse = {
  attempts: [
    attempt(2, '2026-10-18T09:00:30.000Z', '2026-10-18T09:01:30.000Z'),
    attempt(3, '2026-10-18T09:15:00.000Z', '2026-10-18T09:20:00.000Z'),
  ],
};

const browse = (
  fields: Pick<SimulationJourneyStep, 'seq' | 'startSeconds' | 'input'> &
    Partial<SimulationJourneyStep>,
): SimulationJourneyStep => ({
  lastSeq: fields.seq,
  count: 1,
  action: 'browse',
  tool: 'browser',
  subject: fields.input,
  files: [],
  check: null,
  failed: false,
  surface: 'signup',
  web: null,
  network: [],
  ...fields,
});

// Opened the sign-up page, filled the form, and the submit failed.
let journey: Journey;
const recorded: Journey = {
  attempt: 2,
  steps: 3,
  seconds: 14,
  stages: [
    {
      stage: 'install',
      state: 'reached',
      seconds: 14,
      entries: [
        {
          after: null,
          startSeconds: 0,
          seconds: 14,
          steps: [
            browse({
              seq: 4,
              startSeconds: 0,
              input: 'https://example.com/signup',
            }),
            browse({ seq: 6, startSeconds: 12, input: 'Submit', failed: true }),
            browse({ seq: 8, startSeconds: 14, input: 'Read the error' }),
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
    inputs: [{ seconds: 3, kind: 'type', characters: 18 }],
  },
};

// The journey's first step, seq 4, was written at 09:01:00.
const exchange = (
  fields: Pick<
    Extract<SimulationNetworkRow, { type: 'exchange' }>,
    'seq' | 'startedAt' | 'method' | 'url'
  > &
    Partial<Extract<SimulationNetworkRow, { type: 'exchange' }>>,
): SimulationNetworkRow => ({
  at: fields.startedAt,
  phase: 'agent',
  type: 'exchange',
  status: 200,
  ms: 120,
  sent: 0,
  received: 512,
  decrypted: true,
  keyPlaced: false,
  ...fields,
});
const network = [
  exchange({
    seq: 1,
    startedAt: '2026-10-18T09:01:01.000Z',
    method: 'GET',
    url: 'https://example.com/signup',
  }),
  exchange({
    seq: 2,
    startedAt: '2026-10-18T09:01:12.000Z',
    method: 'POST',
    url: 'https://api.example.com/v1/signup',
    status: 500,
    ms: 300,
  }),
];

let requested: string[];

function api(path: string) {
  requested.push(path);
  const url = new URL(path, 'https://api.example.com');
  const route = url.pathname;
  if (route.endsWith(`/${RUN}`)) return Promise.resolve(header);
  if (route.endsWith('/attempts')) return Promise.resolve(attempts);
  if (route.endsWith('/journey')) return Promise.resolve(journey);
  if (route.endsWith('/browser-files')) {
    const file = url.searchParams.get('path');
    return file === 'video.mp4'
      ? Promise.resolve(new Blob(['video'], { type: 'video/mp4' }))
      : Promise.resolve(new Blob(['png']));
  }
  if (route.endsWith('/network'))
    return Promise.resolve({
      rows: network,
      total: network.length,
      nextSeq: null,
      recorded: 'Requests the agent made.',
      damagedLines: [],
    });
  if (route.endsWith('/logs'))
    return Promise.resolve({
      rows:
        url.searchParams.get('fromSeq') === '4'
          ? [
              {
                seq: 4,
                at: '2026-10-18T09:01:00.000Z',
                kind: 'browser',
                content: [],
              },
            ]
          : [],
      counts: { kinds: [], focus: 0, all: 0 },
      total: 0,
      nextSeq: null,
      damagedLines: [],
    });
  if (route.endsWith('/results'))
    return Promise.resolve({
      attempt: 2,
      judgingStatus: 'not_judged',
      runValidity: null,
      askType: 'job',
      recordObservability: 'complete',
      conclusion: null,
      consistencyFlags: [],
      state: 'not_judged',
      cause: null,
      recordComplete: true,
      sections: [],
    });
  if (route.endsWith('/diff')) return Promise.resolve({ files: [] });
  return Promise.reject(new Error(`unexpected ${path}`));
}

let unmount: () => void = () => undefined;
beforeEach(() => {
  journey = recorded;
  requested = [];
  search = 'tab=journey&attempt=2';
  prepareDom();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // jsdom shows no blob and draws no SVG images.
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) =>
    blob instanceof Blob && blob.type === 'video/mp4'
      ? 'blob:video'
      : 'blob:frame',
  );
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  vi.stubGlobal('SVGImageElement', class {});
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(
    () => undefined,
  );
});
afterEach(() => unmount());

// Fails if a read behind the player stops naming the attempt the link chose:
// the newer, unrecorded retry would take the player over.
it('plays the attempt the link names, never the newer retry', async () => {
  ({ unmount } = await render(<ExecutionScreen runId={RUN} />));
  await settle();

  const reads = (part: string) =>
    requested.filter((path) =>
      new URL(path, 'https://a.example.com').pathname.endsWith(part),
    );
  for (const part of ['/journey', '/network', '/logs', '/browser-files']) {
    expect(reads(part).length, part).toBeGreaterThan(0);
    for (const path of reads(part))
      expect(
        new URL(path, 'https://a.example.com').searchParams.get('attempt'),
        path,
      ).toBe('2');
  }
});

// Fails if a failed request gets no red mark, or its mark does not open
// Developer details on its row with the playhead moved to it.
it('opens Developer details on a failed request from its red mark', async () => {
  let container: HTMLElement;
  ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
  await settle();

  const details = button(container, 'Developer details2 requestserrors');
  expect(details.getAttribute('aria-expanded')).toBe('false');
  // Twelve seconds from the first step to the submit: the agent idles.
  expect(container.textContent).toContain('Agent is idle 12s');
  expect(container.textContent).toContain('Typed 18 characters');

  await click(
    button(
      container,
      'Failed request at 0:12: POST https://api.example.com/v1/signup',
    ),
  );
  await settle();

  expect(details.getAttribute('aria-expanded')).toBe('true');
  const current = container.querySelector('tr[aria-current="true"]');
  expect(current?.getAttribute('data-seq')).toBe('2');
  expect(current?.textContent).toContain('500');
  expect(container.textContent).toContain('0:12 / 0:14');
  // The submit step's own red mark is there too, beside the request's.
  expect(button(container, 'Failed step at 0:12: Opened Submit')).toBeTruthy();
});

// Fails if the player is collapsed behind a Watch/Hide replay toggle on
// ordinary execution Journey visits instead of being immediately visible.
it('shows the session replay player immediately on the execution Journey without a hide toggle', async () => {
  search = 'tab=journey';
  let container: HTMLElement;
  ({ container, unmount } = await render(<ExecutionScreen runId={RUN} />));
  await settle();

  expect(container.textContent).toContain('Flight path');
  expect(container.textContent).toContain('Moments');
  expect(container.textContent).toContain('Developer details');
  expect(container.textContent).not.toContain('Watch replay');
  expect(container.textContent).not.toContain('Hide replay');
});

// Fails if selecting a scene seeks only by time, or its chosen step loses
// the current-step marker.
it('selects the clicked scene and its first step when two scenes start together', async () => {
  journey = {
    ...recorded,
    steps: recorded.steps + 1,
    stages: recorded.stages.map((stage) => ({
      ...stage,
      entries: stage.entries.map((entry) => ({
        ...entry,
        steps: [
          ...entry.steps,
          browse({
            seq: 5,
            startSeconds: 0,
            action: 'message',
            input: 'Checking the form',
          }),
        ],
      })),
    })),
  };
  const rendered = await render(<ExecutionScreen runId={RUN} />);
  unmount = rendered.unmount;
  await settle();

  const moments = rendered.container.querySelector<HTMLElement>(
    'section[aria-labelledby="player-moments"]',
  );
  expect(moments).not.toBeNull();
  if (!moments) return;
  const scene = button(moments, '0:00 · example.com/signup');
  expect(scene.getAttribute('aria-current')).toBeNull();

  await click(scene);

  expect(scene.getAttribute('aria-current')).toBe('step');
  const child = button(moments, '0:00 · Opened example.com/signup');
  expect(child.getAttribute('aria-current')).toBe('step');
});

// Fails if a recording with no browser page navigations shows a blank video
// instead of TerminalScene by default, or stops letting Scene reveal video.
it('opens a recording with no page navigations on TerminalScene and reveals video with Scene', async () => {
  journey = {
    ...recorded,
    browser: { video: true, videoStartSeconds: 0, pages: [], inputs: [] },
  };
  const view = await render(<ExecutionScreen runId={RUN} />);
  unmount = view.unmount;
  await settle();

  expect(
    view.container.querySelector('[data-slot="transcript-window"]'),
  ).not.toBeNull();
  expect(view.container.textContent).not.toContain('Flight path');
  expect(
    [...view.container.querySelectorAll('p')].find((line) =>
      line.textContent.startsWith('Session replay'),
    )?.textContent,
  ).toBe('Session replay · 1m 0s');

  await click(button(view.container, 'Scene'));
  expect(view.container.querySelector('video')).not.toBeNull();
});

function offBrowserRecording(videoStartSeconds: number | null): Journey {
  return {
    ...recorded,
    steps: 1,
    stages: [
      {
        stage: 'install',
        state: 'reached',
        seconds: 14,
        entries: [
          {
            after: null,
            startSeconds: 0,
            seconds: 14,
            steps: [
              browse({
                seq: 4,
                startSeconds: 0,
                action: 'command',
                input: 'pwd',
              }),
            ],
          },
        ],
      },
    ],
    browser: {
      video: true,
      videoStartSeconds,
      pages:
        videoStartSeconds === null
          ? []
          : [
              {
                seconds: 0,
                url: 'https://example.com/signup',
                screenshot: null,
              },
            ],
      inputs: [],
    },
  };
}

// Fails if an off-browser step defaults to blank browser video instead of
// TerminalScene, or if toggling Scene stops switching to the synced video.
it('starts on TerminalScene for an off-browser step and switches to synced video with Scene', async () => {
  journey = offBrowserRecording(0);
  const view = await render(<ExecutionScreen runId={RUN} />);
  unmount = view.unmount;
  await settle();

  expect(
    view.container.querySelector('[data-slot="transcript-window"]'),
  ).not.toBeNull();

  await click(button(view.container, 'Scene'));
  expect(view.container.querySelector('video')?.getAttribute('src')).toBe(
    'blob:video',
  );
});

// Fails if an unsynced recording defaults to the browser at a terminal step.
it('starts on the terminal when the recording has no video start time', async () => {
  journey = offBrowserRecording(null);
  const view = await render(<ExecutionScreen runId={RUN} />);
  unmount = view.unmount;
  await settle();

  expect(
    view.container.querySelector('[data-slot="transcript-window"]')
      ?.textContent ?? '',
  ).toContain('Video not synced');
});

// Fails if a terminal-only run with browser: null stops rendering the
// interactive Session Replay player, fetches /browser-files, or shows Flight path.
it('renders the interactive TerminalScene replay player for runs with browser: null', async () => {
  journey = {
    ...recorded,
    steps: 1,
    stages: [
      {
        stage: 'install',
        state: 'reached',
        seconds: 14,
        entries: [
          {
            after: null,
            startSeconds: 0,
            seconds: 14,
            steps: [
              browse({
                seq: 4,
                startSeconds: 0,
                action: 'command',
                tool: 'bash',
                input: 'npm test',
                surface: 'computer',
              }),
            ],
          },
        ],
      },
    ],
    browser: null,
  };
  const view = await render(<ExecutionScreen runId={RUN} />);
  unmount = view.unmount;
  await settle();

  expect(view.container.textContent).toContain('Watch Claude Code do this run');
  expect(
    view.container.querySelector('[data-slot="transcript-window"]'),
  ).not.toBeNull();
  expect(view.container.textContent).toContain('Moments');
  expect(view.container.textContent).toContain('Developer details');
  expect(view.container.textContent).not.toContain('Flight path');
  expect(
    requested.filter((path) => path.includes('/browser-files')),
  ).toHaveLength(0);
});

// Fails if Journey omits the interactive Session Replay player when browser
// capture is unavailable/damaged even though terminal steps were recorded.
it('keeps the unavailable browser notice and still renders SessionPlayer when steps exist', async () => {
  journey = {
    ...recorded,
    steps: 1,
    stages: [
      {
        stage: 'install',
        state: 'reached',
        seconds: 14,
        entries: [
          {
            after: null,
            startSeconds: 0,
            seconds: 14,
            steps: [
              browse({
                seq: 4,
                startSeconds: 0,
                action: 'command',
                tool: 'bash',
                input: 'npm test',
                surface: 'computer',
              }),
            ],
          },
        ],
      },
    ],
    browser: { unavailable: 'Browser recording expired.' },
  };
  const view = await render(<ExecutionScreen runId={RUN} />);
  unmount = view.unmount;
  await settle();

  expect(view.container.textContent).toContain('Browser recording expired.');
  expect(
    view.container.querySelector('[data-slot="transcript-window"]'),
  ).not.toBeNull();
  expect(view.container.textContent).toContain('Moments');
  expect(view.container.textContent).toContain('Developer details');
  expect(
    requested.filter((path) => path.includes('/browser-files')),
  ).toHaveLength(0);
});
