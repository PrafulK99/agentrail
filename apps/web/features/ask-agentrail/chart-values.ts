import { formatUsd, type ChartUnit } from '@agentrail/contracts';

// A chart's values read as the pages they come from write them: shares as the
// analytics pages do, dollars and tokens as Executions does.

const count = new Intl.NumberFormat('en-US');
const share = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 0,
});
const tokens = new Intl.NumberFormat('en', { notation: 'compact' });

export function formatChartValue(unit: ChartUnit, value: number): string {
  switch (unit) {
    case 'count':
      return count.format(value);
    case 'share':
      return share.format(value);
    case 'usd':
      return formatUsd(value);
    case 'tokens':
      return tokens.format(value);
    case 'seconds':
      return value < 60
        ? `${value.toFixed(value < 10 ? 1 : 0)} s`
        : `${(value / 60).toFixed(1)} min`;
  }
}
