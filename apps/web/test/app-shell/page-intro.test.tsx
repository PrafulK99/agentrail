// @vitest-environment jsdom
import { act } from 'react';
import { beforeAll, expect, it } from 'vitest';
import { PageIntro } from '../../components/layout/page-intro';
import { button, prepareDom, render } from '../support/render';

beforeAll(prepareDom);

function pointer(type: string, x: number, y: number) {
  return Object.assign(
    new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }),
    {
      pointerType: 'mouse',
    },
  );
}

// Fails if leaving the trigger dismisses the card before the pointer can
// reach it, or if keyboard focus and Escape no longer control the tooltip.
it('keeps About available when the pointer enters the card and closes it on Escape', async () => {
  const intro = 'See how agents reached Northwind.';
  const { container, unmount } = await render(
    <PageIntro page="Journeys" intro={intro} />,
  );
  const card = () => document.querySelector('[data-slot="tooltip-content"]');
  try {
    const trigger = button(container, 'About Journeys');
    await act(async () => {
      trigger.dispatchEvent(pointer('pointermove', 5, 5));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    const shown = card();
    expect(shown?.textContent).toContain(intro);
    if (!shown) throw new Error('About tooltip did not open');

    act(() => {
      trigger.dispatchEvent(pointer('pointerout', 5, 8));
      trigger.dispatchEvent(pointer('pointerleave', 5, 8));
    });
    expect(card()).toBe(shown);
    act(() => {
      shown.dispatchEvent(pointer('pointermove', 10, 18));
    });
    expect(card()).toBe(shown);

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(card()).toBeNull();

    act(() => trigger.focus());
    expect(card()?.textContent).toContain(intro);
    expect(trigger.getAttribute('aria-describedby')).toBeTruthy();
    act(() => trigger.blur());
    expect(card()).toBeNull();
  } finally {
    unmount();
  }
});
