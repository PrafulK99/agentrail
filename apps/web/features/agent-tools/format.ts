import type {
  AgentToolHealthList,
  AgentToolSummary,
  AgentToolUsage,
} from '@agentrail/contracts';
import type { TrendPoint, TrendSeries } from '@agentrail/ui/components/chart';
import { agentToolsCopy as copy } from './copy';

const NONE = '—';

export function count(value: number) {
  return value.toLocaleString('en-US');
}

const compactNumber = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** A count in a tab or badge: "0", "940", "53.9k", "1.2M". */
export function compactCount(value: number) {
  return compactNumber.format(value).replace('K', 'k');
}

/** Calls across MCP, WebMCP, CLI and API. */
export function totalCalls(counts: AgentToolSummary['surfaceCounts']) {
  return counts.mcp + counts.webmcp + counts.cli + counts.api;
}

const wholePercent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 0,
});
const finePercent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
});

/** A share in whole percent, one decimal under 1%, and "<0.1%" below that, so a share above nothing never reads "0%". */
export function sharePercent(rate: number) {
  if (rate > 0 && rate < 0.0005) return '<0.1%';
  return (rate > 0 && rate < 0.01 ? finePercent : wholePercent).format(rate);
}

export function percentage(rate: number | null) {
  return rate === null ? NONE : `${(rate * 100).toFixed(1)}%`;
}

export function milliseconds(value: number | null) {
  if (value === null) return NONE;
  if (value < 1000) return `${String(Math.round(value))}ms`;
  return `${(value / 1000).toFixed(value < 10_000 ? 2 : 1)}s`;
}

const BYTE_UNITS = ['kilobyte', 'megabyte', 'gigabyte'] as const;

/** A size as "820 B", "4.2 kB", "1.3 MB". */
export function bytes(value: number | null) {
  if (value === null) return NONE;
  if (value < 1000) return `${String(Math.round(value))} B`;
  const index = Math.min(
    BYTE_UNITS.length - 1,
    Math.floor(Math.log10(value) / 3) - 1,
  );
  return new Intl.NumberFormat('en-US', {
    style: 'unit',
    unit: BYTE_UNITS[index],
    unitDisplay: 'short',
    maximumFractionDigits: 1,
  }).format(value / 1000 ** (index + 1));
}

/** An estimated token count: "≈ 1.2K". */
export function tokens(value: number | null) {
  if (value === null) return NONE;
  return `≈ ${new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)}`;
}

/** A change against the previous period, coloured by whether it is good news. */
export interface Change {
  readonly text: string;
  readonly tone: 'positive' | 'negative' | 'neutral';
}

type Better = 'higher' | 'lower' | 'neither';

function toneOf(difference: number, better: Better): Change['tone'] {
  if (difference === 0 || better === 'neither') return 'neutral';
  return difference > 0 === (better === 'higher') ? 'positive' : 'negative';
}

/** A count or a duration: the change as a share of what it was. */
function relativeChange(
  current: number | null,
  previous: number | null,
  better: Better,
): Change | null {
  if (current === null || previous === null || previous === 0) return null;
  const share = (current - previous) / previous;
  const sign = share > 0 ? '+' : '';
  return {
    text: `${sign}${(share * 100).toFixed(0)}%`,
    tone: toneOf(share, better),
  };
}

/** A rate: the change in percentage points. */
function pointChange(
  current: number | null,
  previous: number | null,
  better: Better,
): Change | null {
  if (current === null || previous === null) return null;
  const points = (current - previous) * 100;
  const sign = points > 0 ? '+' : '';
  return {
    text: `${sign}${points.toFixed(1)} pts`,
    tone: toneOf(points, better),
  };
}

export type HeadlineKey =
  'calls' | 'errorRate' | 'toolErrorRate' | 'p95' | 'activeClients' | 'tokens';

export interface HeadlineMeasure {
  readonly key: HeadlineKey;
  readonly label: string;
  readonly hint: string;
  readonly value: string;
  readonly change: Change | null;
}

/**
 * The headline row. A tool that answered and said it failed is its own
 * measure, never part of the error rate: the call itself worked.
 */
export function headline(summary: AgentToolSummary): HeadlineMeasure[] {
  const { current, previous } = summary;
  return [
    {
      key: 'calls',
      label: copy.calls,
      hint: copy.hints.calls,
      value: count(current.calls),
      change: relativeChange(current.calls, previous.calls, 'neither'),
    },
    {
      key: 'errorRate',
      label: copy.errorRate,
      hint: copy.hints.errorRate,
      value: percentage(current.errorRate),
      change: pointChange(current.errorRate, previous.errorRate, 'lower'),
    },
    {
      key: 'toolErrorRate',
      label: copy.toolErrorRate,
      hint: copy.hints.toolErrorRate,
      value: percentage(current.toolErrorRate),
      change: pointChange(
        current.toolErrorRate,
        previous.toolErrorRate,
        'lower',
      ),
    },
    {
      key: 'p95',
      label: copy.p95,
      hint: copy.hints.p95,
      value: milliseconds(current.p95Ms),
      change: relativeChange(current.p95Ms, previous.p95Ms, 'lower'),
    },
    {
      key: 'activeClients',
      label: copy.activeClients,
      hint: copy.hints.activeClients,
      value: count(current.activeClients),
      change: relativeChange(
        current.activeClients,
        previous.activeClients,
        'neither',
      ),
    },
    {
      key: 'tokens',
      label: copy.tokens,
      hint: copy.hints.tokens,
      value: tokens(current.estimatedOutputTokens),
      change: relativeChange(
        current.estimatedOutputTokens,
        previous.estimatedOutputTokens,
        'neither',
      ),
    },
  ];
}

const BUCKET_MS = {
  '1h': 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
} as const;

/** The most methods drawn on their own; the rest are added up as Other. */
const DRAWN_METHODS = 4;
const OTHER = '__other';
const COLOURS = [1, 2, 3, 4, 5] as const;

function bucketLabel(start: number, bucket: AgentToolUsage['bucket']) {
  return new Date(start).toLocaleString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(bucket === '1d' ? {} : { hour: '2-digit', minute: '2-digit' }),
  });
}

/**
 * Calls by method in every bucket of the window, a quiet bucket as zero so
 * a day without calls still takes its place on the axis. The API's buckets
 * are UTC-aligned, so the window's start is floored to its bucket.
 */
export function usageChart(usage: AgentToolUsage): {
  series: TrendSeries[];
  points: TrendPoint[];
} {
  const size = BUCKET_MS[usage.bucket];
  const totals = new Map<string, number>();
  for (const point of usage.points)
    totals.set(point.method, (totals.get(point.method) ?? 0) + point.calls);
  const ranked = [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([method]) => method);
  const drawn =
    ranked.length > DRAWN_METHODS + 1 ? ranked.slice(0, DRAWN_METHODS) : ranked;
  const keyOf = (method: string) => (drawn.includes(method) ? method : OTHER);
  const series: TrendSeries[] = [
    ...drawn.map((method, index) => ({
      key: method,
      label: method,
      color: COLOURS[index % COLOURS.length] ?? 1,
    })),
    ...(drawn.length < ranked.length
      ? [{ key: OTHER, label: copy.otherMethods, color: 5 as const }]
      : []),
  ];
  const byStart = new Map<number, Record<string, number>>();
  for (const point of usage.points) {
    const start = Date.parse(point.start);
    const values = byStart.get(start) ?? {};
    const key = keyOf(point.method);
    values[key] = (values[key] ?? 0) + point.calls;
    byStart.set(start, values);
  }
  const first = Math.floor(Date.parse(usage.window.from) / size) * size;
  const last = Date.parse(usage.window.to);
  const points: TrendPoint[] = [];
  for (let start = first; start < last; start += size) {
    const values = byStart.get(start) ?? {};
    points.push({
      label: bucketLabel(start, usage.bucket),
      values: Object.fromEntries(
        series.map((one) => [one.key, values[one.key] ?? 0]),
      ),
    });
  }
  return { series, points };
}

/**
 * What a paged table shows below its error, if it has one: rows already
 * loaded always stay, a failed next page shows its error beside them, and
 * the error stands alone only when nothing has loaded.
 */
export function tableView(
  failed: boolean,
  rows: readonly unknown[] | undefined,
): 'rows' | 'empty' | 'loading' | 'nothing' {
  if (rows !== undefined && rows.length > 0) return 'rows';
  if (failed) return 'nothing';
  return rows === undefined ? 'loading' : 'empty';
}

type ToolRow = AgentToolHealthList['items'][number];

/**
 * How the tools table orders its rows. The API pages busiest first, so the
 * worst error rate goes first only when every tool is on the one page
 * loaded; with more pages, a failing quiet tool could still be on a later
 * one, so the rows keep the API's order.
 */
export function toolOrder(
  rows: readonly ToolRow[],
  hasNextPage: boolean,
): { order: 'errorRate' | 'busiest'; rows: readonly ToolRow[] } {
  if (hasNextPage) return { order: 'busiest', rows };
  return { order: 'errorRate', rows: byErrorRate(rows) };
}

/**
 * A tool's worse error rate: requests that failed, or calls that answered
 * with a tool error. A tool whose every call returns an error result fails
 * the agent as surely as one whose requests fail; null with neither counted.
 */
function worstErrorRate(row: ToolRow) {
  if (row.errorRate === null && row.toolErrorRate === null) return null;
  return Math.max(row.errorRate ?? 0, row.toolErrorRate ?? 0);
}

/** The worst error rate first; a tool with no counted request last; ties busiest first. */
function byErrorRate(rows: readonly ToolRow[]): ToolRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        (worstErrorRate(b.row) ?? -1) - (worstErrorRate(a.row) ?? -1) ||
        b.row.calls - a.row.calls ||
        a.index - b.index,
    )
    .map(({ row }) => row);
}

/** A tool's failed requests: its calls at its error rate. */
function failedCalls(row: ToolRow) {
  return Math.round(row.calls * (row.errorRate ?? 0));
}

/** A tool's name as the table shows it: the tool, or its method when it has none. */
export function toolLabel(row: Pick<ToolRow, 'name' | 'method'>) {
  return row.name ?? row.method;
}

/** The most methods the failure hero names. */
const NAMED_METHODS = 2;

/**
 * The failure hero, or null when nothing failed: the period's failed
 * requests and the methods with the most failed requests among the rows
 * loaded, ranked by that count, never by whether they always fail. What it
 * says of them: they fail every time (each one always fails), they account
 * for most failures (over half), or they fail most often. The rate after
 * fixing them takes their failures out of the period's.
 */
export function failureStory(
  summary: Pick<AgentToolSummary, 'current'>,
  rows: readonly ToolRow[],
) {
  const { calls, errorRate } = summary.current;
  if (calls === 0 || errorRate === null || errorRate === 0) return null;
  const failed = Math.round(calls * errorRate);
  const top = rows
    .map((row, index) => ({ row, index, failed: failedCalls(row) }))
    .filter((entry) => entry.failed > 0)
    .sort((a, b) => b.failed - a.failed || a.index - b.index)
    .slice(0, NAMED_METHODS);
  const fromTop = Math.min(
    failed,
    top.reduce((total, entry) => total + entry.failed, 0),
  );
  const kind: 'always' | 'most' | 'often' =
    top.length > 0 && top.every((entry) => entry.row.alwaysFails)
      ? 'always'
      : fromTop * 2 > failed
        ? 'most'
        : 'often';
  return {
    calls,
    failed,
    rate: errorRate,
    kind,
    top: top.map((entry) => toolLabel(entry.row)),
    fromTop,
    afterFix: top.length === 0 ? null : (failed - fromTop) / calls,
  };
}

/** A share of requests as the headline says it: "1 in 3" below a half, "62%" from there. */
export function failureShare(rate: number) {
  return rate >= 0.5
    ? ({
        kind: 'percent',
        value: `${String(Math.round(rate * 100))}%`,
      } as const)
    : ({
        kind: 'ratio',
        value: `1 in ${String(Math.round(1 / rate))}`,
      } as const);
}

type JourneyBand = AgentToolSummary['journeys']['callBand'];
const weakBand = (band: JourneyBand) =>
  band === 'losing_here' || band === 'half_drop';

/**
 * The line under the journey stages, naming the steepest real drop between
 * stages; null with no journeys or no stage the API bands as losing them.
 * Listing and calling are counted apart, so a Call count at or above
 * Discover's is no drop at Call; otherwise Call is measured against the
 * journeys that listed your tools, Discover against every journey.
 */
export function journeyTakeaway(journeys: AgentToolSummary['journeys']) {
  const words = copy.takeaway;
  const { total, listedTools: listed, calledTool: called } = journeys;
  if (total === 0) return null;
  const discover = weakBand(journeys.discoverBand) ? listed / total : null;
  const call =
    weakBand(journeys.callBand) && listed > 0 && called < listed
      ? called / listed
      : null;
  if (call !== null && (discover === null || call <= discover))
    return {
      lead:
        journeys.discoverBand === 'steady'
          ? words.connectAndList
          : words.someList(listed, total),
      emphasis: words.fewCalled(called, listed),
    };
  if (discover !== null)
    return {
      lead: words.connect,
      emphasis: words.fewListed(listed, total),
    };
  return null;
}
