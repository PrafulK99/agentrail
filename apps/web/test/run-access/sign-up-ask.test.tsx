// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccessReadResponse } from '@agentrail/contracts';
import type { Api } from '../../api/client';
import { ApiError } from '../../api/errors';
import {
  AccessCheckingProvider,
  useAccessChecking,
} from '../../features/run-access/access-checking';
import { SignUpAsk } from '../../features/run-access/sign-up-ask';
import { signUpAskCopy } from '../../features/run-access/copy';

/**
 * The sign-up ask for Patchy, whose beta waitlist refused our agent's
 * sign-up. The access read is mocked at the API; the address is the shape
 * AgentMail gives a workspace.
 */

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'patchy-priya' } }),
}));
const session = vi.hoisted((): { role: 'member' | 'admin' } => ({
  role: 'admin',
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'patchy' },
    workspace: { id: 'patchy-workspace', name: 'Patchy' },
    role: session.role,
  }),
}));
const api = vi.hoisted(() => vi.fn<Api>());
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock('@agentrail/ui/components/sonner', () => ({ toast }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));

const ADDRESS = 'agentrail+3f9c2a71d84e4b6f9a0c5e2d7b1f8a64@agentmail.to';
const SURFACE = {
  id: '0b6d2f4e-7c1a-4e5b-9d3f-2a8c6e1b4d70',
  kind: 'web_app' as const,
  name: 'Patchy Cloud',
  host: 'app.patchy.test',
};

function refused(
  overrides: Partial<AccessReadResponse> = {},
): AccessReadResponse {
  return {
    state: 'refused',
    reason: 'invite_or_waitlist',
    stoppedBy: "You're on the list.",
    surface: SURFACE,
    waysIn: ['share_login', 'invite_address'],
    inviteAddress: ADDRESS,
    showAsk: true,
    ...overrides,
  };
}

/** Patchy's Brand Vault after research dropped the refused surface. */
const EMPTY_VAULT = { versionId: null, entities: [] };

const quiet: AccessReadResponse = {
  state: 'still_trying',
  reason: null,
  stoppedBy: null,
  surface: null,
  waysIn: [],
  inviteAddress: null,
  showAsk: false,
};

let root: Root;
let container: HTMLDivElement;
let cache: QueryClient;
let reads: AccessReadResponse[];

async function flush(action: () => void = () => {}) {
  await act(async () => {
    action();
    await Promise.resolve();
  });
}

/** Answers each access read with the next queued read (the last repeats). */
function answer() {
  api.mockImplementation((path, schema, options) => {
    if (path.endsWith('/sign-up-ask/dismiss'))
      return Promise.resolve(schema.parse({ ...reads[0], showAsk: false }));
    if (path.endsWith('/access/getting-in') && options?.method === 'POST')
      return Promise.resolve(schema.parse({ state: 'still_trying' }));
    const next = reads.length > 1 ? reads.shift() : reads[0];
    return Promise.resolve(schema.parse(next));
  });
}

/** Shows whether the provider is checking, for the assertions to read. */
function Probe() {
  const { checking } = useAccessChecking();
  return <span data-checking={String(checking)} />;
}
const isChecking = () =>
  document.querySelector('[data-checking]')?.getAttribute('data-checking') ===
  'true';

async function render(...queued: AccessReadResponse[]) {
  reads = queued;
  answer();
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  notifyManager.setScheduler(queueMicrotask);
  container = document.createElement('div');
  document.body.append(container);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  await flush(() =>
    root.render(
      <QueryClientProvider client={cache}>
        <AccessCheckingProvider>
          <Probe />
          <SignUpAsk>
            <li>Setup</li>
          </SignUpAsk>
        </AccessCheckingProvider>
      </QueryClientProvider>,
    ),
  );
}

const ask = () => document.querySelector('[data-slot="popover-content"]');
const button = (text: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (one) => one.textContent === text,
  );

afterEach(() => {
  act(() => root.unmount());
  cache.clear();
  container.remove();
  api.mockReset();
  toast.success.mockReset();
  session.role = 'admin';
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

// Fails if someone lets a member's shell ask for the read: only an Admin
// may read it, and only an Admin can act on the ask.
it('never asks for the read for a member', async () => {
  session.role = 'member';
  await render(refused());
  await flush();
  expect(api).not.toHaveBeenCalled();
  expect(ask()).toBeNull();
  expect(container.querySelector('li')?.textContent).toBe('Setup');
});

// Fails if someone shows the ask without its rule: refused, not closed since
// (showAsk), and a reason the customer can act on.
it.each([
  ['refused and not closed', refused(), true],
  ['closed with no newer refusal', refused({ showAsk: false }), false],
  ['still trying', quiet, false],
  ['signed in', { ...quiet, state: 'signed_in' as const }, false],
  [
    'limited by the product',
    refused({ reason: 'rate_limited', waysIn: ['share_login'] }),
    false,
  ],
])('%s: shown is %s', async (_case, read, shown) => {
  await render(read);
  await vi.waitFor(() => expect(api).toHaveBeenCalled());
  await flush();
  expect(ask() !== null).toBe(shown);
});

// Fails if someone reads the ways in from the reason in the web instead of
// the read's waysIn, which is what the API decided.
it('offers the invitation from waysIn, not from the reason', async () => {
  await render(
    refused({
      reason: 'phone',
      waysIn: ['share_login'],
      inviteAddress: null,
    }),
  );
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  expect(ask()?.querySelector('h2')?.textContent).toBe(
    signUpAskCopy.title('Patchy'),
  );
  expect(ask()?.textContent).toContain(
    'Patchy asks for a phone number to create an account.',
  );
  expect(ask()?.textContent).not.toContain(ADDRESS);
  expect(button(signUpAskCopy.inviteSent)).toBeUndefined();
  expect(button(signUpAskCopy.addLogin)).toBeDefined();
});

// Fails if someone offers "Add a login" before research has written the
// surface: the sheet would have nothing to save against.
it('has no Add a login while the refused surface is unknown', async () => {
  await render(refused({ surface: null }));
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  expect(ask()?.textContent).toContain(ADDRESS);
  expect(button(signUpAskCopy.addLogin)).toBeUndefined();
  expect(button(signUpAskCopy.notNow)).toBeDefined();
});

// Fails if someone takes the refusal already showing as getting in's
// answer (it is unchanged until the new attempt ends), or turns off the
// query's structural sharing, which is how an unchanged answer is told apart.
it('checks after the invite until a new answer, then asks again with it', async () => {
  await render(
    refused(),
    refused(),
    refused(),
    quiet,
    refused({ reason: 'mail_not_arrived' }),
  );
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  await flush(() => button(signUpAskCopy.inviteSent)?.click());
  await vi.waitFor(() =>
    expect(ask()?.textContent).toBe(signUpAskCopy.checking),
  );
  // The same refusal comes back first: still checking.
  await act(() => cache.refetchQueries());
  expect(isChecking()).toBe(true);
  await act(() => cache.refetchQueries());
  expect(isChecking()).toBe(true);
  await act(() => cache.refetchQueries());
  await vi.waitFor(() => expect(isChecking()).toBe(false));
  expect(ask()?.textContent).toContain(
    "Patchy's confirmation email never reached us.",
  );
  expect(
    api.mock.calls.filter(([path]) => path.endsWith('/access/getting-in')),
  ).toHaveLength(1);
});

// Fails if someone waits to see still trying first: an attempt refused
// between two reads never shows it.
it('takes a new refusal as the answer even without still trying between', async () => {
  await render(
    refused(),
    refused(),
    refused({ reason: 'wrong_login', waysIn: ['share_login'] }),
  );
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  await flush(() => button(signUpAskCopy.inviteSent)?.click());
  await act(() => cache.refetchQueries());
  await vi.waitFor(() => expect(isChecking()).toBe(false));
  expect(ask()?.textContent).toContain(
    'The login you shared was not accepted.',
  );
  // A refused shared login has the same title as our own refused sign-up:
  // the read does not say which it was.
  expect(ask()?.querySelector('h2')?.textContent).toBe(
    signUpAskCopy.title('Patchy'),
  );
});

// Fails if someone drops the toast, or shows it again on a later read.
it('says once when our agent is in', async () => {
  await render(refused(), quiet, { ...quiet, state: 'signed_in' });
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  await flush(() => button(signUpAskCopy.inviteSent)?.click());
  await act(() => cache.refetchQueries());
  await act(() => cache.refetchQueries());
  await vi.waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      signUpAskCopy.signedIn('Patchy'),
    ),
  );
  await act(() => cache.refetchQueries());
  expect(toast.success).toHaveBeenCalledTimes(1);
  expect(ask()).toBeNull();
});

// Fails if someone closes the ask without telling the API, so it would be
// back on the next load, or swallows a failed close.
it('closes through the API, and shows a failed close', async () => {
  await render(refused());
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  await flush(() => button(signUpAskCopy.notNow)?.click());
  await vi.waitFor(() => expect(ask()).toBeNull());
  expect(
    api.mock.calls.some(([path]) => path.endsWith('/sign-up-ask/dismiss')),
  ).toBe(true);

  act(() => root.unmount());
  container.remove();
  await render(refused());
  api.mockImplementation((path, schema) =>
    path.endsWith('/sign-up-ask/dismiss')
      ? Promise.reject(
          new ApiError(
            503,
            'SERVICE_UNAVAILABLE',
            'The service is unavailable. Try again.',
          ),
        )
      : Promise.resolve(schema.parse(refused())),
  );
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  await flush(() => button(signUpAskCopy.notNow)?.click());
  await vi.waitFor(() =>
    expect(ask()?.textContent).toContain(
      'The service is unavailable. Try again.',
    ),
  );
});

// Fails if someone wires the Popover's own dismissal (onOpenChange) to the
// close: Escape pressed outside the ask (in the chat, say) would then close it
// for the workspace, though it appears without taking the keyboard.
it('ignores Escape pressed outside it', async () => {
  await render(refused());
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  const elsewhere = document.createElement('input');
  document.body.append(elsewhere);
  elsewhere.focus();
  await flush(() =>
    elsewhere.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(ask()).not.toBeNull();
  expect(
    api.mock.calls.some(([path]) => path.endsWith('/sign-up-ask/dismiss')),
  ).toBe(false);
  elsewhere.remove();
});

// Fails if the check cannot be put away: getting in may never answer (a send
// that failed), and the box would sit beside Setup until a reload.
it('lets the Admin put the check away without closing the ask', async () => {
  await render(refused(), refused());
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  await flush(() => button(signUpAskCopy.inviteSent)?.click());
  await vi.waitFor(() => expect(isChecking()).toBe(true));
  await flush(() =>
    ask()
      ?.querySelector<HTMLButtonElement>(
        `button[aria-label="${signUpAskCopy.close}"]`,
      )
      ?.click(),
  );
  expect(isChecking()).toBe(false);
  expect(
    api.mock.calls.some(([path]) => path.endsWith('/sign-up-ask/dismiss')),
  ).toBe(false);
});

// Fails if a failed access read during the check goes back to polling every
// five seconds, hidden tab included, for the life of the tab, while the ask
// spins with no error.
it('stops checking when the read fails, and shows the error with a retry', async () => {
  await render(refused(), refused());
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    await flush(() => button(signUpAskCopy.inviteSent)?.click());
    await vi.waitFor(() => expect(isChecking()).toBe(true));
    api.mockImplementation(() =>
      Promise.reject(
        new ApiError(
          403,
          'FORBIDDEN',
          'Only an Admin can see how our agent gets in.',
        ),
      ),
    );
    await act(() => cache.refetchQueries());
    await vi.waitFor(() =>
      expect(ask()?.textContent).toContain(
        'Only an Admin can see how our agent gets in.',
      ),
    );
    expect(ask()?.textContent).not.toContain(signUpAskCopy.checking);
    const reads = () =>
      api.mock.calls.filter(([path]) => path.endsWith('/access')).length;
    const before = reads();
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(reads()).toBe(before);
    expect(button('Try again')).toBeDefined();
  } finally {
    vi.useRealTimers();
  }
});

// Fails if the login sheet renders nothing when the refused surface is gone
// from the Brand Vault: the ask has stepped aside for the sheet, so nothing
// shows and nothing can be closed until a reload.
it('says the refused surface is gone, and closes back to the ask', async () => {
  await render(refused());
  api.mockImplementation((path, schema) => {
    if (path.includes('/test-credentials'))
      return Promise.resolve(schema.parse({ items: [], nextCursor: null }));
    if (path.endsWith('/brand-vault'))
      return Promise.resolve(schema.parse(EMPTY_VAULT));
    return Promise.resolve(schema.parse(refused()));
  });
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  await flush(() => button(signUpAskCopy.addLogin)?.click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(signUpAskCopy.surfaceGone),
  );
  expect(ask()).toBeNull();
  await flush(() =>
    Array.from(document.querySelectorAll('button'))
      .find(
        (one) =>
          one.textContent === signUpAskCopy.close &&
          one.closest('[data-slot="sheet-content"]') !== null,
      )
      ?.click(),
  );
  await vi.waitFor(() => expect(ask()).not.toBeNull());
  expect(document.body.textContent).not.toContain(signUpAskCopy.surfaceGone);
});
