// @vitest-environment jsdom
import type { StarterRepository } from '@agentrail/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { repositoryCopy as copy } from '../../features/repositories/copy';
import { RepositoriesPanel } from '../../features/repositories/repositories-panel';

const starters: StarterRepository[] = Array.from({ length: 7 }, (_, index) => ({
  id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  displayName: index === 0 ? 'Acme Rails starter' : `Acme starter ${index}`,
  url: `https://example.com/acme/${index === 1 ? 'acme-inventory' : index}`,
  ref: 'main',
  frameworks: [],
  tags: [],
  isDefault: index === 0,
  state: 'ready',
}));

vi.mock('../../lib/auth/actions', () => ({ reauthenticate: vi.fn() }));
vi.mock('@agentrail/web-auth', () => ({
  useSession: () => ({ user: { id: 'acme-admin' } }),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('page=2&perPage=5'),
}));
vi.mock('../../api/simulations/queries', () => ({
  useStarterRepositories: () => ({ data: starters, isError: false }),
}));
vi.mock('../../api/tags/queries', () => ({
  useAllTags: () => ({ data: [], isError: false }),
}));

// Fails if search skips the typing pause, preserves page 2 after committing,
// or omits the repository name or address from matching.
it.each([
  ['  RAILS  ', 'Acme Rails starter'],
  ['example.com/acme/acme-inventory', 'Acme starter 1'],
])(
  'searches for %s after the typing pause and returns to page one',
  async (search, name) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    window.history.replaceState(null, '', '/repositories?page=2&perPage=5');
    try {
      act(() => root.render(<RepositoriesPanel />));
      expect(container.querySelector('tbody')?.textContent).not.toContain(name);
      const input = container.querySelector<HTMLInputElement>(
        `input[aria-label="${copy.search}"]`,
      );
      if (!input) throw new Error('Repository search input is missing');
      expect(input.parentElement?.querySelector('svg')).not.toBeNull();
      expect(
        Array.from(
          container.querySelectorAll('thead th'),
          (cell) => cell.textContent,
        ),
      ).toEqual(['Repository', 'Framework', 'Tags', 'State']);
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set?.call(input, search);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(input.value).toBe(search);
      expect(window.location.search).toBe('?page=2&perPage=5');
      await act(() => vi.runOnlyPendingTimersAsync());
      const params = new URLSearchParams(window.location.search);
      expect(params.get('q')).toBe(search);
      expect(params.has('page')).toBe(false);
      expect(params.get('perPage')).toBe('5');
      expect(
        Array.from(
          container.querySelectorAll('tbody a'),
          (link) => link.textContent,
        ),
      ).toEqual([name]);
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);
