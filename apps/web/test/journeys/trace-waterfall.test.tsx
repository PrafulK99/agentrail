// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  TraceWaterfall,
  type TraceSpan,
} from '../../features/journeys/trace-waterfall';
import { prepareDom, render } from '../support/render';

beforeAll(prepareDom);

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

const trace: TraceSpan = {
  id: 'journey',
  name: 'Example agent',
  kind: 'agent',
  status: 'done',
  start: 0,
  end: 900,
  children: [
    {
      id: 'surface:web',
      name: 'Web',
      kind: 'subagent',
      status: 'done',
      start: 0,
      end: 900,
      children: [
        {
          id: 'request:web:/pricing',
          name: 'GET /pricing',
          kind: 'tool',
          status: 'done',
          start: 100,
          end: 400,
        },
      ],
    },
  ],
};

function rowsShown(container: HTMLElement) {
  return [...container.querySelectorAll('[role="treeitem"]')].map(
    (row) => row.getAttribute('data-span') ?? '',
  );
}

function press(row: Element, key: string) {
  act(() => {
    row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

// Fails if someone stops ArrowLeft from folding an open parent, or ArrowRight
// from unfolding it, so keyboard readers can no longer collapse the tree.
it('folds and unfolds a span from the keyboard and reports each change', async () => {
  const onCollapsedChange = vi.fn();
  const view = await render(
    <TraceWaterfall root={trace} onCollapsedChange={onCollapsedChange} />,
  );
  unmount = view.unmount;
  const surface = view.container.querySelector('[data-span="surface:web"]');
  if (!surface) throw new Error('No surface row');
  expect(rowsShown(view.container)).toContain('request:web:/pricing');

  press(surface, 'ArrowLeft');
  expect(rowsShown(view.container)).not.toContain('request:web:/pricing');
  expect(surface.getAttribute('aria-expanded')).toBe('false');
  expect(onCollapsedChange).toHaveBeenLastCalledWith(['surface:web']);

  press(surface, 'ArrowRight');
  expect(rowsShown(view.container)).toContain('request:web:/pricing');
  expect(onCollapsedChange).toHaveBeenLastCalledWith([]);
});
