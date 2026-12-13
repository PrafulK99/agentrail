// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest';
import type { z } from 'zod';
import type {
  Scenario,
  ScenarioUpdateRequest,
  ScenarioOptions,
} from '@agentrail/contracts';
import { ScenarioForm } from '../../features/scenarios/scenario-form';
import { scenarioKeys } from '../../api/scenarios/keys';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { button, click, prepareDom, settle } from '../support/render';
import { ScenarioModelPicker } from '../../features/scenarios/model-picker';

// The scenario form's API, set by its describe; the mocks read it.
const mocked = vi.hoisted((): { api: unknown } => ({ api: undefined }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/scenarios',
  useSearchParams: () => params,
  useRouter: () => ({ replace }),
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'user' } }),
}));
vi.mock('../../lib/organization-context', () => ({
  useOrganization: () => ({
    organization: { id: 'org' },
    workspace: { id: 'workspace' },
    role: 'admin',
  }),
}));
vi.mock('../../lib/auth/use-api', () => ({ useApi: () => mocked.api }));
vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));

// What the mocks above read, set by each describe's tests.
let params: URLSearchParams;
const replace = vi.fn();

describe('scenario form', () => {
  const SCENARIO = '11111111-1111-4111-8111-111111111111';
  const TOPIC = '22222222-2222-4222-8222-222222222222';
  const OLD = '33333333-3333-4333-8333-333333333333';
  const NEW = '44444444-4444-4444-8444-444444444444';
  const scope = { userId: 'user', orgId: 'org', workspaceId: 'workspace' };
  const first: Scenario = {
    id: SCENARIO,
    productKey: 'mailer',
    workflowId: null,
    topicId: TOPIC,
    kind: 'named',
    competitorKey: null,
    heldOut: false,
    paused: false,
    surface: 'any',
    starterMode: 'auto',
    starterRepositoryId: null,
    browser: true,
    tagIds: [],
    agentModelIds: [],
    currentVersion: {
      id: OLD,
      version: 1,
      ask: 'Use Mailer for welcome emails.',
      persona: null,
      judgeInstructions: null,
    },
  };
  let current: Scenario;
  let writes: unknown[];
  let creates: number;
  let pendingCreate: boolean;
  let historyReads: string[];
  let root: Root | undefined;
  let client: QueryClient;
  function api<T>(
    path: string,
    schema: z.ZodType<T>,
    options: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    if (options.method === 'POST') {
      creates += 1;
      if (pendingCreate) return new Promise(() => {});
      return Promise.reject(new ApiError(0, 'NETWORK_ERROR', 'No response'));
    }
    if (options.method === 'PATCH') {
      writes.push(options.body);
      const input = options.body as ScenarioUpdateRequest;
      if (input.baseVersionId !== current.currentVersion.id)
        return Promise.reject(
          new ApiError(
            409,
            'CONFLICT',
            'This scenario has a newer version. Open it again before saving your changes.',
          ),
        );
      if (input.baseState.heldOut !== current.heldOut)
        return Promise.reject(
          new ApiError(
            409,
            'CONFLICT',
            'This scenario changed. Open it again before saving your changes.',
          ),
        );
      return Promise.resolve(schema.parse(current));
    }
    if (path.includes('scenario-options'))
      return Promise.resolve(
        schema.parse({
          products: [{ key: 'mailer', name: 'Mailer' }],
          competitors: [],
          workflows: [],
          agentModels: [],
        }),
      );
    if (path.includes('/topics?'))
      return Promise.resolve(
        schema.parse({
          items: [{ id: TOPIC, name: 'Customer messages', description: null }],
          total: 1,
          page: 1,
          pageSize: 100,
        }),
      );
    if (path.includes('/tags?'))
      return Promise.resolve(
        schema.parse({ items: [], total: 0, page: 1, pageSize: 100 }),
      );
    if (path.includes('/versions?')) {
      historyReads.push(path);
      return Promise.resolve(
        schema.parse(
          path.includes('cursor=earlier')
            ? { items: [first.currentVersion], nextCursor: null }
            : { items: [current.currentVersion], nextCursor: 'earlier' },
        ),
      );
    }
    if (path.endsWith(`/scenarios/${SCENARIO}`))
      return Promise.resolve(schema.parse(current));
    if (path.includes('/scenarios?'))
      return Promise.resolve(
        schema.parse({
          items: [current],
          nextCursor: null,
          counts: { surface: {}, status: { active: 0, paused: 0 } },
        }),
      );
    return Promise.reject(new Error(`Unexpected scenario request ${path}`));
  }
  // The ask editor as the workflow detail opens it: Add for a new ask, Edit
  // for the selected one.
  function AskEditor() {
    const [editing, setEditing] = useState<{ id: string | undefined }>();
    return (
      <>
        <button onClick={() => setEditing({ id: undefined })}>
          Add scenario
        </button>
        <button onClick={() => setEditing({ id: SCENARIO })}>
          Edit scenario
        </button>
        {editing ? (
          <ScenarioForm
            key={editing.id ?? 'create'}
            scenarioId={editing.id}
            onClose={() => setEditing(undefined)}
          />
        ) : null}
      </>
    );
  }
  async function mount() {
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <QueryClientProvider client={client}>
          <AskEditor />
        </QueryClientProvider>,
      );
    });
    await settle();
  }
  function textarea() {
    const input = document.querySelector<HTMLTextAreaElement>('#scenario-ask');
    if (!input) throw new Error('Scenario text is missing');
    return input;
  }
  async function ask(value: string) {
    const field = textarea();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
  }
  async function persona(value: string) {
    const field = document.querySelector<HTMLInputElement>('#scenario-persona');
    if (!field) throw new Error('Scenario persona is missing');
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    return field;
  }
  async function choose(id: string, label: string) {
    const trigger = document.getElementById(id);
    if (!trigger) throw new Error('Scenario choice is missing');
    act(() => {
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await settle();
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent === label);
    if (!option) throw new Error(`Scenario option ${label} is missing`);
    act(() => {
      option.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await settle();
  }
  beforeEach(() => {
    mocked.api = api;
    prepareDom();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    params = new URLSearchParams({ scenario: SCENARIO });
    replace.mockClear();
    current = structuredClone(first);
    writes = [];
    creates = 0;
    pendingCreate = false;
    historyReads = [];
    client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  });
  afterEach(() => {
    act(() => root?.unmount());
    client.clear();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });
  // Fails if an uncertain create traps its user, or an attempted dismiss resends it.
  it.each(['Cancel', 'Escape'])(
    'allows %s after an uncertain create while blocking duplicate Save',
    async (dismiss) => {
      await mount();
      await click(button(document.body, 'Add scenario'));
      await settle();
      await choose('scenario-product', 'Mailer');
      await choose('scenario-topic', 'Customer messages');
      await ask('Send a welcome message.');
      await click(button(document.body, 'Save scenario'));
      await settle();
      expect(creates).toBe(1);
      expect(document.body.textContent).toContain(apiCopy.unconfirmedCreate);
      expect(
        button(document.body, 'Save scenario').hasAttribute('disabled'),
      ).toBe(true);
      const cancel = button(document.body, 'Cancel');
      expect(cancel.hasAttribute('disabled')).toBe(false);
      if (dismiss === 'Cancel') await click(cancel);
      else
        act(() => {
          document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          );
        });
      await settle();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(creates).toBe(1);
      await click(button(document.body, 'Add scenario'));
      expect(document.body.textContent).toContain(apiCopy.unconfirmedCreate);
      expect(
        button(document.body, 'Save scenario').hasAttribute('disabled'),
      ).toBe(true);
      expect(creates).toBe(1);
    },
  );
  // Fails if the screen keeps a fetched entity snapshot, or if a dirty draft
  // silently adopts another edit's new base and can overwrite that edit.
  it.each([false, true])(
    'refreshes pristine fields and preserves dirty values/base (dirty=%s)',
    async (dirty) => {
      await mount();
      await click(button(document.body, 'Edit scenario'));
      await settle();
      expect(textarea().value).toBe(first.currentVersion.ask);
      if (dirty) await ask('Use Mailer for my edited welcome flow.');
      current = {
        ...first,
        currentVersion: {
          ...first.currentVersion,
          id: NEW,
          version: 2,
          ask: 'Use Mailer for password resets.',
        },
      };
      act(() => {
        client.setQueryData(scenarioKeys.detail(scope, SCENARIO), current);
      });
      await settle();
      expect(textarea().value).toBe(
        dirty
          ? 'Use Mailer for my edited welcome flow.'
          : current.currentVersion.ask,
      );
      await click(button(document.body, 'Save scenario'));
      await settle();
      expect(writes[0]).toMatchObject({
        ask: dirty
          ? 'Use Mailer for my edited welcome flow.'
          : current.currentVersion.ask,
        baseVersionId: dirty ? OLD : NEW,
      });
      if (dirty)
        expect(document.body.textContent).toContain(
          'This scenario has a newer version. Open it again before saving your changes.',
        );
    },
  );

  // Fails if navigating away drops a create that has not answered yet.
  it('retains a pending scenario create across screen remounts', async () => {
    pendingCreate = true;
    await mount();
    await click(button(document.body, 'Add scenario'));
    await choose('scenario-product', 'Mailer');
    await choose('scenario-topic', 'Customer messages');
    await ask('Send a welcome message.');
    await click(button(document.body, 'Save scenario'));
    expect(creates).toBe(1);
    act(() => root?.unmount());
    root = undefined;
    await mount();
    await click(button(document.body, 'Add scenario'));
    expect(button(document.body, 'Saving…').hasAttribute('disabled')).toBe(
      true,
    );
    expect(button(document.body, 'Cancel').hasAttribute('disabled')).toBe(true);
    expect(creates).toBe(1);
  });

  // Fails if a dirty draft adopts refreshed metadata as its new optimistic base.
  it.each([false, true])(
    'keeps the complete metadata base when refreshed (dirty=%s)',
    async (dirty) => {
      await mount();
      await click(button(document.body, 'Edit scenario'));
      if (dirty) await ask('Use Mailer for my edited welcome flow.');
      current = { ...first, heldOut: true };
      act(() => {
        client.setQueryData(scenarioKeys.detail(scope, SCENARIO), current);
      });
      await settle();
      await click(button(document.body, 'Save scenario'));
      expect(writes[0]).toMatchObject({
        baseVersionId: OLD,
        baseState: { heldOut: !dirty },
      });
      if (dirty)
        expect(document.body.textContent).toContain(
          'This scenario changed. Open it again before saving your changes.',
        );
    },
  );

  // Fails if an empty scenario is only marked with a red border, with the
  // explanation left somewhere else on the form.
  it('shows the scenario message under the field when the ask is empty', async () => {
    await mount();
    await click(button(document.body, 'Add scenario'));
    await click(button(document.body, 'Save scenario'));
    const field = document.getElementById('scenario-ask');
    expect(field?.getAttribute('aria-invalid')).toBe('true');
    expect(field?.getAttribute('aria-describedby')).toBe('scenario-ask-error');
    expect(document.getElementById('scenario-ask-error')?.textContent).toBe(
      'Enter the scenario.',
    );
    // Product and topic are pre-filled from workspace defaults on a new scenario.
    expect(document.getElementById('scenario-product-error')).toBeNull();
    expect(document.getElementById('scenario-topic-error')).toBeNull();
  });

  // Fails if a refused whitespace-only persona is saved without marking the
  // persona field, leaving the person with an error message and no field.
  it('marks the persona field when a blank persona is refused', async () => {
    await mount();
    await click(button(document.body, 'Edit scenario'));
    const field = await persona('   ');
    await click(button(document.body, 'Save scenario'));
    expect(writes).toEqual([]);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.closest('[data-invalid="true"]')).not.toBeNull();
    expect(field.getAttribute('aria-describedby')).toBe(
      'scenario-persona-error',
    );
    expect(document.getElementById('scenario-persona-error')?.textContent).toBe(
      'Enter a persona, or leave it empty.',
    );
  });
});

describe('model picker', () => {
  const options: ScenarioOptions['agentModels'] = [
    { id: 'claude-sonnet', agent: 'claude-code', model: 'sonnet' },
    { id: 'claude-haiku', agent: 'claude-code', model: 'haiku' },
    { id: 'codex-sol', agent: 'codex', model: 'sol' },
    { id: 'opencode-sol', agent: 'opencode', model: 'sol' },
  ];
  let root: Root | undefined;
  let saved: readonly string[];
  function Harness({ disabled = false }: { disabled?: boolean }) {
    const [ids, setIds] = useState(['claude-sonnet', 'codex-sol']);
    const [catalog, setCatalog] = useState(options);
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          saved = ids;
        }}
      >
        <ScenarioModelPicker
          options={catalog}
          value={ids}
          onChange={setIds}
          disabled={disabled}
        />
        <button
          type="button"
          onClick={() =>
            setCatalog(options.filter((pair) => pair.id !== 'codex-sol'))
          }
        >
          Refresh catalog
        </button>
        <button>Save</button>
      </form>
    );
  }
  async function mount(disabled = false) {
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(<Harness disabled={disabled} />));
    await settle();
  }
  function check(label: string) {
    const element = document.querySelector<HTMLElement>(
      `[role="checkbox"][aria-label="${label}"]`,
    );
    if (!element) throw new Error(`Model ${label} missing`);
    return element;
  }
  async function tab(name: string) {
    const element = [...document.querySelectorAll('[role="tab"]')].find(
      (item) => item.getAttribute('aria-label') === name,
    );
    if (!element) throw new Error(`Harness ${name} missing`);
    act(() => {
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    await settle();
  }
  async function search(value: string) {
    const field = document.querySelector('input[type="search"]');
    if (!(field instanceof HTMLInputElement))
      throw new Error('Model search missing');
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
  }
  beforeEach(() => {
    prepareDom();
    saved = [];
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  // Fails if browsing a harness replaces selected IDs, or choices are keyed by model rather than registered pair ID.
  it('saves independent pairs across harnesses, filters without discarding choices and allows no selection', async () => {
    await mount();
    expect(check('Claude Code · sonnet').getAttribute('aria-checked')).toBe(
      'true',
    );
    await click(check('Claude Code · haiku'));
    await tab('OpenCode');
    await click(check('OpenCode · sol'));
    await click(button(document.body, 'Save'));
    expect(saved).toEqual([
      'claude-sonnet',
      'codex-sol',
      'claude-haiku',
      'opencode-sol',
    ]);
    await tab('Codex');
    expect(check('Codex · sol').getAttribute('aria-checked')).toBe('true');
    await search('unmatched');
    expect(document.body.textContent).toContain('No models match your search.');
    await click(button(document.body, 'Clear search'));
    expect(check('Codex · sol').getAttribute('aria-checked')).toBe('true');
    await tab('Claude Code');
    await click(check('Claude Code · sonnet'));
    await click(check('Claude Code · haiku'));
    await tab('Codex');
    await click(check('Codex · sol'));
    await tab('OpenCode');
    await click(check('OpenCode · sol'));
    expect(document.body.textContent).toContain(
      'No selected models means no scheduled runs for this scenario.',
    );
    await click(button(document.body, 'Save'));
    expect(saved).toEqual([]);
  });

  // Fails if catalog refresh silently drops a saved selection, or only the list checkboxes honor the form's lock.
  it('retains unavailable selected IDs and locks both selection and removal', async () => {
    await mount(true);
    await click(button(document.body, 'Refresh catalog'));
    const removal = document.querySelector(
      'button[aria-label="Remove codex-sol"]',
    );
    expect(removal?.hasAttribute('disabled')).toBe(true);
    expect(document.body.textContent).toContain('Unavailable combination');
    await click(button(document.body, 'Save'));
    expect(saved).toEqual(['claude-sonnet', 'codex-sol']);
  });

  // Fails if shared Tabs drops the vertical orientation and Radix keeps horizontal keyboard navigation.
  it('browses harnesses with vertical arrow keys without changing selected pairs', async () => {
    await mount();
    const first = document.querySelector<HTMLElement>(
      '[role="tab"][aria-label="Claude Code"]',
    );
    if (!first) throw new Error('Claude Code harness missing');
    await act(async () => {
      first.focus();
      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Codex');
    expect(check('Codex · sol').getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Claude Code',
    );
    await click(button(document.body, 'Save'));
    expect(saved).toEqual(['claude-sonnet', 'codex-sol']);
  });
});
