// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@agentrail/ui/components/tooltip';
import {
  CompetitorScoreboard,
  type Brand,
  type Comparison,
  type FunnelSort,
} from '../../features/simulation-analytics/competitor-scoreboard';
import { prepareDom } from '../support/render';

const rate = (count: number, runs: number, narrow = true) => ({
  count,
  runs,
  share: runs === 0 ? null : count / runs,
  interval: narrow ? { low: 0.1, high: 0.3 } : { low: 0, high: 0.9 },
});
const funnel = (
  discovered: number,
  mentioned: number,
  chosen: number,
  runs: number,
  narrow = true,
) => ({
  discovered: rate(discovered, runs),
  visitedDocs: rate(discovered, runs),
  mentioned: rate(mentioned, runs),
  usedInCode: rate(mentioned, runs),
  chosen: rate(chosen, runs, narrow),
});
const brand = (
  fields: Partial<Brand> & Pick<Brand, 'key' | 'kind'>,
): Brand => ({
  name: null,
  archived: false,
  funnel: funnel(0, 0, 0, 0),
  chosenShare: [],
  discoveredShare: [],
  largestDrop: null,
  ...fields,
});
// Northwind against Contoso and Fabrikam over 20 runs: Northwind found in
// 10 (50%), mentioned in 8 (40%), chosen in 5 (25%), a 25-point drop.
// Rivals pooled over 40 runs: found 16 (40%), mentioned 14 (35%), chosen 4
// (10%), a 30-point drop.
const northwind = brand({
  key: 'northwind.example.com',
  kind: 'workspace_product',
  name: 'Northwind',
  funnel: funnel(10, 8, 5, 20),
  chosenShare: [
    { ...rate(1, 10), period: '2026-11-16T00:00:00.000Z' },
    { ...rate(4, 10), period: '2026-11-23T00:00:00.000Z' },
  ],
});
const northwindUnfound = brand({
  key: 'northwind-cli.example.com',
  kind: 'workspace_product',
  name: 'Northwind CLI',
  funnel: funnel(0, 0, 0, 20),
});
const contoso = brand({
  key: 'contoso.example.com',
  kind: 'competitor',
  name: 'Contoso',
  funnel: funnel(6, 5, 3, 20),
  discoveredShare: [
    { ...rate(2, 10), period: '2026-11-16T00:00:00.000Z' },
    { ...rate(4, 10), period: '2026-11-23T00:00:00.000Z' },
  ],
  largestDrop: { stage: 'usedInCode', percentagePoints: -4.7 },
});
const fabrikam = brand({
  key: 'fabrikam.example.com',
  kind: 'competitor',
  name: 'Fabrikam',
  // Chosen in 2 of only 4 judged runs: a high pick rate on few runs.
  funnel: { ...funnel(10, 9, 0, 20), chosen: rate(2, 4, false) },
});
const comparison: Comparison = {
  brands: [northwind, northwindUnfound, contoso, fabrikam],
  rivals: funnel(16, 14, 4, 40),
  granularity: 'week',
  headToHead: [
    {
      productKey: 'northwind.example.com',
      competitorKey: 'contoso.example.com',
      won: 3,
      lost: 1,
      neither: 0,
    },
  ],
  reasons: [],
  nextCursor: null,
};

// Northwind's month filter: Monday 16 November to Tuesday 8 December. Runs
// were judged only in the first two weeks.
const FROM = '2026-11-16T00:00:00.000Z';
const TO = '2026-12-08T15:00:00.000Z';

describe('the Competitors tab', () => {
  let root: Root;
  let page: HTMLDivElement;
  beforeEach(() => {
    prepareDom();
    page = document.createElement('div');
    document.body.append(page);
    root = createRoot(page);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });
  function render({
    sort = 'chosen',
    hidden = 0,
    showInactive = false,
    setShowInactive = vi.fn(),
  }: {
    sort?: FunnelSort;
    hidden?: number;
    showInactive?: boolean;
    setShowInactive?: (show: boolean) => void;
  } = {}) {
    act(() =>
      root.render(
        <TooltipProvider>
          <CompetitorScoreboard
            report={comparison}
            brands={comparison.brands}
            hidden={hidden}
            showInactive={showInactive}
            setShowInactive={setShowInactive}
            sort={sort}
            setSort={vi.fn()}
            reasons={[]}
            from={FROM}
            to={TO}
          />
        </TooltipProvider>,
      ),
    );
  }

  // Fails if the tapered 3-stage SVG funnel reverts to a micro-table, drops
  // stage transitions from its one accessible summary, exposes duplicate
  // visual children to assistive technology, or overclaims in the empty
  // reasons notice.
  it('draws the 3-stage tapered hero funnel with one accessible summary and honest reasons empty state', () => {
    render();
    const funnelFigure = page.querySelector('[data-slot="hero-funnel"]');
    expect(funnelFigure?.getAttribute('role')).toBe('img');
    expect(funnelFigure?.getAttribute('aria-label')).toBe(
      'Found 10, Mentioned 8 (−20% from Found), Chosen 5 (−38% from Mentioned)',
    );
    expect(
      [...(funnelFigure?.children ?? [])].every(
        (child) => child.getAttribute('aria-hidden') === 'true',
      ),
    ).toBe(true);
    expect(funnelFigure?.querySelector('svg path')).not.toBeNull();
    expect(funnelFigure?.textContent).toContain('−20%');
    expect(funnelFigure?.textContent).toContain('−38%');
    const kpi = [...page.querySelectorAll('[data-slot="kpi-cell"]')].find(
      (cell) => cell.textContent.startsWith('Found → chosen'),
    );
    expect(kpi?.textContent).toContain('−12.5 pts');
    expect(kpi?.textContent).toContain('vs −30.0 pts rivals');
    expect(page.querySelector('h2')?.textContent).toBe(
      'Agents found you 10 times but chose you only 5.',
    );
    expect(page.textContent).toContain('No reasons quoted this period');
    expect(page.textContent).toContain(
      'No reasons were quoted for rival choices in this period.',
    );
  });

  // Fails if a competitor card reverts from its funnel-shape curve across
  // stages to weekly discovery, drops its largest-drop footnote, opens an
  // inspector, or stops showing all five stage percentages when the curve
  // is pointed at or focused.
  it('shows each active competitor’s funnel-shape curve, its stages on focus, and largest drop, opening nothing', async () => {
    render();
    const cards = page.querySelector('section[aria-label="Competitors"]');
    expect(
      cards?.querySelector(
        '[aria-label="Contoso across the funnel: Discovered 30.0%, Visited docs 30.0%, Mentioned 25.0%, Used in code 25.0%, Chosen 15.0%"]',
      ),
    ).not.toBeNull();
    expect(cards?.textContent).toContain('Used in code −4.7');
    expect(cards?.querySelector('ul button')).toBeNull();
    expect(page.querySelector('tbody button')).toBeNull();

    const curve = cards?.querySelector<HTMLElement>(
      '[data-funnel-curve="contoso.example.com"]',
    );
    await act(async () => {
      curve?.focus();
      await Promise.resolve();
    });
    const stages = document.querySelector(
      '[data-funnel-tooltip="contoso.example.com"]',
    );
    expect(
      [...(stages?.querySelectorAll('dt') ?? [])].map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent,
      ]),
    ).toEqual([
      ['Discovered', '30.0%'],
      ['Visited docs', '30.0%'],
      ['Mentioned', '25.0%'],
      ['Used in code', '25.0%'],
      ['Chosen', '15.0%'],
    ]);
  });

  // Fails if the funnel footer mislabels inactive toggles as active expansion,
  // cannot expand/collapse >5 active competitors with "Show fewer", returns
  // toggles to the header, repeats Head-to-head per-row counts, or stops
  // listing chosen share as one row per product over the filter's whole
  // range (it once ended at the last week with runs, Nov 23).
  it('separates active and inactive footer toggles, uses a shared Head-to-head legend, and lists chosen share per product over the filter', () => {
    const setShowInactive = vi.fn();
    render({ hidden: 6, showInactive: false, setShowInactive });
    const funnelSection = page.querySelector('#competitor-funnel');
    const footer = funnelSection?.querySelector('[data-slot="funnel-footer"]');
    // Only 2 active competitors (<= 5): must show "Show 6 with no activity", not "Show all 2 active competitors".
    expect(footer?.textContent).toBe('Show 6 with no activity');
    expect(
      funnelSection?.querySelector('[data-slot="card-header"]')?.textContent,
    ).not.toContain('no activity');
    expect(funnelSection?.textContent).toContain(
      'Not found by agents in this period',
    );
    act(() => {
      footer?.querySelector('button')?.click();
    });
    expect(setShowInactive).toHaveBeenCalledWith(true);

    // With 6 active competitors (> 5), active expansion and "Show fewer" work independently.
    const sixActive = [
      northwind,
      ...Array.from({ length: 6 }, (_, index) =>
        brand({
          key: `rival-${String(index)}.example.com`,
          kind: 'competitor',
          name: `Rival ${String(index + 1)}`,
          funnel: funnel(6 - index, 5 - index, 1, 20),
        }),
      ),
    ];
    act(() =>
      root.render(
        <TooltipProvider>
          <CompetitorScoreboard
            report={{ ...comparison, brands: sixActive }}
            brands={sixActive}
            hidden={4}
            showInactive={false}
            setShowInactive={vi.fn()}
            sort="chosen"
            setSort={vi.fn()}
            reasons={[]}
            from={FROM}
            to={TO}
          />
        </TooltipProvider>,
      ),
    );
    const foldedFooter = page.querySelector(
      '#competitor-funnel [data-slot="funnel-footer"]',
    );
    const buttons = () =>
      [...(foldedFooter?.querySelectorAll('button') ?? [])].map(
        (button) => button.textContent,
      );
    expect(buttons()).toEqual([
      'Show all 6 active competitors',
      'Show 4 with no activity',
    ]);
    act(() => {
      foldedFooter?.querySelector('button')?.click();
    });
    expect(buttons()).toEqual(['Show fewer', 'Show 4 with no activity']);
    act(() => {
      foldedFooter?.querySelector('button')?.click();
    });
    expect(buttons()).toEqual([
      'Show all 6 active competitors',
      'Show 4 with no activity',
    ]);

    // Head-to-head shows rival logo + one shared You · Neither · Them legend.
    render();
    const legend = page.querySelector('[aria-label="Head-to-head legend"]');
    expect(legend?.textContent).toBe('YouNeitherThem');
    expect(page.textContent).toContain('vs Contoso');
    expect(page.textContent).toContain('75%');
    expect(page.textContent).toContain('won · 3–1–0');

    // Chosen share by week is a table: one row per own product with its
    // name, a sparkline and its latest share, over the filter's whole range.
    const chosen = page
      .querySelector('tr[data-chosen-share]')
      ?.closest('[data-slot="card"]');
    expect(chosen?.textContent).toContain('Your products, Nov 16 – Dec 8');
    expect(
      [...page.querySelectorAll('tr[data-chosen-share]')].map((row) => [
        ...[...row.querySelectorAll('td')].map((cell) => cell.textContent),
      ]),
    ).toEqual([
      ['NNorthwindnorthwind.example.com', '', '40%'],
      ['NNorthwind CLInorthwind-cli.example.com', '', '—'],
    ]);
    expect(
      page.querySelector(
        '[aria-label="Northwind chosen share over time, latest 40%"]',
      ),
    ).not.toBeNull();
    expect(page.querySelector('[data-slot="weekly-product-card"]')).toBeNull();
  });

  // Fails if a sort stops reordering the competitors, or a row whose share
  // has a wide interval loses its "few runs" tag.
  it.each([
    ['chosen', ['Contoso', 'Fabrikam']],
    ['pickRate', ['Fabrikam', 'Contoso']],
    ['found', ['Fabrikam', 'Contoso']],
    ['mentioned', ['Fabrikam', 'Contoso']],
  ] as const)('sorts Northwind’s rivals by %s', (sort, order) => {
    render({ sort });
    const rows = [...page.querySelectorAll('tbody tr')]
      .map((row) => row.textContent)
      .filter((text) => text.includes('Contoso') || text.includes('Fabrikam'));
    expect(
      rows.map((text) => (text.includes('Contoso') ? 'Contoso' : 'Fabrikam')),
    ).toEqual(order);
    expect(rows.find((text) => text.includes('Fabrikam'))).toContain(
      'few runs',
    );
    expect(rows.find((text) => text.includes('Contoso'))).not.toContain(
      'few runs',
    );
  });
});
