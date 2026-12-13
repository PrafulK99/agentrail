// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ActiveFilterChip } from '@agentrail/ui/components/active-filter-chip';
import { HeatMapTable } from '@agentrail/ui/components/heat-map-table';
import { QuotaBar, QuotaTicks } from '@agentrail/ui/components/quota-meter';
import { SuggestionChip } from '@agentrail/ui/components/suggestion-chip';
import { prepareDom, render } from '../support/render';

let unmount: () => void = () => undefined;

beforeEach(() => prepareDom());
afterEach(() => unmount());

// Fails if dark-mode danger/warning tokens revert to WCAG-failing #f87171 or
// pinkish #ff8383.
it('sets WCAG-passing dark-mode danger and warm amber warning tokens', () => {
  const css = readFileSync(
    resolve(process.cwd(), '../../packages/ui/src/styles/globals.css'),
    'utf8',
  );
  const darkBlock = css.slice(css.indexOf('.dark {'));
  expect(darkBlock).toContain('--color-bg-danger-solid: #dc2626;');
  expect(darkBlock).toContain('--color-text-warning: #fbbf24;');
});

// Fails if QuotaTicks or QuotaBar invert filled vs unfilled tones in dark mode,
// HeatMapTable level 3 loses its dark-surface ink token, or chips revert to
// dark-invisible text-primary.
it('uses dark-safe foreground/fill contrast tokens across meters, heat-map, and chips', async () => {
  const view = await render(
    <div>
      <QuotaTicks used={5} limit={10} aria-label="Monthly quota ticks" />
      <QuotaBar used={5} limit={10} aria-label="Monthly quota bar" />
      <HeatMapTable
        label="Contrast test"
        rowHeading="Item"
        columns={[{ key: 'a', label: 'A' }]}
        rows={[{ key: 'r1', label: 'Row 1' }]}
        cell={() => ({ value: '9', label: '9', level: 3 })}
      />
      <ActiveFilterChip
        filterKey="Status"
        value="Open"
        onRemove={() => undefined}
      />
      <SuggestionChip>Ask a follow-up</SuggestionChip>
    </div>,
  );
  unmount = view.unmount;

  const ticks = [
    ...view.container.querySelectorAll('[data-slot="quota-ticks"] > span'),
  ];
  expect(ticks[0]?.className).toContain('bg-[var(--color-text-primary)]');
  expect(ticks[9]?.className).toContain('bg-[var(--color-border-input)]');

  const bar = view.container.querySelector('[data-slot="quota-bar"]');
  expect(bar?.className).toContain('bg-[var(--color-border-input)]');
  expect(bar?.firstElementChild?.className).toContain(
    'bg-[var(--color-text-primary)]',
  );

  const heatCell = view.container.querySelector('tbody td');
  expect(heatCell?.className).toContain('dark:text-[var(--palette-ink-1000)]');

  const filterChip = view.container.querySelector(
    '[data-slot="active-filter-chip"]',
  );
  const filterChipHtml = filterChip?.innerHTML ?? '';
  expect(filterChipHtml).toContain('text-foreground');
  expect(filterChipHtml).not.toContain('text-primary');
  expect(filterChipHtml).toContain('hover:bg-muted');

  const suggestion = view.container.querySelector(
    '[data-slot="suggestion-chip"]',
  );
  expect(suggestion?.className).toContain('text-foreground');
  expect(suggestion?.className).not.toContain('text-primary');
});
