// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { useCredentialWrites } from '../../api/run-access/mutations';
import { CredentialSheet } from '../../features/run-access/credential-sheet';
import { RunAccessScreen } from '../../features/run-access/screen';
import { runAccessCopy } from '../../features/run-access/copy';
import type {
  AccessReadResponse,
  BrandEntityKind,
  BrandVaultResponse,
  TestCredential,
} from '@agentrail/contracts';
import type { Api } from '../../api/client';
import { ApiError } from '../../api/errors';
import { runAccessKeys } from '../../api/run-access/keys';

vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'acme-admin' } }),
}));
const session = vi.hoisted((): { role: 'member' | 'admin' } => ({
  role: 'member',
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'acme' },
    workspace: { id: 'acme-workspace', name: 'Acme' },
    role: session.role,
  }),
}));
const accessState = vi.hoisted(() => ({
  data: undefined as AccessReadResponse | undefined,
  checking: false,
  startChecking: vi.fn(),
}));
vi.mock('../../features/run-access/access-checking', () => ({
  useAccessChecking: () => ({
    access: { data: accessState.data, error: null, refetch: vi.fn() },
    checking: accessState.checking,
    startChecking: accessState.startChecking,
  }),
}));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
const api = vi.hoisted(() => vi.fn<Api>());
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
let root: Root;
let container: HTMLDivElement;
let cache: QueryClient;
async function flush(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
  });
}
async function render(screen: React.ReactNode) {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no layout; the tooltips only need to be able to ask.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  notifyManager.setScheduler(queueMicrotask);
  container = document.createElement('div');
  document.body.append(container);
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  await flush(() =>
    root.render(
      <QueryClientProvider client={cache}>
        <TooltipProvider>{screen}</TooltipProvider>
      </QueryClientProvider>,
    ),
  );
}
afterEach(() => {
  act(() => root.unmount());
  cache.clear();
  container.remove();
  api.mockReset();
  session.role = 'member';
  accessState.data = undefined;
  accessState.checking = false;
  accessState.startChecking.mockReset();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

// Fails if someone mounts the Admin credential queries for Members.
it('Acme Member receives the permission explanation without requesting credentials', async () => {
  await render(<RunAccessScreen />);
  expect(container.textContent).toContain(runAccessCopy.permission);
  expect(api.mock.calls).toHaveLength(0);
});

function Probe() {
  const write = useCredentialWrites();
  return (
    <>
      <button
        onClick={() =>
          write.save(
            'acme-api',
            { kind: 'api_key', secret: 'synthetic-test-secret' },
            () => {},
          )
        }
      >
        Save
      </button>
      <span>{write.locked('acme-api') ? 'Locked' : 'Ready'}</span>
    </>
  );
}

// Fails if someone passes the credential as mutation variables, stops retaining
// uncertain metadata, or unlocks a lost-response replacement on remount.
it('secret is absent from retained mutation state while pending and after an uncertain write; remount preserves the lock', async () => {
  let rejectWrite: (error: Error) => void = () => {
    throw new Error('request not started');
  };
  api.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        rejectWrite = reject;
      }),
  );
  await render(<Probe />);
  await flush(() => container.querySelector('button')?.click());
  await vi.waitFor(() => expect(container.textContent).toContain('Locked'));
  expect(api.mock.calls[0]?.[2]?.body).toEqual({
    kind: 'api_key',
    secret: 'synthetic-test-secret',
  });
  expect(
    JSON.stringify(
      cache
        .getMutationCache()
        .getAll()
        .map((item) => item.state),
    ),
  ).not.toContain('synthetic-test-secret');
  await flush(() =>
    rejectWrite(new ApiError(0, 'API_REQUEST_FAILED', 'No confirmed answer.')),
  );
  await vi.waitFor(() =>
    expect(cache.getMutationCache().getAll()[0]?.state.status).toBe('error'),
  );
  await flush(() =>
    root.render(
      <QueryClientProvider client={cache}>
        <Probe key="remounted" />
      </QueryClientProvider>,
    ),
  );
  expect(container.textContent).toContain('Locked');
  expect(
    JSON.stringify(
      cache
        .getMutationCache()
        .getAll()
        .map((item) => item.state),
    ),
  ).not.toContain('synthetic-test-secret');
  expect(api.mock.calls).toHaveLength(1);
});

// Fails if the submit handler stops clearing the password input, or the sheet
// replaces a backend refusal with generic app copy.
it('submission clears the Acme API secret and shows the API refusal in its own words', async () => {
  api.mockRejectedValue(
    new ApiError(
      403,
      'FORBIDDEN',
      'Only an organization Admin can change test credentials.',
    ),
  );
  await render(
    <CredentialSheet
      surface={{
        id: 'acme-api',
        name: 'Acme API',
        kind: 'api',
        host: null,
        address: null,
      }}
      credential={undefined}
      onClose={() => {}}
      restoreFocus={() => {}}
    />,
  );
  const input = document.getElementById('credential-secret');
  if (!(input instanceof HTMLInputElement))
    throw new Error('Secret input missing');
  await flush(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    );
    if (!descriptor?.set) throw new Error('Native input setter missing');
    descriptor.set.call(input, 'synthetic-form-secret');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush(() =>
    input
      .closest('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  await vi.waitFor(() => expect(api.mock.calls).toHaveLength(1));
  expect(input.value).toBe('');
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      'Only an organization Admin can change test credentials.',
    ),
  );
});

const apiId = '11111111-1111-4111-8111-111111111111';
const webId = '22222222-2222-4222-8222-222222222222';
const docsId = '33333333-3333-4333-8333-333333333333';
const websiteId = '44444444-4444-4444-8444-444444444444';
const companyId = '55555555-5555-4555-8555-555555555555';
function entity(
  id: string,
  kind: BrandEntityKind,
  name: string,
): BrandVaultResponse['entities'][number] {
  return {
    id,
    kind,
    domain: null,
    facts: [
      {
        id,
        entityId: id,
        attribute: 'name',
        value: { text: name },
        linkedEntityId: null,
      },
    ],
  };
}

// Fails if unsupported unsaved targets get Add access, or filtering them hides
// an existing unsupported credential and prevents its removal.
it('Acme offers API and web-app targets while preserving unsupported stored metadata and removal', async () => {
  session.role = 'admin';
  let stored: TestCredential[] = [
    {
      surfaceEntityId: docsId,
      kind: 'login',
      login: 'acme-docs-test',
      signInUrl: 'https://docs.acme.test/login',
      agentrailAccount: false,
    },
    {
      surfaceEntityId: companyId,
      kind: 'api_key',
      login: null,
      signInUrl: null,
      agentrailAccount: false,
    },
  ];
  const vault: BrandVaultResponse = {
    versionId: null,
    entities: [
      entity(apiId, 'api', 'Acme API'),
      entity(webId, 'web_app', 'Acme Web app'),
      entity(docsId, 'docs', 'Acme docs'),
      entity(websiteId, 'website', 'Acme website'),
      entity(companyId, 'company', 'Acme company'),
    ],
  };
  api.mockImplementation((path, schema, options) => {
    if (options?.method === 'DELETE') {
      stored = stored.filter((item) => item.surfaceEntityId !== docsId);
      return Promise.resolve(schema.parse({ deletedSurfaceEntityId: docsId }));
    }
    return Promise.resolve(
      schema.parse(
        path.endsWith('/brand-vault')
          ? vault
          : { items: stored, nextCursor: null },
      ),
    );
  });
  await render(<RunAccessScreen />);
  await vi.waitFor(() => expect(container.textContent).toContain('Acme API'));
  const rows = Array.from(
    container.querySelectorAll<HTMLTableRowElement>('tbody tr'),
  );
  expect(rows.map((row) => row.textContent)).toHaveLength(4);
  expect(container.textContent).not.toContain('Acme website');
  expect(
    rows
      .filter(
        (row) => row.querySelector('button')?.textContent === runAccessCopy.add,
      )
      .map((row) => row.cells[0]?.textContent),
  ).toEqual([
    expect.stringContaining('Acme API'),
    expect.stringContaining('Acme Web app'),
  ]);
  expect(rows.map((row) => row.cells[1]?.textContent)).toEqual([
    runAccessCopy.noCredential,
    runAccessCopy.noCredential,
    runAccessCopy.doesNotMatch,
    runAccessCopy.doesNotMatch,
  ]);
  const docsRow = rows.find((row) => row.textContent.includes('Acme docs'));
  await flush(() => docsRow?.querySelector('button')?.click());
  expect(document.querySelector('form')).toBeNull();
  expect(document.body.textContent).toContain('acme-docs-test');
  expect(document.body.textContent).toContain('https://docs.acme.test/login');
  const remove = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent === runAccessCopy.remove,
  );
  expect(remove).toBeDefined();
  await flush(() => remove?.click());
  await flush(() =>
    Array.from(document.querySelectorAll('button'))
      .filter((button) => button.textContent === runAccessCopy.remove)
      .at(-1)
      ?.click(),
  );
  await vi.waitFor(() =>
    expect(container.textContent).not.toContain('Acme docs'),
  );
  expect(
    api.mock.calls.some(
      ([path, , options]) =>
        path.endsWith(docsId) && options?.method === 'DELETE',
    ),
  ).toBe(true);
});

// Fails if a lost permission or missing resource leaves cached account details
// or a credential editor visible, or if a temporary failure clears them.
it.each([
  ['list', 403],
  ['surfaces', 403],
  ['list', 404],
  ['surfaces', 404],
] as const)(
  'retains Acme cached access through 503, then hides it after %s returns %s',
  async (read, status) => {
    session.role = 'admin';
    const stored: TestCredential = {
      surfaceEntityId: webId,
      kind: 'login',
      login: 'acme-restricted-account',
      signInUrl: 'https://app.acme.test/login',
      agentrailAccount: false,
    };
    api.mockImplementation((path, schema) =>
      Promise.resolve(
        schema.parse(
          path.endsWith('/brand-vault')
            ? {
                versionId: null,
                entities: [entity(webId, 'web_app', 'Acme private console')],
              }
            : { items: [stored], nextCursor: null },
        ),
      ),
    );
    await render(<RunAccessScreen />);
    await vi.waitFor(() =>
      expect(container.textContent).toContain('acme-restricted-account'),
    );
    await flush(() =>
      container.querySelector<HTMLButtonElement>('tbody button')?.click(),
    );
    const login = document.getElementById('credential-login');
    if (!(login instanceof HTMLInputElement))
      throw new Error('Credential editor must be open');
    expect(login.value).toBe('acme-restricted-account');
    const queryKey = runAccessKeys[read]({
      userId: 'acme-admin',
      orgId: 'acme',
      workspaceId: 'acme-workspace',
    });
    api.mockRejectedValue(
      new ApiError(503, 'UNAVAILABLE', 'Access is temporarily unavailable.'),
    );
    await act(async () => {
      await cache.refetchQueries({ queryKey, exact: true });
    });
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        'Access is temporarily unavailable.',
      ),
    );
    expect(container.textContent).toContain('Acme private console');
    expect(container.textContent).toContain('acme-restricted-account');
    expect(document.getElementById('credential-login')).toBe(login);
    expect(container.querySelector('tbody button')?.textContent).toBe(
      runAccessCopy.replace,
    );
    api.mockRejectedValue(
      new ApiError(
        status,
        status === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
        'Access is no longer available to this account.',
      ),
    );
    await act(async () => {
      await cache.refetchQueries({ queryKey, exact: true });
    });
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        'Access is no longer available to this account.',
      ),
    );
    expect(document.body.textContent).not.toContain('Acme private console');
    expect(document.body.textContent).not.toContain('acme-restricted-account');
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();
    expect(container.querySelector('tbody')).toBeNull();
  },
);

async function fill(id: string, value: string) {
  const input = document.getElementById(id);
  if (!(input instanceof HTMLInputElement))
    throw new Error(`Missing input ${id}`);
  await flush(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    );
    if (!descriptor?.set) throw new Error('Native input setter missing');
    descriptor.set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// Fails if a kind picker can replace an API key with a login, or a web app's
// initial form/save still writes an API key that signInOf cannot consume.
it.each(['api', 'web_app'] as const)(
  'Acme %s replacement uses only the credential kind its assignment consumes',
  async (kind) => {
    const stored: TestCredential =
      kind === 'api'
        ? {
            surfaceEntityId: apiId,
            kind: 'login',
            login: 'old-acme-user',
            signInUrl: 'https://acme.test/old-login',
            agentrailAccount: false,
          }
        : {
            surfaceEntityId: webId,
            kind: 'api_key',
            login: null,
            signInUrl: null,
            agentrailAccount: false,
          };
    api.mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'Test refusal.'));
    await render(
      <CredentialSheet
        surface={{
          id: stored.surfaceEntityId,
          name: 'Acme target',
          kind,
          host: null,
          address: null,
        }}
        credential={stored}
        onClose={() => {}}
        restoreFocus={() => {}}
      />,
    );
    expect(document.querySelector('[role="combobox"]')).toBeNull();
    expect(document.getElementById('credential-login') !== null).toBe(
      kind === 'web_app',
    );
    if (kind === 'web_app') {
      await fill('credential-login', 'acme-test-user');
      await fill('credential-url', 'https://app.acme.test/login');
    }
    await fill('credential-secret', 'synthetic-matching-secret');
    await flush(() =>
      document
        .querySelector('form')
        ?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
    );
    await vi.waitFor(() => expect(api.mock.calls).toHaveLength(1));
    expect(api.mock.calls[0]?.[2]?.body).toEqual(
      kind === 'api'
        ? { kind: 'api_key', secret: 'synthetic-matching-secret' }
        : {
            kind: 'login',
            login: 'acme-test-user',
            secret: 'synthetic-matching-secret',
            signInUrl: 'https://app.acme.test/login',
          },
    );
  },
);

// Fails if MCP servers stop being offered, or offered only one kind, or the
// login's sign-in URL stops starting at the server's own address.
it('Acme offers its MCP server a login or a key, the login starting at the server', async () => {
  session.role = 'admin';
  const mcpId = '66666666-6666-4666-8666-666666666666';
  const server = entity(mcpId, 'mcp_server', 'Acme MCP');
  const vault: BrandVaultResponse = {
    versionId: null,
    entities: [
      {
        ...server,
        facts: [
          ...server.facts,
          {
            id: '77777777-7777-4777-8777-777777777777',
            entityId: mcpId,
            attribute: 'transport',
            value: {
              kind: 'remote',
              transport: 'streamable_http',
              url: 'https://mcp.acme.test/mcp',
            },
            linkedEntityId: null,
          },
        ],
      },
    ],
  };
  api.mockImplementation((path, schema) =>
    Promise.resolve(
      schema.parse(
        path.endsWith('/brand-vault') ? vault : { items: [], nextCursor: null },
      ),
    ),
  );
  await render(<RunAccessScreen />);
  await vi.waitFor(() => expect(container.textContent).toContain('Acme MCP'));
  expect(container.textContent).toContain(runAccessCopy.loginOrKey);
  const row = container.querySelector('tbody tr');
  expect(row?.querySelector('button')?.textContent).toBe(runAccessCopy.add);
  await flush(() => row?.querySelector('button')?.click());
  const choices = Array.from(
    document.querySelectorAll('[data-slot="segmented-control-item"]'),
  ).map((item) => item.textContent);
  expect(choices).toEqual([runAccessCopy.login, runAccessCopy.apiKey]);
  expect(
    document.querySelector<HTMLInputElement>('#credential-url')?.value,
  ).toBe('https://mcp.acme.test/mcp');
});

const patchyAddress = 'agentrail+3f9c2a71d84e4b6f9a0c5e2d7b1f8a64@agentmail.to';

// Fails if someone marks every saved login as ours, or none: the mark tells
// an Admin which account our agent made itself.
it('marks only the login our agent made', async () => {
  session.role = 'admin';
  const vault: BrandVaultResponse = {
    versionId: null,
    entities: [
      entity(webId, 'web_app', 'Acme Web app'),
      entity(docsId, 'docs', 'Acme docs'),
    ],
  };
  const stored: TestCredential[] = [
    {
      surfaceEntityId: webId,
      kind: 'login',
      login: patchyAddress,
      signInUrl: 'https://app.acme.test/login',
      agentrailAccount: true,
    },
    {
      surfaceEntityId: docsId,
      kind: 'login',
      login: 'acme-docs-test',
      signInUrl: 'https://docs.acme.test/login',
      agentrailAccount: false,
    },
  ];
  api.mockImplementation((path, schema) =>
    Promise.resolve(
      schema.parse(
        path.endsWith('/brand-vault')
          ? vault
          : { items: stored, nextCursor: null },
      ),
    ),
  );
  await render(<RunAccessScreen />);
  await vi.waitFor(() => expect(container.textContent).toContain('Acme docs'));
  const marked = Array.from(
    container.querySelectorAll<HTMLTableRowElement>('tbody tr'),
  )
    .filter((row) => row.textContent.includes(runAccessCopy.madeByAgentrail))
    .map((row) => row.cells[0]?.textContent);
  expect(marked).toEqual([expect.stringContaining('Acme Web app')]);
});

// Fails if someone drops the invitation from the Access page's line where an
// invitation can solve the refusal, or shows it where it cannot.
it('offers our address and "I\'ve sent the invite" only where an invitation helps', async () => {
  session.role = 'admin';
  api.mockImplementation((path, schema) =>
    Promise.resolve(
      schema.parse(
        path.endsWith('/access/getting-in')
          ? { state: 'still_trying' }
          : path.endsWith('/brand-vault')
            ? { versionId: null, entities: [] }
            : { items: [], nextCursor: null },
      ),
    ),
  );
  accessState.data = {
    state: 'refused',
    reason: 'invite_or_waitlist',
    stoppedBy: "You're on the list.",
    surface: null,
    waysIn: ['share_login', 'invite_address'],
    inviteAddress: patchyAddress,
    showAsk: false,
  };
  await render(<RunAccessScreen />);
  expect(container.textContent).toContain(
    `${runAccessCopy.stateRefused} Acme gives accounts by invitation.`,
  );
  expect(container.textContent).toContain(patchyAddress);
  // Refused before research wrote the surface: no row below to share on.
  expect(container.textContent).toContain(runAccessCopy.shareLater);
  expect(container.textContent).not.toContain(runAccessCopy.shareBelow);
  const sent = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === runAccessCopy.inviteSent,
  );
  await flush(() => sent?.click());
  await vi.waitFor(() =>
    expect(accessState.startChecking).toHaveBeenCalledOnce(),
  );
  expect(
    api.mock.calls.some(
      ([path, , options]) =>
        path.endsWith('/access/getting-in') && options?.method === 'POST',
    ),
  ).toBe(true);

  act(() => root.unmount());
  container.remove();
  accessState.data = {
    ...accessState.data,
    reason: 'phone',
    surface: {
      id: webId,
      kind: 'web_app',
      name: 'Acme Web app',
      host: 'app.acme.test',
    },
    waysIn: ['share_login'],
    inviteAddress: null,
  };
  await render(<RunAccessScreen />);
  expect(container.textContent).toContain(runAccessCopy.shareBelow);
  expect(container.textContent).not.toContain(patchyAddress);
  expect(container.textContent).not.toContain(runAccessCopy.inviteSent);
});

// Prod, 2026-11-22: the line said "Still trying." for hours after getting in
// ended with an error of ours. Fails if someone shows a failure of ours as
// still trying, or drops the "Try again" that starts getting in again.
it('says an error of ours stopped the check, and "Try again" starts getting in', async () => {
  session.role = 'admin';
  api.mockImplementation((path, schema) =>
    Promise.resolve(
      schema.parse(
        path.endsWith('/access/getting-in')
          ? { state: 'still_trying' }
          : path.endsWith('/brand-vault')
            ? { versionId: null, entities: [] }
            : { items: [], nextCursor: null },
      ),
    ),
  );
  accessState.data = {
    state: 'could_not_check',
    reason: null,
    stoppedBy: null,
    surface: null,
    waysIn: [],
    inviteAddress: null,
    showAsk: false,
  };
  await render(<RunAccessScreen />);
  expect(container.textContent).toContain(runAccessCopy.stateCouldNotCheck);
  expect(container.textContent).not.toContain(runAccessCopy.stateStillTrying);
  const retry = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === runAccessCopy.tryAgain,
  );
  await flush(() => retry?.click());
  await vi.waitFor(() =>
    expect(accessState.startChecking).toHaveBeenCalledOnce(),
  );
  expect(
    api.mock.calls.some(
      ([path, , options]) =>
        path.endsWith('/access/getting-in') && options?.method === 'POST',
    ),
  ).toBe(true);
});

// Fails if a login saved on the refused surface from the Access page does not
// start the check the ask and the line share, or one saved elsewhere does
// (no attempt would follow, so nothing would end it).
it.each([
  ['the refused surface', true],
  ['another surface', false],
] as const)(
  'a login saved on %s starts checking: %s',
  async (_case, starts) => {
    session.role = 'admin';
    api.mockImplementation((path, schema, options) =>
      Promise.resolve(
        schema.parse(
          options?.method === 'PUT'
            ? {
                surfaceEntityId: webId,
                kind: 'login',
                login: 'acme-test-user',
                signInUrl: 'https://app.acme.test/login',
                agentrailAccount: false,
              }
            : path.endsWith('/brand-vault')
              ? {
                  versionId: null,
                  entities: [entity(webId, 'web_app', 'Acme Web app')],
                }
              : { items: [], nextCursor: null },
        ),
      ),
    );
    accessState.data = {
      state: 'refused',
      reason: 'phone',
      stoppedBy: 'Enter your phone number.',
      surface: {
        id: starts ? webId : apiId,
        kind: 'web_app',
        name: 'Acme Web app',
        host: 'app.acme.test',
      },
      waysIn: ['share_login'],
      inviteAddress: null,
      showAsk: true,
    };
    await render(<RunAccessScreen />);
    await vi.waitFor(() =>
      expect(container.textContent).toContain('Acme Web app'),
    );
    await flush(() =>
      container.querySelector<HTMLButtonElement>('tbody button')?.click(),
    );
    await fill('credential-login', 'acme-test-user');
    await fill('credential-url', 'https://app.acme.test/login');
    await fill('credential-secret', 'synthetic-matching-secret');
    await flush(() =>
      document
        .querySelector('form')
        ?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        ),
    );
    await vi.waitFor(() =>
      expect(
        api.mock.calls.some(([, , options]) => options?.method === 'PUT'),
      ).toBe(true),
    );
    await flush(() => {});
    expect(accessState.startChecking).toHaveBeenCalledTimes(starts ? 1 : 0);
  },
);

function mockVault(entities: BrandVaultResponse['entities']) {
  api.mockImplementation((path, schema) =>
    Promise.resolve(
      schema.parse(
        path.endsWith('/brand-vault')
          ? { versionId: null, entities }
          : { items: [], nextCursor: null },
      ),
    ),
  );
}

// Fails if an MCP server lacking an address offers credential entry or
// leaves the account cell blank instead of directing the reader to Brand Vault.
it('explains how to set the address for an unaddressed MCP server', async () => {
  session.role = 'admin';
  mockVault([entity(apiId, 'mcp_server', 'Acme MCP')]);
  await render(<RunAccessScreen />);
  const row = container.querySelector<HTMLTableRowElement>('tbody tr');
  expect(row?.cells[0]?.textContent).toContain('Address not set');
  expect(row?.cells[1]?.textContent).toBe('No address');
  expect(row?.cells[2]?.textContent).toBe('Login or API key');
  expect(row?.cells[3]?.textContent).toBe('Set the address first');
  const link = row?.cells[4]?.querySelector('a');
  expect(link?.textContent).toBe('Brand Vault');
  expect(link?.getAttribute('href')).toBe('/brand-vault');
  expect(row?.cells[4]?.querySelector('button')).toBeNull();
});

// Fails if multiple addressless MCP servers render separate repetitive rows
// instead of one grouped summary row pointing to Brand Vault.
it('groups multiple unaddressed MCP servers into one muted summary row', async () => {
  session.role = 'admin';
  mockVault([
    entity(apiId, 'api', 'Acme API'),
    entity('66666666-6666-4666-8666-666666666661', 'mcp_server', 'MCP One'),
    entity('66666666-6666-4666-8666-666666666662', 'mcp_server', 'MCP Two'),
    entity('66666666-6666-4666-8666-666666666663', 'mcp_server', 'MCP Three'),
  ]);
  await render(<RunAccessScreen />);
  const rows = [...container.querySelectorAll<HTMLTableRowElement>('tbody tr')];
  expect(rows).toHaveLength(2);
  const grouped = container.querySelector<HTMLTableRowElement>(
    'tr[data-slot="addressless-mcp-group"]',
  );
  expect(grouped?.cells[0]?.textContent).toContain('3 MCP servers');
  expect(grouped?.cells[0]?.textContent).toContain('Address not set');
  expect(grouped?.cells[1]?.textContent).toBe('No address');
  expect(grouped?.cells[2]?.textContent).toBe('Login or API key');
  expect(grouped?.cells[3]?.textContent).toBe('Set the address first');
  expect(grouped?.cells[4]?.querySelector('a')?.getAttribute('href')).toBe(
    '/brand-vault',
  );
});

// Fails if Access shows a sign-in banner when the read says no sign-in is needed.
it('leaves the Access state line empty when getting in is not needed', async () => {
  session.role = 'admin';
  accessState.data = {
    state: 'not_needed',
    reason: null,
    stoppedBy: null,
    surface: null,
    waysIn: [],
    inviteAddress: null,
    showAsk: false,
  };
  mockVault([entity(apiId, 'api', 'Acme API')]);
  await render(<RunAccessScreen />);
  expect(container.querySelector('tbody')?.textContent).toContain('Acme API');
  expect(
    container.querySelector('[data-tour="signin"]')?.childElementCount,
  ).toBe(0);
});

// Fails if the trash button deletes the saved key without confirmation.
it('confirms a custom API key deletion before writing', async () => {
  session.role = 'admin';
  const key = {
    id: '10000000-0000-4000-8000-000000000001',
    name: 'Acme service token',
    envVar: 'ACME_SERVICE_TOKEN',
    targetHosts: ['example.com'],
    hasSecret: true,
  };
  const deletions: string[] = [];
  api.mockImplementation((path, schema, options) => {
    if (options?.method === 'DELETE') {
      deletions.push(path);
      return Promise.resolve(schema.parse({ deletedCredentialId: key.id }));
    }
    if (path.endsWith('/test-credentials/custom')) {
      return Promise.resolve(
        schema.parse({ items: deletions.length ? [] : [key] }),
      );
    }
    if (path.endsWith('/brand-vault')) {
      return Promise.resolve(schema.parse({ versionId: null, entities: [] }));
    }
    return Promise.resolve(schema.parse({ items: [], nextCursor: null }));
  });
  await render(<RunAccessScreen />);
  const trash = () =>
    container.querySelector<HTMLButtonElement>(
      '[aria-label="Remove Acme service token"]',
    );
  await vi.waitFor(() => expect(trash()).not.toBeNull());
  await flush(() => trash()?.click());
  expect(deletions).toEqual([]);
  const dialogButton = (label: string) =>
    [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent === label);
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe(
    'Remove Acme service token',
  );
  await flush(() => dialogButton('Cancel')?.click());
  expect(deletions).toEqual([]);
  await vi.waitFor(() => expect(document.activeElement).toBe(trash()));

  await flush(() => trash()?.click());
  await flush(() => dialogButton('Remove API key')?.click());
  await vi.waitFor(() => expect(trash()).toBeNull());
  expect(deletions).toEqual([
    `/v1/workspaces/acme-workspace/test-credentials/custom/${key.id}`,
  ]);
});
