// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { TrendChart } from '@agentrail/ui/components/chart';
import { prepareDom } from '../support/render';

describe('TrendChart legend', () => {
  // Fails if the legend lists a line marked out of it again (Codex's dashed
  // low-sample line as a second entry), drops a line's icon, or goes back
  // inside the plot's image role, where a screen reader never reads it.
  it('names each line once, with its icon, outside the plot image', () => {
    prepareDom();
    const page = document.createElement('div');
    document.body.append(page);
    const root = createRoot(page);
    try {
      act(() =>
        root.render(
          <TrendChart
            label="Organic choice over time"
            formatValue={(value) => `${String(value)}%`}
            points={[
              { label: 'Nov 23', values: { codex: 40, 'codex:low': 40 } },
            ]}
            series={[
              {
                key: 'codex',
                label: 'codex · gpt-6.1-sol',
                color: 1,
                icon: <span data-testid="codex-logo" />,
              },
              {
                key: 'codex:low',
                label: 'codex · gpt-6.1-sol · low sample',
                color: 1,
                dashed: true,
                inLegend: false,
              },
            ]}
          />,
        ),
      );
      const entries = [...page.querySelectorAll('li')];
      expect(entries.map((entry) => entry.textContent)).toEqual([
        'codex · gpt-6.1-sol',
      ]);
      expect(
        entries[0]?.querySelector('[data-testid="codex-logo"]'),
      ).not.toBeNull();
      expect(entries[0]?.closest('[role="img"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      page.remove();
    }
  });
});
