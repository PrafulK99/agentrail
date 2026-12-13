import { expect, it } from 'vitest';
import {
  tourCardSide,
  tourKeyAction,
  tourScrollOptions,
} from '@agentrail/ui/components/tour-spotlight';

const key = (
  name: string,
  extra: { shiftKey?: boolean; target?: EventTarget | null } = {},
) =>
  tourKeyAction(
    {
      key: name,
      shiftKey: extra.shiftKey ?? false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      target: extra.target ?? null,
    },
    true,
  );

// Fails if a stop only nudges into view instead of scrolling to the centre.
it('scrolls a tour stop to the centre of the page', () => {
  expect(tourScrollOptions(false)).toEqual({
    behavior: 'smooth',
    block: 'center',
    inline: 'center',
  });
  expect(tourScrollOptions(true).behavior).toBe('auto');
});

// Fails if Enter, Space or → do not advance, or Shift+Enter and ← do not go back.
it('moves the tour from the keyboard', () => {
  expect(key('Enter')).toBe('next');
  expect(key(' ')).toBe('next');
  expect(key('ArrowRight')).toBe('next');
  expect(key('ArrowLeft')).toBe('back');
  expect(key('Enter', { shiftKey: true })).toBe('back');
  expect(key('Escape')).toBe('dismiss');
  expect(
    key('Enter', {
      target: { tagName: 'BUTTON', type: 'submit' } as unknown as EventTarget,
    }),
  ).toBeNull();
  expect(
    tourKeyAction(
      {
        key: 'ArrowLeft',
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        target: null,
      },
      false,
    ),
  ).toBeNull();
});

// Fails if the home composer, which fills the column, still opens the card off the right edge.
it('places the card under a column-width target', () => {
  const wide = { top: 80, left: 240, width: 760, height: 72 };
  expect(tourCardSide(wide, 'right', 1280)).toBe('bottom');
  expect(
    tourCardSide({ top: 80, left: 240, width: 160, height: 32 }, 'right', 1280),
  ).toBe('right');
});
