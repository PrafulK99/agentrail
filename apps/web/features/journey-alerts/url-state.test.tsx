// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';

let mockPathname = '/alerts';
let mockSearch = '';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

function ChildReader() {
  const params = useLocationSearch();
  return <output data-testid="child-search">{params.toString()}</output>;
}

function Harness({ showChild = false }: { showChild?: boolean }) {
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  return (
    <div>
      <output data-testid="search">{params.toString()}</output>
      {showChild ? <ChildReader /> : null}
      <button
        type="button"
        onClick={() => replace({ stop: 'stop-1', job: undefined })}
      >
        Pick stop
      </button>
    </div>
  );
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  mockPathname = '/alerts';
  mockSearch = '';
  window.history.replaceState(null, '', '/alerts');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// This test fails if useLocationSearch ignores shallow replaceSearchParams
// writes or if a prior shallow write permanently overrides subsequent Next.js
// navigations to a new pathname or search query.
describe('useLocationSearch', () => {
  it('applies shallow updates and yields to subsequent Next.js navigations', () => {
    act(() => root.render(<Harness />));
    expect(container.querySelector('[data-testid="search"]')?.textContent).toBe(
      '',
    );

    const button = container.querySelector('button');
    if (!button) throw new Error('Expected Pick stop button.');
    act(() => button.click());
    expect(container.querySelector('[data-testid="search"]')?.textContent).toBe(
      'stop=stop-1',
    );

    // A newly mounted child reader must see the active shallow write too.
    act(() => root.render(<Harness showChild />));
    expect(
      container.querySelector('[data-testid="child-search"]')?.textContent,
    ).toBe('stop=stop-1');

    // Next.js Link navigation to /analytics?view=agent-tools must win over the
    // previous shallow write on /alerts.
    mockPathname = '/analytics';
    mockSearch = 'view=agent-tools';
    window.history.pushState(null, '', '/analytics?view=agent-tools');
    act(() => root.render(<Harness />));
    expect(container.querySelector('[data-testid="search"]')?.textContent).toBe(
      'view=agent-tools',
    );

    // Switching back on the same pathname via Next.js Link (/analytics) must
    // also update cleanly.
    mockSearch = '';
    window.history.pushState(null, '', '/analytics');
    act(() => root.render(<Harness />));
    expect(container.querySelector('[data-testid="search"]')?.textContent).toBe(
      '',
    );
  });
});
