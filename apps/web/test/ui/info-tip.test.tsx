// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { InfoTip } from '@agentrail/ui/components/info-tip';

import { prepareDom, render, settle } from '../support/render';

// Radix's tooltip trigger closes on pointerdown and opens on focus, so a
// click toggle on top of it can undo itself. These are the event orders a
// browser sends for a tap and a mouse click.

let unmount: (() => void) | undefined;

beforeEach(() => {
  prepareDom();
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
});

async function showTip() {
  const shown = await render(
    <InfoTip label="About Quiet">No view or report in 7 days.</InfoTip>,
  );
  unmount = shown.unmount;
  const trigger = shown.container.querySelector('button');
  if (!trigger) throw new Error('No info tip');
  return trigger;
}

async function send(trigger: HTMLButtonElement, steps: readonly string[]) {
  for (const step of steps) {
    act(() => {
      if (step === 'focus') trigger.focus();
      else if (step === 'pointerup')
        document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      else trigger.dispatchEvent(new MouseEvent(step, { bubbles: true }));
    });
  }
  await settle();
}

const tooltip = () => document.querySelector('[role="tooltip"]');

// Fails if someone toggles on click without stopping Radix's own handlers:
// the tap's focus opens the tip and its click shuts it straight away.
it('opens on a tap from shut and stays open', async () => {
  const trigger = await showTip();
  await send(trigger, ['pointerdown', 'pointerup', 'focus', 'click']);
  expect(tooltip()?.textContent).toContain('No view or report in 7 days.');
});

// Fails if Radix's pointerdown close runs before the click toggle, which
// then opens the tip again.
it('shuts on a press while open', async () => {
  const trigger = await showTip();
  await send(trigger, ['pointerdown', 'pointerup', 'focus', 'click']);
  await send(trigger, ['pointerdown', 'pointerup', 'click']);
  expect(tooltip()).toBeNull();
});

// Fails if keyboard focus stops opening the tip, or Enter stops toggling it.
it('opens on keyboard focus and shuts on Enter', async () => {
  const trigger = await showTip();
  await send(trigger, ['focus']);
  expect(tooltip()?.textContent).toContain('No view or report in 7 days.');
  await send(trigger, ['click']);
  expect(tooltip()).toBeNull();
});

// Fails if a mouse click, whose focus comes before pointerup, stops opening
// the tip, or if Escape stops closing one a tap opened.
it('opens on a mouse click and shuts on Escape', async () => {
  const trigger = await showTip();
  await send(trigger, ['pointerdown', 'focus', 'pointerup', 'click']);
  expect(tooltip()?.textContent).toContain('No view or report in 7 days.');
  act(() => {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  await settle();
  expect(tooltip()).toBeNull();
});
