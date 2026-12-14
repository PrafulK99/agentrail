// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  SpanTimeline,
  type TimelineNode,
} from '../../features/journeys/span-timeline';
import { prepareDom, render } from '../support/render';

beforeAll(prepareDom);

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

const timelineRoot: TimelineNode = {
  id: 'journey',
  name: 'Example agent',
  role: 'journey',
  status: 'ok',
  startMs: 0,
  endMs: 900,
  children: [
    {
      id: 'surface:web',
      name: 'Web',
      role: 'surface',
      status: 'ok',
      startMs: 0,
      endMs: 900,
      children: [
        {
          id: 'request:web:/pricing',
          name: 'GET /pricing',
          role: 'request',
          status: 'ok',
          startMs: 100,
          endMs: 400,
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

// Fails if someone stops ArrowLeft from folding an open parent, ArrowRight
// from unfolding it, or Enter from selecting a row.
it('folds, unfolds, and selects timeline rows from the keyboard', async () => {
  const onCollapsedChange = vi.fn();
  const onSelect = vi.fn();
  const view = await render(
    <SpanTimeline
      root={timelineRoot}
      title="Journey timeline"
      columnHeading="Step"
      playheadMs={450}
      onSelect={onSelect}
      onCollapsedChange={onCollapsedChange}
    />,
  );
  unmount = view.unmount;

  const surface = view.container.querySelector('[data-span="surface:web"]');
  if (!surface) throw new Error('No surface row');
  expect(rowsShown(view.container)).toContain('request:web:/pricing');
  expect(view.container.querySelector('[data-playhead="true"]')).not.toBeNull();

  press(surface, 'ArrowLeft');
  expect(rowsShown(view.container)).not.toContain('request:web:/pricing');
  expect(surface.getAttribute('aria-expanded')).toBe('false');
  expect(onCollapsedChange).toHaveBeenLastCalledWith(['surface:web']);

  press(surface, 'ArrowRight');
  expect(rowsShown(view.container)).toContain('request:web:/pricing');
  expect(onCollapsedChange).toHaveBeenLastCalledWith([]);

  press(surface, 'Enter');
  expect(onSelect).toHaveBeenCalledWith('surface:web');
});
