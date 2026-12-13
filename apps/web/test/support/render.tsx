import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from '@tanstack/react-query';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import { vi } from 'vitest';

// What every jsdom screen test shares: a DOM React can act in, a page
// rendered under a fresh query cache, and ways to let its answers settle.

// A page under a fresh cache, with the providers the screens need.
export async function render(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>{node}</TooltipProvider>
      </QueryClientProvider>,
    );
    await Promise.resolve();
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

// Lets every pending answer and the renders it causes settle: each round
// commits what the last one's answers changed.
export async function settle() {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
  }
}

export function prepareDom() {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  // Query results reach components on a microtask rather than a timer, so a
  // test settles them without waiting on the clock, real or fake.
  notifyManager.setScheduler(queueMicrotask);
  // jsdom has no layout; tooltips and selects only need to be able to ask.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  }));
}

/** A control's words, leaving out a dialog button's key hint (Esc, ⌘↵). */
export function controlText(element: Element) {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) return '';
  for (const hint of copy.querySelectorAll('kbd')) hint.remove();
  return copy.textContent.trim();
}

export function button(container: HTMLElement, name: string) {
  const found = [...container.querySelectorAll('button, a')].find(
    (one) =>
      controlText(one) === name || one.getAttribute('aria-label') === name,
  );
  if (!(found instanceof HTMLElement)) throw new Error(`no control ${name}`);
  return found;
}

export async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();
  });
}
