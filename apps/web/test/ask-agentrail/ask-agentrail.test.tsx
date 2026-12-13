// @vitest-environment jsdom
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest';
import { Home } from 'lucide-react';
import { ChatProvider, useChat } from '../../features/ask-agentrail/chat-state';
import { CoonComposer } from '../../features/ask-agentrail/coon-composer';
import { ApprovalCard } from '../../features/ask-agentrail/approval-card';
import { HomeComposer } from '../../features/home/home-composer';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { AskCoon } from '../../features/ask-agentrail/ask-coon';
import { HomeScreen } from '../../features/home/screen';
import { Markdown } from '@agentrail/ui/components/markdown';

// One chat backend for every describe below: each sets the fields it reads
// in its beforeEach.
const state = vi.hoisted(() => ({
  pathname: '/home',
  conversations: [] as { id: string; title: string }[],
  available: true,
  reason:
    'New chat questions are unavailable. Saved conversations remain readable.',
  mutate: vi.fn(),
  // Asking either answers through mutate alone or, as Home needs, also
  // reports the saved conversation back.
  useAskMutation: (): unknown => undefined,
  pending: false,
  writing: false,
  holdSuccess: false,
  succeed: null as
    null | ((response: { conversation: { id: string } }) => void),
  onSaved: (): void => undefined,
}));
vi.mock('next/font/google', () => ({
  Caveat: () => ({ className: 'font' }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: null }),
}));
vi.mock('../../features/setup/ready-notice', () => ({
  ReadyNotice: () => null,
}));
vi.mock('../../features/ask-agentrail/coon-thread', () => ({
  CoonThread: () => <div>Thread</div>,
}));
vi.mock('next/image', () => ({
  default: () => null,
}));
vi.mock('../../lib/auth/actions', () => ({
  reauthenticate: vi.fn(),
}));
vi.mock('../../lib/organization-context', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrganization: () => ({
    organization: { id: 'northwind', name: 'Northwind' },
    workspace: { id: 'northwind-workspace', name: 'Northwind' },
    role: 'admin',
  }),
}));
vi.mock('../../api/ask-agentrail/queries', () => ({
  useConversations: () => ({
    data: {
      pages: [
        {
          items: state.conversations,
          availability: state.available
            ? { available: true }
            : { available: false, reason: state.reason },
        },
      ],
    },
  }),
  useConversationEvents: () => ({
    data: { items: state.writing ? [{ kind: 'question' }] : [] },
  }),
}));
vi.mock('../../api/ask-agentrail/mutations', () => ({
  useAskMutation: () => state.useAskMutation(),
  useStopMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useDecideCardMutation: () => ({
    isPending: false,
    isError: false,
    mutate: vi.fn(),
  }),
}));
vi.mock('../../api/simulations/queries', () => ({
  useRunHeader: vi.fn(),
  useRunAttempts: vi.fn(),
}));
vi.mock('../../api/ask-agentrail/channel', () => ({
  useConversationChannel: (
    _id: unknown,
    _writing: unknown,
    onSaved: () => void,
  ) => {
    state.onSaved = onSaved;
    return { text: '', area: null, error: null };
  },
}));

describe('asking while unavailable', () => {
  function Composers() {
    const chat = useChat();
    const [value, setValue] = useState('Why did Northwind’s last run fail?');
    const inputRef = useRef<HTMLInputElement>(null);
    return (
      <>
        <CoonComposer
          page={{ label: 'Home', icon: Home }}
          value={value}
          onValueChange={setValue}
        />
        <HomeComposer
          value={value}
          onValueChange={setValue}
          onSubmit={chat.ask}
          sending={false}
          canAsk={chat.canAsk}
          unavailableReason={chat.unavailableReason}
          flashKey={0}
          inputRef={inputRef}
        />
        <button onClick={() => chat.ask(value)}>Ask directly</button>
        <button onClick={() => chat.showConversation('northwind-conversation')}>
          Read saved
        </button>
        <ApprovalCard
          conversationId="northwind-conversation"
          approved={undefined}
          run={undefined}
          card={{
            kind: 'card',
            id: 'northwind-card',
            title: 'Create Northwind topic',
            fields: [{ label: 'Name', value: 'Coffee' }],
          }}
        />
        <output>{chat.conversationId}</output>
      </>
    );
  }

  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    state.pathname = '/home';
    state.conversations = [
      { id: 'northwind-conversation', title: 'Northwind saved question' },
    ];
    state.useAskMutation = () => ({
      isPending: false,
      isError: false,
      mutate: state.mutate,
      reset: vi.fn(),
    });
    // The auto-approve switch measures itself, which jsdom cannot.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.available = false;
    state.mutate.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function buttonNamed(text: string): HTMLButtonElement {
    const button = [...container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === text,
    );
    if (!button) throw new Error(`Missing button: ${text}`);
    return button;
  }

  // Fails if availability stops gating either composer or the shared ask action,
  // or if reading an existing conversation becomes gated with execution.
  it('disables asking with the API reason while saved conversations can still open', () => {
    act(() =>
      root.render(
        <ChatProvider>
          <Composers />
        </ChatProvider>,
      ),
    );
    // Both composers have a named Send control; no paid request can start.
    const namedButtons = [
      ...container.querySelectorAll<HTMLButtonElement>('button[aria-label]'),
    ];
    expect(namedButtons).toHaveLength(2);
    expect(namedButtons.every((button) => button.disabled)).toBe(true);
    expect(container.textContent).toContain(state.reason);
    expect(container.textContent).toContain('Create Northwind topic');
    const decisions = [...container.querySelectorAll('button')].filter(
      (button) => ['Approve', 'Reject'].includes(button.textContent),
    );
    expect(decisions).toHaveLength(2);
    expect(decisions.every((button) => button.disabled)).toBe(true);
    expect(container.querySelector('textarea')?.disabled).toBe(true);
    act(() => buttonNamed('Ask directly').click());
    expect(state.mutate).not.toHaveBeenCalled();
    act(() => buttonNamed('Read saved').click());
    expect(container.querySelector('output')?.textContent).toBe(
      'northwind-conversation',
    );
    // A refreshed availability response enables both composers again.
    state.available = true;
    act(() =>
      root.render(
        <ChatProvider>
          <Composers />
        </ChatProvider>,
      ),
    );
    expect(
      [
        ...container.querySelectorAll<HTMLButtonElement>('button[aria-label]'),
      ].every((button) => !button.disabled),
    ).toBe(true);
    act(() => buttonNamed('Ask directly').click());
    expect(state.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('Coon on Home', () => {
  function Probe() {
    const chat = useChat();
    return (
      <>
        <output>{chat.open ? 'open' : 'closed'}</output>
        <button
          type="button"
          onClick={() =>
            chat.ask('Why did the last run fail?', { dock: false })
          }
        >
          Ask on the page
        </button>
        <button type="button" onClick={chat.openWindow}>
          Open panel
        </button>
        <AskCoon />
      </>
    );
  }

  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    state.conversations = [];
    state.available = true;
    state.useAskMutation = () => ({
      isPending: state.pending,
      isError: false,
      mutate: (
        _body: unknown,
        options?: {
          onSuccess?: (response: { conversation: { id: string } }) => void;
        },
      ) => {
        state.mutate();
        state.pending = true;
        const succeed = () =>
          options?.onSuccess?.({ conversation: { id: 'conv-home' } });
        if (state.holdSuccess) state.succeed = options?.onSuccess ?? null;
        else succeed();
      },
      reset: vi.fn(),
    });
    // The auto-approve switch measures itself, which jsdom cannot.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    state.pathname = '/home';
    state.pending = false;
    state.writing = false;
    state.holdSuccess = false;
    state.succeed = null;
    state.mutate.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function buttonNamed(text: string): HTMLButtonElement {
    const button = [...container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === text,
    );
    if (!button) throw new Error(`Missing button: ${text}`);
    return button;
  }

  function render() {
    act(() => {
      root.render(
        <TooltipProvider>
          <ChatProvider>
            <Probe />
          </ChatProvider>
        </TooltipProvider>,
      );
    });
  }

  // Fails if Home renders the launcher or the docked panel, or if a question
  // asked with the page's composer opens that panel.
  it('hides Coon on Home and keeps a question asked there off the panel', () => {
    render();
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('[aria-label="Ask Coon"]')).toBeNull();

    act(() => buttonNamed('Ask on the page').click());
    expect(state.mutate).toHaveBeenCalledTimes(1);
    expect(container.querySelector('output')?.textContent).toBe('closed');
    expect(container.querySelector('aside')).toBeNull();

    act(() => buttonNamed('Open panel').click());
    expect(container.querySelector('output')?.textContent).toBe('open');
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('[aria-label="Ask Coon"]')).toBeNull();

    state.pathname = '/analytics';
    render();
    expect(container.querySelector('aside[aria-label="Coon"]')).not.toBeNull();
  });

  function inputNamed(label: string): HTMLInputElement {
    const input = container.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`,
    );
    if (!input) throw new Error(`Missing input: ${label}`);
    return input;
  }

  function showHome(home: boolean) {
    act(() => {
      root.render(
        <TooltipProvider>
          <ChatProvider>
            {home ? <HomeScreen /> : <p>Elsewhere</p>}
          </ChatProvider>
        </TooltipProvider>,
      );
    });
  }

  function typeQuestion(value: string) {
    const input = inputNamed('Ask Agentrail');
    act(() => {
      Reflect.set(HTMLInputElement.prototype, 'value', value, input);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  // Fails if Home keeps the open conversation in state that dies with the page,
  // so coming back shows the greeting while the chat still holds the answer.
  it('keeps the Home conversation when the page is left and opened again', () => {
    showHome(true);
    typeQuestion('Why did the last run fail?');
    act(() => {
      inputNamed('Ask Agentrail').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    expect(container.textContent).toContain('New chat');
    expect(container.textContent).toContain('Thread');

    showHome(false);
    expect(container.textContent).not.toContain('New chat');
    showHome(true);
    expect(container.textContent).toContain('New chat');
    expect(container.textContent).toContain('Thread');

    act(() => buttonNamed('New chat').click());
    expect(container.textContent).toContain('Hello there');
    expect(container.textContent).not.toContain('Thread');
  });

  // Fails if the first question replaces the composer, so Enter leaves the field.
  it('keeps the Home field focused after the first question', () => {
    showHome(true);
    const input = inputNamed('Ask Agentrail');
    act(() => input.focus());
    typeQuestion('Why did the last run fail?');
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    expect(container.textContent).toContain('Thread');
    expect(document.activeElement).toBe(input);
  });

  function submitQuestion(value: string) {
    typeQuestion(value);
    act(() => {
      inputNamed('Ask Agentrail').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
  }

  // Fails if New chat is undone by the question that was still being sent, so
  // Stop stays on the greeting and the next question cannot be asked.
  it('keeps New chat when the question it replaced is still being sent', () => {
    state.holdSuccess = true;
    showHome(true);
    submitQuestion('Why did the last run fail?');
    expect(container.textContent).toContain('New chat');

    act(() => buttonNamed('New chat').click());
    state.pending = false;
    state.writing = true;
    act(() => {
      state.succeed?.({ conversation: { id: 'conv-home' } });
    });
    showHome(true);
    expect(container.textContent).toContain('Hello there');
    expect(container.textContent).not.toContain('Stop');

    submitQuestion('A fresh question');
    expect(state.mutate).toHaveBeenCalledTimes(2);
  });

  function SeenProbe() {
    const chat = useChat();
    return (
      <>
        <output>{chat.unseen ? 'unseen' : 'seen'}</output>
        <button
          type="button"
          onClick={() => chat.ask('Hello', { dock: false })}
        >
          Ask here
        </button>
      </>
    );
  }

  // Fails if an answer read on Home is marked unseen, so the raccoon shows a
  // new-answer dot for something the person already has on the page.
  it('marks an answer unseen only once Home is no longer showing it', () => {
    act(() => {
      root.render(
        <TooltipProvider>
          <ChatProvider>
            <SeenProbe />
          </ChatProvider>
        </TooltipProvider>,
      );
    });
    act(() => buttonNamed('Ask here').click());
    act(() => state.onSaved());
    expect(container.querySelector('output')?.textContent).toBe('seen');

    state.pathname = '/analytics';
    act(() => {
      root.render(
        <TooltipProvider>
          <ChatProvider>
            <SeenProbe />
          </ChatProvider>
        </TooltipProvider>,
      );
    });
    act(() => state.onSaved());
    expect(container.querySelector('output')?.textContent).toBe('unseen');
  });
});

describe('answers and spend', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    state.pathname = '/home';
    state.conversations = [];
    state.available = true;
    state.useAskMutation = () => ({
      isPending: false,
      isError: false,
      mutate: state.mutate,
      reset: vi.fn(),
    });
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  // Fails if someone renders the live answer without completing it: a link
  // still arriving showed as "[Compare companies…](/workflows?workflow=…)"
  // until the answer ended (prod, 2026-11-17).
  it('shows a link still being written as its words alone', () => {
    act(() =>
      root.render(
        <Markdown streaming>
          {'Started the run. See [Compare companies](/workflows?workflow=01a1'}
        </Markdown>,
      ),
    );
    expect(container.textContent).toBe(
      'Started the run. See Compare companies',
    );
  });

  // Fails if someone drops the schedule card's spend line: "SAMPLES 1 → 2"
  // doubled every run the schedule makes and showed no spend (prod,
  // 2026-11-17), or writes the measured average unrounded.
  it('shows the runs a schedule change adds each day, at the measured spend of one run', () => {
    act(() =>
      root.render(
        // The card reads the chat it sits in.
        <ChatProvider>
          <ApprovalCard
            conversationId="01a1e8a2-0000-7000-8000-000000000001"
            approved={undefined}
            run={undefined}
            card={{
              kind: 'card',
              id: '01a1e8a2-0000-7000-8000-000000000002',
              title: 'Change the simulation schedule',
              fields: [{ label: 'Samples', value: '2', before: '1' }],
              spend: {
                days: 30,
                every: 'day',
                pairs: [
                  {
                    agent: 'claude-code',
                    model: 'claude-sonnet-5-5',
                    runs: 3,
                    pricedRuns: 17,
                    perRunUsd: '0.374999',
                  },
                ],
              },
            }}
          />
        </ChatProvider>,
      ),
    );
    const text = container.textContent;
    expect(text).toContain('Adds model runs · 3 more runs a day');
    expect(text).toContain('More runs a day');
    expect(text).toContain('$0.37 a run · last 30 days, 17 priced runs');
  });
});
