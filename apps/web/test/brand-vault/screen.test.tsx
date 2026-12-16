// @vitest-environment jsdom
import {
  brandVaultCompetitorCreateRequestSchema,
  brandVaultCompetitorDomainRequestSchema,
  brandVaultFactEditRequestSchema,
  brandVaultResponseSchema,
  type BrandVaultResponse,
} from '@agentrail/contracts';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import type { z } from 'zod';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { vaultCopy as copy } from '../../features/brand-vault/copy';
import { BrandVaultScreen } from '../../features/brand-vault/screen';
import { TourContext } from '../../features/tour/tour-context';

// Buildrunner's vault as the rebuilt research leaves it: one company, its
// product with a capability, Dockyard as a competitor, a plan and sign-up.
const COMPANY = '10000000-0000-4000-8000-000000000001';
const PRODUCT = '10000000-0000-4000-8000-000000000002';
const CAPABILITY = '10000000-0000-4000-8000-000000000003';
const DOCKYARD = '10000000-0000-4000-8000-000000000004';
const DOCKYARD_MOVED = '10000000-0000-4000-8000-000000000014';
const POSTMARK = '10000000-0000-4000-8000-000000000015';
const PLAN = '10000000-0000-4000-8000-000000000005';
const SIGN_UP = '10000000-0000-4000-8000-000000000006';
const PRODUCT_NAME = '20000000-0000-4000-8000-000000000001';
const PRODUCT_ALIAS = '20000000-0000-4000-8000-000000000002';
const CAPABILITY_PLACEMENT = '20000000-0000-4000-8000-000000000003';
let role = 'admin';
let sourcePath: string | undefined;
let unreadReasons: string[] = [];
let reads = 0;
let writes = 0;
let loseResponse = true;
let productName = 'Buildrunner';
let aliasDeleted = false;
let placementDeleted = false;
let includeCompetitor = true;
let emptyVault = false;
let researchError: ApiError | undefined;
let addedCompetitors: { id: string; name: string; domain: string }[] = [];
let dockyardId = DOCKYARD;
let dockyardDomain = 'dockyard-dev.test';
let lastWrite: { path: string; method: string; body: unknown } | undefined;
let root: Root | undefined;
let client: QueryClient;
let search = '';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({
    replace: (url: string) => {
      search = new URL(url, 'http://localhost').search;
      renderScreen();
    },
  }),
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'alice' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'buildrunner-org' },
    workspace: {
      id: 'buildrunner-workspace',
      name: 'Buildrunner',
      normalizedDomain: 'ci-runner.example.com',
    },
    role,
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));

const FREE_REFUSAL =
  "The Free plan includes one research run a month, and your organization has used this month's. Research can run again on 2027-01-01 (UTC).";

let factCount = 0;
function fact(
  entityId: string,
  attribute: string,
  value: Record<string, unknown>,
  linkedEntityId: string | null = null,
  id = `30000000-0000-4000-8000-${String((factCount += 1)).padStart(12, '0')}`,
) {
  return { id, entityId, attribute, value, linkedEntityId };
}
function vault(): BrandVaultResponse {
  factCount = 0;
  const owned = (id: string, owner: string) =>
    fact(id, 'belongs_to', {}, owner);
  const raw = {
    versionId: null,
    entities: [
      {
        id: COMPANY,
        kind: 'company',
        domain: null,
        facts: [fact(COMPANY, 'name', { text: 'Buildrunner' })],
      },
      {
        id: PRODUCT,
        kind: 'product',
        domain: null,
        facts: [
          fact(PRODUCT, 'name', { text: productName }, null, PRODUCT_NAME),
          ...(aliasDeleted
            ? []
            : [
                fact(
                  PRODUCT,
                  'alias',
                  { text: 'Managed runners', scope: 'product' },
                  null,
                  PRODUCT_ALIAS,
                ),
              ]),
          fact(PRODUCT, 'common_use', {
            text: 'Run GitHub Actions jobs on faster machines',
          }),
          owned(PRODUCT, COMPANY),
        ],
      },
      {
        id: CAPABILITY,
        kind: 'capability',
        domain: null,
        facts: [
          fact(CAPABILITY, 'name', { text: 'Docker layer caching' }),
          ...(placementDeleted
            ? []
            : [
                fact(
                  CAPABILITY,
                  'belongs_to',
                  {},
                  PRODUCT,
                  CAPABILITY_PLACEMENT,
                ),
              ]),
        ],
      },
      {
        id: dockyardId,
        kind: 'competitor',
        domain: dockyardDomain,
        facts: [fact(dockyardId, 'name', { text: 'Dockyard' })],
      },
      {
        id: PLAN,
        kind: 'plan',
        domain: null,
        facts: [
          fact(PLAN, 'name', { text: 'Free' }),
          fact(PLAN, 'plan_limit', { text: '3,000 free minutes per month' }),
          owned(PLAN, PRODUCT),
        ],
      },
      {
        id: SIGN_UP,
        kind: 'sign_up',
        domain: null,
        facts: [
          fact(SIGN_UP, 'sign_up_url', {
            url: 'https://app.ci-runner.example.com/signup',
          }),
        ],
      },
    ],
  };
  if (emptyVault)
    return brandVaultResponseSchema.parse({ versionId: null, entities: [] });
  const baseEntities = includeCompetitor
    ? raw.entities
    : raw.entities.filter((entity) => entity.kind !== 'competitor');
  return brandVaultResponseSchema.parse({
    ...raw,
    entities: [
      ...baseEntities,
      ...addedCompetitors.map((item) => ({
        id: item.id,
        kind: 'competitor',
        domain: item.domain,
        facts: [fact(item.id, 'name', { text: item.name })],
      })),
    ],
  });
}
function handleWriteApi<T>(
  path: string,
  method: string,
  schema: z.ZodType<T>,
  body: unknown,
): Promise<T> {
  writes += 1;
  lastWrite = { path, method, body };
  if (loseResponse)
    return Promise.reject(
      new ApiError(0, 'API_REQUEST_FAILED', 'No answer was received.'),
    );
  if (path.endsWith('/brand-vault/research')) {
    if (researchError) return Promise.reject(researchError);
    return Promise.resolve(schema.parse({ requested: true }));
  }
  if (path.endsWith('/competitors')) {
    const created = brandVaultCompetitorCreateRequestSchema.parse(body);
    const domain =
      created.domain
        .replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .split('/')[0] ?? created.domain;
    addedCompetitors = [
      ...addedCompetitors,
      { id: POSTMARK, name: created.name, domain },
    ];
    return Promise.resolve(
      schema.parse({
        id: POSTMARK,
        name: created.name,
        domain,
        competesWithEntityId: created.competesWithEntityId ?? COMPANY,
      }),
    );
  }
  if (path.includes('/entities/')) {
    brandVaultCompetitorDomainRequestSchema.parse(body);
    dockyardId = DOCKYARD_MOVED;
    dockyardDomain = 'dockyard-com.test';
    return Promise.resolve(
      schema.parse({ id: dockyardId, domain: dockyardDomain }),
    );
  }
  if (method === 'DELETE') {
    if (path.endsWith(`/facts/${PRODUCT_ALIAS}`)) aliasDeleted = true;
    if (path.endsWith(`/facts/${CAPABILITY_PLACEMENT}`))
      placementDeleted = true;
    return Promise.resolve(
      schema.parse({ deletedFactId: path.split('/').at(-1) }),
    );
  }
  const edit = brandVaultFactEditRequestSchema.parse(body);
  if (typeof edit.value.text !== 'string')
    throw new Error('Unexpected fixture edit');
  productName = edit.value.text;
  return Promise.resolve(
    schema.parse(fact(PRODUCT, 'name', edit.value, null, PRODUCT_NAME)),
  );
}
function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  if (method !== 'GET')
    return handleWriteApi(path, method, schema, options.body);
  reads += 1;
  if (path.endsWith('/research'))
    return Promise.resolve(
      schema.parse({
        // A vault research never filled has no run yet.
        newestRun: emptyVault
          ? null
          : {
              id: '44444444-4444-4444-8444-444444444444',
              status: 'finished',
              failureCause: null,
            },
        couldNotRead: unreadReasons,
      }),
    );
  if (path.endsWith('/sources')) {
    sourcePath = path;
    return Promise.resolve(
      schema.parse({
        items: [
          {
            origin: 'page',
            url: 'https://www.ci-runner.example.com/',
            readAt: '2026-11-07T03:00:00.000Z',
            excerpt: 'Managed runners for GitHub Actions.',
            simulationRunId: null,
          },
        ],
      }),
    );
  }
  if (path.endsWith('/brand-vault'))
    return Promise.resolve(schema.parse(vault()));
  return Promise.reject(new Error(`Unexpected fixture read: ${path}`));
}
async function settle() {
  for (let round = 0; round < 4; round += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}
function button(label: string) {
  const result = Array.from(document.querySelectorAll('button')).find(
    (node) => node.textContent === label,
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}
function labelled(label: string) {
  const result = document.querySelector(`[aria-label="${label}"]`);
  if (!(result instanceof HTMLElement))
    throw new Error(`Missing control: ${label}`);
  return result;
}
async function factMenu(label: string) {
  act(() => {
    const trigger = labelled(copy.factActions(label));
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  await settle();
}
/** A section tab by its name; its count, after a comma, is left out. */
function tabName(node: Element) {
  return node.textContent.split(',')[0];
}
function tab(label: string) {
  const result = Array.from(document.querySelectorAll('[role="tab"]')).find(
    (node) => tabName(node) === label,
  );
  if (!result) throw new Error(`Missing tab: ${label}`);
  return result;
}
async function selectTab(label: string) {
  act(() => {
    tab(label).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  await settle();
}
async function inspect(label: string) {
  act(() => labelled(copy.inspectFor(label)).click());
  await settle();
}
async function closeInspector() {
  const close = document.querySelector('[data-slot="sheet-close"]');
  if (!(close instanceof HTMLButtonElement))
    throw new Error('Inspector close is missing');
  act(() => close.click());
  await settle();
}
async function productFacts() {
  act(() => button(copy.productFacts).click());
  await settle();
}
function confirmDelete() {
  const result = Array.from(
    document.querySelectorAll('[role="dialog"] button'),
  ).find((node) => node.textContent === copy.delete);
  if (!(result instanceof HTMLButtonElement))
    throw new Error('Delete confirmation is missing');
  return result;
}
const ALIAS = `${copy.alias} Managed runners`;
async function render() {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(renderScreen);
  await settle();
}
function renderScreen() {
  root?.render(
    <QueryClientProvider client={client}>
      <TourContext
        value={{
          active: false,
          replay: null,
          target: undefined,
          ended: true,
          settling: false,
          dismiss: () => undefined,
        }}
      >
        <TooltipProvider>
          <BrandVaultScreen />
        </TooltipProvider>
      </TourContext>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  role = 'admin';
  search = '?section=products';
  window.history.replaceState(null, '', `/brand-vault${search}`);
  loseResponse = true;
  productName = 'Buildrunner';
  aliasDeleted = false;
  placementDeleted = false;
  includeCompetitor = true;
  emptyVault = false;
  researchError = undefined;
  addedCompetitors = [];
  dockyardId = DOCKYARD;
  dockyardDomain = 'dockyard-dev.test';
  lastWrite = undefined;
  reads = 0;
  sourcePath = undefined;
  unreadReasons = [];
  writes = 0;
  notifyManager.setScheduler((callback) => callback());
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  client.clear();
  document.body.replaceChildren();
});

// Fails if capabilities leave their selected product, aliases disappear from
// the inspector, a competitor loses its website, or the competitors list
// goes back to a type column without each company's mark, or the inspector
// title drops that mark, or Add fact stops being the primary control before
// the actions menu.
it('explores product capabilities and keeps full facts and competitor websites accessible', async () => {
  search = '';
  window.history.replaceState(null, '', '/brand-vault');
  await render();
  const sections = Array.from(document.querySelectorAll('[role="tab"]')).map(
    tabName,
  );
  expect(sections).toEqual([
    copy.sections.company,
    copy.sections.products,
    copy.sections.plans,
    copy.sections.access,
    copy.sections.competitors,
  ]);
  expect(tab(copy.sections.company).getAttribute('aria-selected')).toBe('true');
  // Fails if a duplicate Add fact button returns to the top toolbar beside
  // Sources instead of living only inside entity headers.
  const addButtons = Array.from(document.querySelectorAll('button')).filter(
    (node) => node.textContent === copy.add,
  );
  expect(addButtons).toHaveLength(1);
  expect(addButtons[0]?.closest('article')).not.toBeNull();
  await selectTab(copy.sections.products);
  const product = document.querySelector('article');
  expect(product?.querySelector('h2')?.textContent).toBe('Buildrunner');
  expect(product?.textContent).toContain('Docker layer caching');
  await productFacts();
  expect(product?.textContent).toContain(copy.alias);
  expect(product?.textContent).toContain('Managed runners');
  expect(product?.textContent).toContain(
    'Run GitHub Actions jobs on faster machines',
  );
  act(() => button(copy.inspectProduct).click());
  await settle();
  expect(document.body.textContent).toContain(copy.belongsTo('Buildrunner'));
  expect(document.body.textContent).not.toContain(copy.label('belongs_to'));
  await closeInspector();
  await selectTab(copy.sections.competitors);
  expectCompetitorCards();
  await inspect('Dockyard');
  expectCompetitorInspector();
});

function expectCompetitorCards() {
  const competitors = document.querySelector(
    '[role="tabpanel"][data-state="active"]',
  );
  expect(competitors?.querySelector('table')).toBeNull();
  expect(competitors?.querySelector('h2')).toBeNull();
  expect(competitors?.textContent).not.toContain(copy.entityType);
  expect(competitors?.querySelector('[data-slot="logo-mark"]')).not.toBeNull();
  expect(
    competitors?.querySelector('a[href="https://dockyard-dev.test"]')
      ?.textContent,
  ).toBe('dockyard-dev.test');
}

function expectCompetitorInspector() {
  const sheet = document.querySelector('[data-slot="sheet-content"]');
  expect(
    sheet?.querySelector('[data-slot="sheet-title"] [data-slot="logo-mark"]'),
  ).not.toBeNull();
  const addFact = sheet?.querySelector(
    `[aria-label="${copy.addTo('Dockyard')}"]`,
  );
  const nameMenu = sheet?.querySelector(
    `[aria-label="${copy.factActions('Dockyard')}"]`,
  );
  expect(addFact?.getAttribute('data-variant')).toBe('primary');
  expect(
    addFact instanceof HTMLElement &&
      nameMenu instanceof HTMLElement &&
      Boolean(
        addFact.compareDocumentPosition(nameMenu) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
  ).toBe(true);
  expect(
    document.querySelector('a[href="https://dockyard-dev.test"]')?.textContent,
  ).toBe('dockyard-dev.test');
}

// Fails if someone lists only the surface kinds a brand has: Buildrunner's
// line has none, and every brand must still read the same seven rows.
it('lists the same seven surface kinds for every line, in order', async () => {
  await render();
  const heading = Array.from(document.querySelectorAll('h3')).find(
    (node) => node.textContent === copy.whereAgentsUseIt,
  );
  const rows = Array.from(
    heading?.closest('section')?.querySelectorAll('ul > li') ?? [],
  ).map((node) => node.textContent);
  expect(rows).toEqual(
    ['website', 'web_app', 'api', 'cli', 'mcp_server', 'sdk', 'docs'].map(
      (kind) => `${copy.label(kind)}${copy.noneFound}`,
    ),
  );
});

// Fails if the competitor destination silently returns to Products when
// there are no competitor entities to manage.
it('opens the empty competitors destination without starting a write', async () => {
  search = '?section=competitors';
  window.history.replaceState(null, '', '/brand-vault?section=competitors');
  includeCompetitor = false;
  await render();
  const selected = document.querySelector('[role="tab"][aria-selected="true"]');
  expect(selected && tabName(selected)).toBe(copy.sections.competitors);
  expect(document.body.textContent).toContain(copy.noCompetitors);
  expect(writes).toBe(0);
});

// Fails if an Admin can rename a competitor but cannot change its website,
// or the write patches the name fact instead of the competitor entity.
it('lets an Admin change a competitor website and keeps that competitor open', async () => {
  loseResponse = false;
  search = '?section=competitors';
  window.history.replaceState(null, '', '/brand-vault?section=competitors');
  await render();
  await selectTab(copy.sections.competitors);
  await inspect('Dockyard');
  await factMenu('Dockyard');
  act(() => labelled(`${copy.editDomain}: Dockyard`).click());
  await settle();
  const input = document.getElementById('vault-domain');
  if (!(input instanceof HTMLInputElement))
    throw new Error('Domain must be a text input');
  expect(input.value).toBe('dockyard-dev.test');
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  );
  act(() => {
    if (!descriptor?.set) throw new Error('Input value setter is missing');
    descriptor.set.call(input, 'https://www.dockyard-com.test/pricing');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const form = input.closest('form');
  if (!form) throw new Error('Domain form is missing');
  act(() => {
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
  await settle();
  expect(lastWrite).toEqual({
    path: `/v1/workspaces/buildrunner-workspace/brand-vault/entities/${DOCKYARD}`,
    method: 'PATCH',
    body: { domain: 'https://www.dockyard-com.test/pricing' },
  });
  expect(document.getElementById('vault-domain')).toBeNull();
  expect(
    document.querySelector('a[href="https://dockyard-com.test"]')?.textContent,
  ).toBe('dockyard-com.test');
  expect(
    document.querySelector('[data-slot="sheet-title"]')?.textContent,
  ).toContain('Dockyard');
});

// Fails if editing a name asks for JSON or sends anything but the
// contract's {value: {text}} by PATCH to that fact.
it('lets an Admin rename the product in place and reads the saved name back', async () => {
  loseResponse = false;
  await render();
  act(() => button(copy.inspectProduct).click());
  await settle();
  await factMenu('Buildrunner');
  act(() => labelled(`${copy.editName}: Buildrunner`).click());
  await settle();
  const input = document.getElementById('vault-value-text');
  if (!(input instanceof HTMLInputElement))
    throw new Error('Name must be a plain text input');
  expect(input.value).toBe('Buildrunner');
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  );
  act(() => {
    if (!descriptor?.set) throw new Error('Input value setter is missing');
    descriptor.set.call(input, 'Buildrunner Runners');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const form = input.closest('form');
  if (!form) throw new Error('Fact form is missing');
  act(() => {
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
  await settle();
  expect(lastWrite).toEqual({
    path: `/v1/workspaces/buildrunner-workspace/brand-vault/facts/${PRODUCT_NAME}`,
    method: 'PATCH',
    body: { value: { text: 'Buildrunner Runners' } },
  });
  expect(document.getElementById('vault-value-text')).toBeNull();
  expect(document.querySelector('article h2')?.textContent).toBe(
    'Buildrunner Runners',
  );
});

// Fails if delete stops sending DELETE for that fact, or the page keeps
// showing the deleted alias after the write.
it('deletes an alias in place after confirmation', async () => {
  loseResponse = false;
  await render();
  await productFacts();
  await factMenu(ALIAS);
  act(() => labelled(copy.deleteFor(ALIAS)).click());
  await settle();
  act(() => confirmDelete().click());
  await settle();
  expect(lastWrite).toEqual({
    path: `/v1/workspaces/buildrunner-workspace/brand-vault/facts/${PRODUCT_ALIAS}`,
    method: 'DELETE',
    body: undefined,
  });
  expect(document.body.textContent).not.toContain('Managed runners');
});

// Fails if a placement loses its controls, or the company keeps its facts
// behind Inspect: research that puts Docker layer caching under the wrong
// thing could then never be corrected from the company page.
it('lets an Admin remove a capability’s placement, which moves it to the company', async () => {
  loseResponse = false;
  await render();
  const product = () => document.querySelector('article');
  expect(product()?.textContent).toContain('Docker layer caching');
  const placement = `Docker layer caching ${copy.belongsTo('Buildrunner')}`;
  await inspect('Docker layer caching');
  await factMenu(placement);
  expect(
    document.querySelector(`[aria-label="${copy.move}: ${placement}"]`),
  ).not.toBeNull();
  act(() => labelled(copy.deleteFor(placement)).click());
  await settle();
  act(() => confirmDelete().click());
  await settle();
  expect(lastWrite).toEqual({
    path: `/v1/workspaces/buildrunner-workspace/brand-vault/facts/${CAPABILITY_PLACEMENT}`,
    method: 'DELETE',
    body: undefined,
  });
  expect(product()?.textContent).not.toContain('Docker layer caching');
  await closeInspector();
  await selectTab(copy.sections.company);
  expect(
    document.querySelector(`[aria-label="${copy.inspectFor('Buildrunner')}"]`),
  ).toBeNull();
  expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();
  expect(document.body.textContent).toContain('Docker layer caching');
});

// Fails if a lost delete response lets the user write again before a fresh read.
it('keeps writes locked across remount when a delete’s outcome is unknown', async () => {
  await render();
  await productFacts();
  await factMenu(ALIAS);
  act(() => labelled(copy.deleteFor(ALIAS)).click());
  await settle();
  act(() => confirmDelete().click());
  await settle();
  expect(document.body.textContent).toContain(apiCopy.unconfirmed);
  const before = reads;
  act(() => button(copy.retry).click());
  await settle();
  expect(reads).toBeGreaterThan(before);
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  await render();
  expect(button(copy.add).disabled).toBe(true);
  expect(writes).toBe(1);
});

it('keeps a Member read-only while letting them read the stored sources', async () => {
  role = 'member';
  await render();
  expect(document.body.textContent).not.toContain(copy.add);
  expect(document.body.textContent).not.toContain(copy.research);
  await productFacts();
  await factMenu(ALIAS);
  expect(
    document.querySelector(`[aria-label="${copy.deleteFor(ALIAS)}"]`),
  ).toBeNull();
  act(() => labelled(copy.sourcesFor(ALIAS)).click());
  await settle();
  expect(document.body.textContent).toContain(
    'Managed runners for GitHub Actions.',
  );
  expect(
    document.querySelector('a[href="https://www.ci-runner.example.com/"]'),
  ).not.toBeNull();
  expect(writes).toBe(0);
});

// Fails if an Admin cannot add a competitor from the Competitors tab (including
// when no competitors exist yet) or if the new competitor does not appear after
// saving.
it('lets an Admin add a competitor from the empty Competitors tab', async () => {
  loseResponse = false;
  includeCompetitor = false;
  addedCompetitors = [];
  await render();
  await selectTab(copy.sections.competitors);
  expect(document.body.textContent).toContain(copy.noCompetitors);
  act(() => button(copy.addCompetitor).click());
  await settle();
  const nameInput = document.getElementById('vault-competitor-name');
  const domainInput = document.getElementById('vault-competitor-domain');
  if (
    !(nameInput instanceof HTMLInputElement) ||
    !(domainInput instanceof HTMLInputElement)
  )
    throw new Error('Missing competitor inputs.');
  const valueDescriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  );
  act(() => {
    valueDescriptor?.set?.call(nameInput, 'Postmark');
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    valueDescriptor?.set?.call(
      domainInput,
      'https://www.postmarkapp.test/pricing',
    );
    domainInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  const form = nameInput.closest('form');
  if (!form) throw new Error('Missing competitor form.');
  act(() => {
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
  await settle();
  expect(lastWrite).toEqual({
    path: '/v1/workspaces/buildrunner-workspace/brand-vault/competitors',
    method: 'POST',
    body: {
      name: 'Postmark',
      domain: 'https://www.postmarkapp.test/pricing',
    },
  });
  expect(document.body.textContent).toContain('Postmark');
  expect(document.body.textContent).toContain('postmarkapp.test');
  addedCompetitors = [];
});

// Fails if forcing the Competitors tab for Admins bypasses the empty Brand
// Vault state when the workspace has no entities yet.
it('keeps the empty Brand Vault state for an Admin when no entities exist', async () => {
  emptyVault = true;
  await render();
  expect(document.body.textContent).toContain(copy.noFacts);
  expect(document.body.textContent).not.toContain(copy.addCompetitor);
  emptyVault = false;
});

function dialogButton(label: string) {
  const result = Array.from(
    document.querySelectorAll('[role="dialog"] button'),
  ).find((node) => node.textContent === label);
  if (!(result instanceof HTMLButtonElement))
    throw new Error(`Missing dialog button: ${label}`);
  return result;
}

// Fails if the empty Brand Vault stops offering an Admin a way to start
// research: with no automatic research on the Free plan, the vault would
// stay empty with no control anywhere to fill it, or if unread reasons
// introduce a second research action on the empty vault.
it('lets an Admin start research from the empty Brand Vault', async () => {
  emptyVault = true;
  unreadReasons = ['1 page could not be read because it needs a sign-in.'];
  loseResponse = false;
  await render();
  expect(document.body.textContent).toContain(copy.noFacts);
  expect(document.body.textContent).toContain(unreadReasons[0]);
  expect(
    Array.from(document.querySelectorAll('button'), (node) => node.textContent),
  ).not.toContain(copy.research);
  act(() => button(copy.startResearch).click());
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    copy.confirmStartResearch,
  );
  act(() => dialogButton(copy.startResearch).click());
  await settle();
  expect(lastWrite).toEqual({
    path: '/v1/workspaces/buildrunner-workspace/brand-vault/research',
    method: 'POST',
    body: undefined,
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

// Fails if the Free allowance's refusal is swallowed or replaced: the Admin
// would press Start research and see nothing say why it did not start.
it('shows the Free allowance refusal in its own words when research is asked for again', async () => {
  emptyVault = true;
  loseResponse = false;
  researchError = new ApiError(
    403,
    'FREE_RESEARCH_ALLOWANCE_EXHAUSTED',
    FREE_REFUSAL,
  );
  await render();
  act(() => button(copy.startResearch).click());
  await settle();
  act(() => dialogButton(copy.startResearch).click());
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    FREE_REFUSAL,
  );
});

// Treating this refusal as an uncertain write locks every fact editor.
it('shows the missing research configuration and leaves vault edits enabled', async () => {
  loseResponse = false;
  const message =
    'Brand Vault research is unavailable. Ask your administrator to configure ANTHROPIC_API_KEY and restart the API.';
  researchError = new ApiError(409, 'BRAND_RESEARCH_UNAVAILABLE', message);
  await render();
  act(() => button(copy.research).click());
  await settle();
  act(() => dialogButton(copy.research).click());
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    message,
  );
  act(() => dialogButton(copy.cancel).click());
  await settle();
  expect(document.body.textContent).toContain(message);
  act(() => button(copy.inspectProduct).click());
  await settle();
  await factMenu('Buildrunner');
  act(() => labelled(`${copy.editName}: Buildrunner`).click());
  await settle();
  expect(document.getElementById('vault-value-text')).toBeInstanceOf(
    HTMLInputElement,
  );
});

// Fails if a Member is offered the research control on an empty vault.
it('keeps the empty Brand Vault read-only for a Member', async () => {
  emptyVault = true;
  role = 'member';
  await render();
  expect(document.body.textContent).toContain(copy.noFacts);
  expect(document.body.textContent).not.toContain(copy.startResearch);
  expect(writes).toBe(0);
});

// Fails if choosing a fact in Sources no longer reads that fact's source endpoint.
it('loads sources for the fact selected in the Sources drawer', async () => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  await render();
  act(() => button(copy.sources).click());
  await settle();
  expect(sourcePath).toBeUndefined();
  act(() => {
    const trigger = labelled(copy.attribute);
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  await settle();
  const option = Array.from(document.querySelectorAll('[role="option"]')).find(
    (node) => node.textContent.includes('Managed runners'),
  );
  if (!(option instanceof HTMLElement))
    throw new Error('Alias source option is missing');
  act(() => {
    option.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  await settle();
  expect(sourcePath).toBe(
    `/v1/workspaces/buildrunner-workspace/brand-vault/facts/${PRODUCT_ALIAS}/sources`,
  );
  expect(
    document.querySelector('[data-slot="sheet-content"] blockquote')
      ?.textContent,
  ).toBe('Managed runners for GitHub Actions.');
});
