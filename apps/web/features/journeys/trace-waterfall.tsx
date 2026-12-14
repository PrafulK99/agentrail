'use client';

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  ChevronRight,
  LoaderCircle,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react';
import { formatUsd } from '@agentrail/contracts';
import { cn } from '@agentrail/ui/lib/utils';

// Renders a run's spans as a timeline. Each span gets a row: its label sits
// in the left column and a bar on the right, placed on one time scale shared
// by every row. Parents collapse, arrow keys walk the rows like a tree, and
// selecting a row can show a card with its details.

export type TraceSpanKind = 'agent' | 'subagent' | 'llm' | 'tool';
export type TraceSpanStatus = 'running' | 'done' | 'failed';

export type TraceSpan = {
  id: string;
  name: string;
  kind: TraceSpanKind;
  status: TraceSpanStatus;
  /** Start offset, in milliseconds since the run began. */
  start: number;
  /** End offset, in milliseconds since the run began; absent while running. */
  end?: number;
  /** Short secondary text after the label, such as a model, query or target. */
  detail?: string;
  /** Optional icon (a provider or tool logo); without one, a dot in the kind's colour. */
  icon?: ReactNode;
  /** Model used by this call or agent, listed in the details card. */
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  /** This span's own spend; the totals add its descendants' spend to it. */
  cost?: number;
  /** Shortened request and response text for the details card. */
  input?: string;
  output?: string;
  /** Failure message, listed in the details card when the span failed. */
  error?: string;
  children?: TraceSpan[];
  /** Drawn faded because the active event filter excludes it. */
  dimmed?: boolean;
};

export type TraceWaterfallProps = {
  root: TraceSpan;
  /** Current time in milliseconds since the run began; pass it to drive playback yourself. */
  now?: number;
  /** Run start as epoch milliseconds; with no `now`, an internal timer ticks from it until the run ends. */
  startedAt?: number;
  /** Collapsed span ids, when the parent owns that state. */
  collapsed?: string[];
  defaultCollapsed?: string[];
  onCollapsedChange?: (collapsed: string[]) => void;
  /** Id of the span showing its details card, when the parent owns that state. */
  openId?: string | null;
  defaultOpenId?: string | null;
  onOpenChange?: (id: string | null, span?: TraceSpan) => void;
  /** Highlight the longest completed LLM or tool call; on unless set to false. */
  markSlowest?: boolean;
  /** Minimum time span of the axis in milliseconds; 10 seconds if unset. */
  minRange?: number;
  /** Summary figures to show in place of the computed cost and token totals. */
  stats?: TraceStat[];
  /** Content rendered below the rows, such as playback controls. */
  footer?: ReactNode;
  /** Heading of the label column. */
  axisLabel?: string;
  /** `journey` stacks labels, thins the bars and fills the request bar. */
  appearance?: 'default' | 'journey';
  /** Element rendered next to the title. */
  mark?: ReactNode;
  /** Set to false to only report the selected span, for an inspector rendered elsewhere. */
  details?: boolean;
  /** Turns an amount into display text; formatUsd if unset (for example "$0.042"). */
  formatCost?: (amount: number) => string;
  title?: string;
  className?: string;
};

type TraceStat = {
  label: string;
  value: string;
  live?: boolean;
  kind?: string;
};

const KIND_LABEL: Record<TraceSpanKind, string> = {
  agent: 'Agent run',
  subagent: 'Sub-agent',
  llm: 'LLM call',
  tool: 'Tool call',
};
const STATUS_LABEL: Record<TraceSpanStatus, string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Tick spacings a reader can count in: 1-2-5 below a second, clock steps above. */
const TICK_SPACINGS = [
  10,
  20,
  50,
  100,
  200,
  500,
  SECOND,
  2 * SECOND,
  5 * SECOND,
  10 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  6 * HOUR,
  12 * HOUR,
  24 * HOUR,
];
/** Room each tick label wants, in px. */
const TICK_ROOM = 88;
/** Room the axis leaves after the latest bar end, so the last label fits. */
const HEADROOM = 1.15;

function pad2(value: number) {
  return value < 10 ? `0${value}` : String(value);
}

/** "840ms", "3.2s", "47s", "4m 05s", "2h 10m", "3d 4h". */
export function formatSpanDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < SECOND) return `${Math.round(safe)}ms`;
  if (safe < 10 * SECOND) return `${(safe / SECOND).toFixed(1)}s`;
  const seconds = Math.round(safe / SECOND);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${pad2(seconds % 60)}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${pad2(minutes % 60)}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function formatTick(ms: number): string {
  if (ms === 0) return '0';
  if (ms < SECOND) return `${ms}ms`;
  if (ms < MINUTE) return `${ms / SECOND}s`;
  if (ms < HOUR) {
    const m = Math.floor(ms / MINUTE);
    const s = Math.round((ms % MINUTE) / SECOND);
    return s === 0 ? `${m}m` : `${m}m ${s}s`;
  }
  const h = Math.floor(ms / HOUR);
  const m = Math.round((ms % HOUR) / MINUTE);
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k < 100 ? k.toFixed(1) : Math.round(k)}k`;
  }
  return `${(n / 1_000_000).toFixed(1)}M`;
}

const formatCount = (n: number) => n.toLocaleString('en-US');

/** Every span in the tree, parent before children. */
function descendantsAndSelf(span: TraceSpan): TraceSpan[] {
  const out: TraceSpan[] = [];
  const stack = [span];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) break;
    out.push(next);
    const kids = next.children ?? [];
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      const kid = kids[i];
      if (kid !== undefined) stack.push(kid);
    }
  }
  return out;
}

function totalCost(span: TraceSpan): number {
  return descendantsAndSelf(span).reduce((sum, s) => sum + (s.cost ?? 0), 0);
}

function totalTokens(span: TraceSpan): { input: number; output: number } {
  let input = 0;
  let output = 0;
  for (const s of descendantsAndSelf(span)) {
    input += s.tokensIn ?? 0;
    output += s.tokensOut ?? 0;
  }
  return { input, output };
}

/**
 * The axis: the smallest tick spacing that keeps labels apart, and a range that
 * ends on a whole tick past the latest bar.
 */
export function traceAxis(latest: number, minRange: number, width: number) {
  const target = Math.max(minRange, latest * HEADROOM, 1);
  const maxTicks = Math.max(
    2,
    Math.floor((width > 0 ? width : 640) / TICK_ROOM),
  );
  const spacing =
    TICK_SPACINGS.find((step) => target / step <= maxTicks) ??
    Math.ceil(target / maxTicks / HOUR) * HOUR;
  const range = Math.ceil(target / spacing) * spacing;
  const ticks: number[] = [];
  for (let at = 0; at < range; at += spacing) ticks.push(at);
  return { range, ticks };
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

type VisibleRow = {
  span: TraceSpan;
  depth: number;
  parentId: string | null;
};

/* ---------- Looks ---------- */

type Look = {
  frame: string;
  header: string;
  heading: string;
  task: string;
  pill: string;
  stats: string;
  stat: string;
  statLabel: string;
  statValue: string;
  axis: string;
  tickLabel: string;
  row: string;
  rowHeight: number;
  nameColumn: string;
  title: string;
  stacked: boolean;
  icon: string;
  tag: string;
  insideTag: string;
  bar: (span: TraceSpan) => string;
};

const KIND_BAR: Record<TraceSpanKind, string> = {
  agent: 'bg-[var(--color-border-default)]',
  subagent: 'bg-[var(--color-border-default)]',
  llm: 'bg-violet-500/25 ring-1 ring-inset ring-violet-500/40',
  tool: 'bg-sky-500/20 ring-1 ring-inset ring-sky-500/40',
};
const KIND_SWATCH: Record<TraceSpanKind, string> = {
  agent: 'bg-[var(--color-text-tertiary)]',
  subagent: 'bg-[var(--color-text-tertiary)]',
  llm: 'bg-violet-500',
  tool: 'bg-sky-500',
};

const LOOKS: Record<'default' | 'journey', Look> = {
  default: {
    frame:
      'rounded-xl bg-[var(--color-bg-surface)] shadow-sm ring-1 ring-[var(--color-border-subtle)]',
    header: 'px-4 py-3',
    heading: 'text-sm font-medium text-[var(--color-text-primary)]',
    task: 'text-sm text-[var(--color-text-tertiary)]',
    pill: 'rounded-md px-2 py-0.5 text-xs font-medium',
    stats: 'grid grid-cols-3 @[40rem]/trace:grid-cols-6',
    stat: 'px-4 py-3',
    statLabel:
      'text-[10px] font-medium tracking-wider text-[var(--color-text-tertiary)] uppercase',
    statValue: 'text-[15px] font-medium text-[var(--color-text-primary)]',
    axis: 'text-[10px] font-medium tracking-wider uppercase',
    tickLabel: 'text-xs',
    row: '',
    rowHeight: 32,
    nameColumn: 'minmax(150px, 240px)',
    title: 'text-[13px] text-[var(--color-text-primary)]',
    stacked: false,
    icon: 'size-5 rounded-md bg-[var(--color-bg-surface)] shadow-sm ring-1 ring-[var(--color-border-subtle)]',
    tag: 'text-xs',
    insideTag: '',
    bar: (span) =>
      cn(
        'top-1/2 h-3.5 -translate-y-1/2 rounded',
        span.status === 'failed'
          ? 'bg-red-500/20 ring-1 ring-inset ring-red-500/40'
          : KIND_BAR[span.kind],
      ),
  },
  journey: {
    frame:
      'rounded border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]',
    header: 'px-4 py-3',
    heading:
      'text-sm leading-[21px] font-semibold text-[var(--color-text-primary)]',
    task: 'text-[13px] text-[var(--color-text-tertiary)]',
    pill: 'rounded bg-[var(--color-bg-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]',
    stats: 'grid grid-cols-3 @[40rem]/trace:grid-cols-6',
    stat: 'px-[18px] py-3.5',
    statLabel: 'text-xs text-[var(--color-text-tertiary)]',
    statValue: 'text-xl font-semibold text-[var(--color-text-primary)]',
    axis: 'bg-[var(--color-bg-subtle)] text-xs',
    tickLabel: 'font-mono text-[11px]',
    row: 'border-b border-[var(--color-border-subtle)]',
    rowHeight: 50,
    nameColumn: 'clamp(160px, 32%, 280px)',
    title: 'text-sm leading-[21px] text-[var(--color-text-primary)]',
    stacked: true,
    icon: 'size-3.5',
    tag: 'font-mono text-[11px]',
    insideTag:
      'rounded-sm bg-[var(--color-bg-surface)] group-hover:bg-[var(--color-bg-highlight)] group-data-[open]:bg-[var(--color-bg-selected)]',
    bar: (span) =>
      cn(
        'top-1/2 -translate-y-1/2',
        span.kind === 'tool'
          ? 'h-2.5 rounded-sm bg-[var(--color-text-primary)]'
          : span.kind === 'subagent'
            ? 'h-1.5 rounded-sm border border-dashed border-[var(--color-border-default)] bg-[var(--color-bg-disabled)]'
            : 'h-1.5 rounded-sm bg-[var(--color-border-default)]',
        span.status === 'failed' && 'border-0 bg-[var(--color-text-danger)]',
      ),
  },
};

const STATUS_PILL: Record<TraceSpanStatus, string> = {
  running: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  done: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  failed: 'bg-red-500/10 text-[var(--color-text-danger)]',
};

/* ---------- State hooks ---------- */

/** A value the parent may control; otherwise kept here. Changes are always reported. */
function useControllable<T>(
  controlled: T | undefined,
  initial: T,
): [T, (next: T) => void] {
  const [own, setOwn] = useState(initial);
  return [controlled === undefined ? own : controlled, setOwn];
}

/** `now` wins; otherwise the clock ticks from `startedAt` while anything runs. */
function useTraceClock(
  nowProp: number | undefined,
  startedAt: number | undefined,
  running: boolean,
  lastRecorded: number,
) {
  const [wallClock, setWallClock] = useState(() => Date.now());
  const ticking = nowProp === undefined && startedAt !== undefined && running;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setWallClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [ticking]);
  if (nowProp !== undefined) return nowProp;
  if (ticking) return wallClock - startedAt;
  return lastRecorded;
}

function useElementWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** The ids of rows still shown, walking up from a folded-away row to its nearest shown ancestor. */
function shownAncestor(
  id: string,
  shown: ReadonlyMap<string, number>,
  parentOf: ReadonlyMap<string, string>,
  rootId: string,
) {
  let at = id;
  while (!shown.has(at)) {
    const parent = parentOf.get(at);
    if (parent === undefined) return rootId;
    at = parent;
  }
  return at;
}

function builtStats(
  root: TraceSpan,
  all: readonly TraceSpan[],
  running: boolean,
  duration: number,
  formatCost: (amount: number) => string,
): TraceStat[] {
  const failures = all.filter((s) => s.status === 'failed').length;
  const tokens = totalTokens(root);
  return [
    { label: 'Duration', value: formatSpanDuration(duration), live: running },
    { label: 'Cost', value: formatCost(totalCost(root)), live: running },
    {
      label: 'Tokens',
      value: formatTokens(tokens.input + tokens.output),
      live: running,
    },
    {
      label: 'LLM calls',
      value: formatCount(all.filter((s) => s.kind === 'llm').length),
    },
    {
      label: 'Tool calls',
      value: formatCount(all.filter((s) => s.kind === 'tool').length),
    },
    {
      label: 'Errors',
      value: formatCount(failures),
      ...(failures > 0 ? { kind: 'failed' } : {}),
    },
  ];
}

function spanCost(span: TraceSpan) {
  return (span.children ?? []).length > 0 ? totalCost(span) : span.cost;
}

/** The cost a row shows; a tool shows one only when it carries its own. */
function rowCostLabel(span: TraceSpan, formatCost: (amount: number) => string) {
  const cost = spanCost(span);
  if (cost === undefined || cost <= 0) return undefined;
  if (span.kind === 'tool' && span.cost === undefined) return undefined;
  return formatCost(cost);
}

/* ---------- The component ---------- */

export function TraceWaterfall({
  root,
  now: nowProp,
  startedAt,
  collapsed,
  defaultCollapsed = [],
  onCollapsedChange,
  openId,
  defaultOpenId = null,
  onOpenChange,
  markSlowest = true,
  minRange = 10 * SECOND,
  stats: statsOverride,
  footer,
  axisLabel = 'Span',
  appearance = 'default',
  mark,
  details: showDetails = true,
  formatCost = formatUsd,
  title = 'Trace',
  className,
}: TraceWaterfallProps) {
  const look = LOOKS[appearance];
  const trackRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const all = useMemo(() => descendantsAndSelf(root), [root]);
  const byId = useMemo(() => new Map(all.map((s) => [s.id, s])), [all]);
  const parentOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of all) for (const c of s.children ?? []) map.set(c.id, s.id);
    return map;
  }, [all]);

  const [folded, setOwnFolded] = useControllable(collapsed, defaultCollapsed);
  const foldedSet = useMemo(() => new Set(folded), [folded]);
  const setFolded = (id: string, fold: boolean) => {
    if (foldedSet.has(id) === fold) return;
    const next = fold ? [...folded, id] : folded.filter((f) => f !== id);
    setOwnFolded(next);
    onCollapsedChange?.(next);
  };

  const [currentOpen, setOwnOpen] = useControllable(openId, defaultOpenId);
  const openSpan = currentOpen === null ? undefined : byId.get(currentOpen);
  const setOpen = (id: string | null) => {
    setOwnOpen(id);
    onOpenChange?.(id, id === null ? undefined : byId.get(id));
  };

  const running = all.some((s) => s.status === 'running');
  const lastRecorded = all.reduce(
    (max, s) => Math.max(max, s.end ?? s.start),
    0,
  );
  const now = useTraceClock(nowProp, startedAt, running, lastRecorded);
  const durationOf = (s: TraceSpan) =>
    Math.max(
      0,
      (s.end ?? (s.status === 'running' ? Math.max(now, s.start) : s.start)) -
        s.start,
    );

  const trackWidth = useElementWidth(trackRef);
  const latest = all.reduce(
    (max, s) => Math.max(max, s.start + durationOf(s)),
    running ? now : 0,
  );
  const { range, ticks } = traceAxis(latest, minRange, trackWidth);
  const animate = !prefersReducedMotion();

  const rows = useMemo(() => {
    const out: VisibleRow[] = [];
    const visit = (s: TraceSpan, depth: number, parentId: string | null) => {
      out.push({ span: s, depth, parentId });
      if (foldedSet.has(s.id)) return;
      for (const child of s.children ?? []) visit(child, depth + 1, s.id);
    };
    visit(root, 0, null);
    return out;
  }, [root, foldedSet]);
  const rowIndex = new Map(rows.map((r, i) => [r.span.id, i]));

  const [focusId, setFocusId] = useState(root.id);
  const tabStop = shownAncestor(focusId, rowIndex, parentOf, root.id);
  const moveFocus = (row: VisibleRow | undefined) => {
    if (!row) return;
    setFocusId(row.span.id);
    rowRefs.current.get(row.span.id)?.focus();
  };

  const keyActions = (row: VisibleRow): Record<string, () => boolean> => {
    const index = rowIndex.get(row.span.id) ?? 0;
    const hasChildren = (row.span.children ?? []).length > 0;
    const isFolded = foldedSet.has(row.span.id);
    const step = (to: VisibleRow | undefined) => () => {
      moveFocus(to);
      return true;
    };
    return {
      ArrowDown: step(rows[index + 1]),
      ArrowUp: step(rows[index - 1]),
      Home: step(rows[0]),
      End: step(rows[rows.length - 1]),
      ArrowRight: () => {
        if (hasChildren && isFolded) setFolded(row.span.id, false);
        else if (hasChildren) moveFocus(rows[index + 1]);
        return true;
      },
      ArrowLeft: () => {
        if (hasChildren && !isFolded) setFolded(row.span.id, true);
        else if (row.parentId !== null)
          moveFocus(rows[rowIndex.get(row.parentId) ?? 0]);
        return true;
      },
      Enter: () => {
        setOpen(currentOpen === row.span.id ? null : row.span.id);
        return true;
      },
      ' ': () => {
        setOpen(currentOpen === row.span.id ? null : row.span.id);
        return true;
      },
      // Only an open details card owns Escape; otherwise the page may use it.
      Escape: () => {
        if (!showDetails || currentOpen === null) return false;
        setOpen(null);
        return true;
      },
    };
  };
  const onRowKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    row: VisibleRow,
  ) => {
    if (event.target !== event.currentTarget) return;
    const action = keyActions(row)[event.key];
    if (action?.()) event.preventDefault();
  };

  // The details card closes on a press anywhere outside it.
  const detailsSpan = showDetails ? openSpan : undefined;
  useEffect(() => {
    if (detailsSpan === undefined) return;
    const onPointerDown = (event: PointerEvent) => {
      const inside =
        event.target instanceof Node &&
        (cardRef.current?.contains(event.target) ?? false);
      if (!inside) setOpen(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  });

  const finishedCalls = all.filter(
    (s) =>
      (s.kind === 'llm' || s.kind === 'tool') &&
      s.status !== 'running' &&
      s.end !== undefined,
  );
  const slowestId =
    markSlowest && finishedCalls.length > 1
      ? finishedCalls.reduce((best, s) =>
          durationOf(s) > durationOf(best) ? s : best,
        ).id
      : null;
  const runState: TraceSpanStatus = running
    ? 'running'
    : root.status === 'failed'
      ? 'failed'
      : 'done';
  const stats =
    statsOverride ??
    builtStats(root, all, running, durationOf(root), formatCost);

  const showNowLine = running || nowProp !== undefined;
  const columns: CSSProperties = {
    gridTemplateColumns: `${look.nameColumn} minmax(0, 1fr)`,
  };
  const percent = (ms: number) => `${(ms / range) * 100}%`;

  return (
    <section
      className={cn(
        '@container/trace relative w-full text-[13px] text-[var(--color-text-secondary)]',
        look.frame,
        className,
      )}
      data-appearance={appearance}
      data-state={runState}
    >
      <TraceHeader
        look={look}
        appearance={appearance}
        mark={mark}
        title={title}
        task={root.input ?? root.name}
        state={runState}
      />
      <TraceStats look={look} stats={stats} />

      <div ref={bodyRef} className="relative">
        <div
          className={cn(
            'grid h-[34px] border-b border-[var(--color-border-subtle)] text-[var(--color-text-tertiary)]',
            look.axis,
          )}
          style={columns}
          aria-hidden="true"
        >
          <span className="flex items-center px-3.5">{axisLabel}</span>
          <div ref={trackRef} className="relative mr-4">
            {ticks.map((at) => (
              <span
                key={at}
                className={cn(
                  'absolute top-1/2 -translate-y-1/2 pl-1.5 whitespace-nowrap tabular-nums',
                  look.tickLabel,
                )}
                style={{ left: percent(at) }}
              >
                {formatTick(at)}
              </span>
            ))}
          </div>
        </div>

        {/* Grid lines and the clock line, behind the rows. */}
        <div
          className="pointer-events-none absolute top-0 bottom-0 grid w-full"
          style={columns}
          aria-hidden="true"
        >
          <span />
          <div className="relative mr-4">
            {appearance === 'default'
              ? ticks.map((at) => (
                  <span
                    key={at}
                    className="absolute top-0 bottom-0 w-px bg-[var(--color-border-subtle)]"
                    style={{ left: percent(at) }}
                  />
                ))
              : null}
            {showNowLine ? (
              <span
                data-now=""
                className={cn(
                  'absolute top-0 bottom-0 w-px bg-[var(--color-text-secondary)]',
                  animate && 'transition-[left] duration-200 ease-linear',
                )}
                style={{ left: percent(Math.min(now, range)) }}
              />
            ) : null}
          </div>
        </div>

        <div role="tree" aria-label={title} className="relative">
          {rows.map((row) => (
            <TraceRow
              key={row.span.id}
              row={row}
              look={look}
              columns={columns}
              range={range}
              duration={durationOf(row.span)}
              durationOf={durationOf}
              folded={foldedSet.has(row.span.id)}
              open={currentOpen === row.span.id}
              tabStop={tabStop === row.span.id}
              slowest={slowestId === row.span.id}
              animate={animate}
              formatCost={formatCost}
              register={(el) => {
                if (el) rowRefs.current.set(row.span.id, el);
                else rowRefs.current.delete(row.span.id);
              }}
              onActivate={() => {
                setFocusId(row.span.id);
                setOpen(currentOpen === row.span.id ? null : row.span.id);
              }}
              onFold={(fold) => {
                setFocusId(row.span.id);
                setFolded(row.span.id, fold);
              }}
              onFocusRow={() => setFocusId(row.span.id)}
              onKeyDown={(event) => onRowKeyDown(event, row)}
            />
          ))}
        </div>

        {detailsSpan ? (
          <SpanDetails
            cardRef={cardRef}
            bodyRef={bodyRef}
            rowRefs={rowRefs}
            layoutKey={`${range}:${trackWidth}:${rows.length}`}
            span={detailsSpan}
            duration={durationOf(detailsSpan)}
            formatCost={formatCost}
            animate={animate}
            onClose={() => {
              setOpen(null);
              rowRefs.current.get(detailsSpan.id)?.focus();
            }}
          />
        ) : null}
      </div>

      {footer ? (
        <div className="border-t border-[var(--color-border-subtle)]">
          {footer}
        </div>
      ) : null}
    </section>
  );
}

/* ---------- Parts ---------- */

function TraceHeader({
  look,
  appearance,
  mark,
  title,
  task,
  state,
}: {
  look: Look;
  appearance: 'default' | 'journey';
  mark: ReactNode;
  title: string;
  task: string;
  state: TraceSpanStatus;
}) {
  return (
    <header
      className={cn(
        'flex min-w-0 items-center gap-2 border-b border-[var(--color-border-subtle)]',
        look.header,
      )}
    >
      <span className="grid size-4 shrink-0 place-items-center text-[var(--color-text-primary)]">
        {mark ?? <Sparkles aria-hidden="true" className="size-3.5" />}
      </span>
      <span
        className={cn('min-w-0 shrink truncate', look.heading)}
        title={title}
      >
        {title}
      </span>
      <span className={cn('min-w-0 flex-1 truncate', look.task)} dir="auto">
        {task}
      </span>
      {state === 'running' ? (
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5',
            look.pill,
            STATUS_PILL.running,
          )}
          aria-live="polite"
        >
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-current motion-safe:animate-pulse"
          />
          Live
        </span>
      ) : appearance === 'journey' ? null : (
        <span
          className={cn('shrink-0', look.pill, STATUS_PILL[state])}
          aria-live="polite"
        >
          {STATUS_LABEL[state]}
        </span>
      )}
    </header>
  );
}

function TraceStats({
  look,
  stats,
}: {
  look: Look;
  stats: readonly TraceStat[];
}) {
  if (stats.length === 0) return null;
  return (
    <dl
      className={cn(
        'divide-x divide-[var(--color-border-subtle)] border-b border-[var(--color-border-subtle)]',
        look.stats,
      )}
    >
      {stats.map((stat) => (
        <div key={stat.label} className={cn('grid min-w-0 gap-0.5', look.stat)}>
          <dt className={cn('truncate', look.statLabel)}>{stat.label}</dt>
          <dd
            className={cn(
              'truncate tabular-nums',
              look.statValue,
              stat.kind === 'failed' && 'text-[var(--color-text-danger)]',
              stat.live && 'motion-safe:animate-pulse',
            )}
          >
            {stat.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Where a row's amount sits: after its bar if there is room, else before it, else inside. */
function amountPlacement(start: number, end: number, range: number) {
  if (end / range <= 0.78) return 'after';
  if (start / range >= 0.22) return 'before';
  return 'inside';
}

function TraceRow({
  row,
  look,
  columns,
  range,
  duration,
  durationOf,
  folded,
  open,
  tabStop,
  slowest,
  animate,
  formatCost,
  register,
  onActivate,
  onFold,
  onFocusRow,
  onKeyDown,
}: {
  row: VisibleRow;
  look: Look;
  columns: CSSProperties;
  range: number;
  duration: number;
  durationOf: (span: TraceSpan) => number;
  folded: boolean;
  open: boolean;
  tabStop: boolean;
  slowest: boolean;
  animate: boolean;
  formatCost: (amount: number) => string;
  register: (el: HTMLDivElement | null) => void;
  onActivate: () => void;
  onFold: (fold: boolean) => void;
  onFocusRow: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const s = row.span;
  const hasChildren = (s.children ?? []).length > 0;
  const isFolded = hasChildren && folded;
  const cost = rowCostLabel(s, formatCost);
  const amount =
    cost === undefined
      ? formatSpanDuration(duration)
      : `${formatSpanDuration(duration)} · ${cost}`;
  const tucked = isFolded ? descendantsAndSelf(s).slice(1) : [];
  return (
    <div
      ref={register}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={hasChildren ? !isFolded : undefined}
      aria-selected={open}
      aria-label={`${s.name}, ${KIND_LABEL[s.kind]}, ${STATUS_LABEL[s.status]}, ${amount}`}
      tabIndex={tabStop ? 0 : -1}
      data-span={s.id}
      data-kind={s.kind}
      data-status={s.status}
      data-open={open ? '' : undefined}
      className={cn(
        'group grid cursor-pointer outline-none hover:bg-[var(--color-bg-highlight)] focus-visible:ring-2 focus-visible:ring-[var(--color-bg-accent)] focus-visible:ring-inset',
        look.row,
        open && 'bg-[var(--color-bg-selected)]',
        s.dimmed && 'opacity-35',
      )}
      style={{ ...columns, height: look.rowHeight }}
      onClick={onActivate}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocusRow();
      }}
      onKeyDown={onKeyDown}
    >
      <RowName
        row={row}
        look={look}
        folded={isFolded}
        tucked={tucked.length}
        animate={animate}
        onFold={onFold}
      />
      <RowTrack
        span={s}
        look={look}
        range={range}
        duration={duration}
        durationOf={durationOf}
        folded={isFolded}
        amount={amount}
        slowest={slowest}
        animate={animate}
      />
    </div>
  );
}

function RowName({
  row,
  look,
  folded: isFolded,
  tucked,
  animate,
  onFold,
}: {
  row: VisibleRow;
  look: Look;
  folded: boolean;
  tucked: number;
  animate: boolean;
  onFold: (fold: boolean) => void;
}) {
  const s = row.span;
  const hasChildren = (s.children ?? []).length > 0;
  return (
    <div className="flex min-w-0 items-center pl-3.5">
      {row.depth > 0 ? (
        <span
          aria-hidden="true"
          className="shrink-0 self-stretch"
          style={{ width: Math.min(row.depth, 8) * 16 }}
        />
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          'mr-1 grid h-5 w-4 shrink-0 place-items-center rounded text-[var(--color-text-tertiary)]',
          hasChildren &&
            'hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-text-primary)]',
        )}
        onClick={(event) => {
          if (!hasChildren) return;
          event.stopPropagation();
          onFold(!isFolded);
        }}
      >
        {hasChildren ? (
          <ChevronRight
            className={cn(
              'size-3',
              animate && 'transition-transform duration-200',
              !isFolded && 'rotate-90',
            )}
          />
        ) : null}
      </span>
      <span
        className={cn(
          'mr-2 grid shrink-0 place-items-center text-[var(--color-text-secondary)]',
          look.icon,
        )}
      >
        {s.icon ?? (
          <span className={cn('size-2 rounded-sm', KIND_SWATCH[s.kind])} />
        )}
      </span>
      <span
        className={cn(
          'flex min-w-0 flex-1 overflow-hidden whitespace-nowrap',
          look.stacked
            ? 'flex-col items-start gap-px'
            : 'items-baseline gap-1.5',
        )}
      >
        <span
          className={cn(
            'max-w-full truncate',
            look.title,
            hasChildren && !look.stacked && 'font-medium',
          )}
          dir="auto"
        >
          {s.name}
        </span>
        {s.detail ? (
          <span
            className="max-w-full min-w-0 truncate text-xs text-[var(--color-text-tertiary)]"
            dir="auto"
          >
            {s.detail}
          </span>
        ) : null}
      </span>
      {tucked > 0 ? (
        <span className="ml-1.5 shrink-0 rounded bg-[var(--color-bg-subtle)] px-1.5 text-[11px] font-medium tabular-nums">
          +{formatCount(tucked)}
        </span>
      ) : null}
      <RowState status={s.status} leaf={!hasChildren} />
    </div>
  );
}

function RowTrack({
  span: s,
  look,
  range,
  duration,
  durationOf,
  folded: isFolded,
  amount,
  slowest,
  animate,
}: {
  span: TraceSpan;
  look: Look;
  range: number;
  duration: number;
  durationOf: (span: TraceSpan) => number;
  folded: boolean;
  amount: string;
  slowest: boolean;
  animate: boolean;
}) {
  const end = s.start + duration;
  const percent = (ms: number) => `${(ms / range) * 100}%`;
  const place = amountPlacement(s.start, end, range);
  const tucked = isFolded ? descendantsAndSelf(s).slice(1) : [];
  const amountStyle: CSSProperties =
    place === 'after'
      ? { left: `calc(${percent(end)} + 2px)` }
      : {
          right: `calc(100% - ${percent(place === 'before' ? s.start : end)} + 2px)`,
        };
  return (
    <div className="relative mr-4 min-w-0 overflow-hidden">
      <span
        data-bar=""
        className={cn(
          'absolute min-w-[3px]',
          look.bar(s),
          isFolded && 'opacity-70',
          s.status === 'running' && 'motion-safe:animate-pulse',
          animate && 'transition-[left,width] duration-300 ease-out',
        )}
        style={{ left: percent(s.start), width: percent(duration) }}
      />
      {tucked
        .filter((child) => child.kind === 'llm' || child.kind === 'tool')
        .map((child) => (
          <span
            key={child.id}
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute top-1/2 h-1 min-w-[2px] -translate-y-1/2 rounded-[1px] opacity-90',
              child.status === 'failed'
                ? 'bg-red-500'
                : KIND_SWATCH[child.kind],
            )}
            style={{
              left: percent(child.start),
              width: percent(durationOf(child)),
            }}
          />
        ))}
      <span
        data-placement={place}
        className={cn(
          'pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center gap-1.5 px-1 whitespace-nowrap tabular-nums',
          look.tag,
          place === 'inside' && look.insideTag,
          s.status === 'failed'
            ? place === 'inside' && look.insideTag
              ? 'text-[var(--color-text-danger-strong)]'
              : 'text-[var(--color-text-danger)]'
            : place === 'inside' && look.insideTag
              ? 'text-[var(--color-text-primary)]'
              : 'text-[var(--color-text-tertiary)]',
          place !== 'after' && 'flex-row-reverse',
        )}
        style={amountStyle}
      >
        <span
          className={cn(s.status === 'running' && 'motion-safe:animate-pulse')}
        >
          {amount}
        </span>
        {slowest ? (
          <span className="rounded bg-amber-500/15 px-1.5 text-[10px] font-medium tracking-wide text-amber-700 uppercase dark:text-amber-300">
            Slowest
          </span>
        ) : null}
      </span>
    </div>
  );
}

function RowState({
  status,
  leaf,
}: {
  status: TraceSpanStatus;
  leaf: boolean;
}) {
  if (status === 'running' && leaf)
    return (
      <LoaderCircle
        aria-hidden="true"
        className="ml-1 size-3 shrink-0 text-sky-600 motion-safe:animate-spin"
      />
    );
  if (status === 'failed')
    return (
      <TriangleAlert
        aria-hidden="true"
        className="ml-1 size-3 shrink-0 text-[var(--color-text-danger)]"
      />
    );
  return null;
}

/** Under its row from where the bar starts; above the row when there is no room below. */
function useCardPlacement(
  cardRef: RefObject<HTMLDivElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
  rowRefs: RefObject<Map<string, HTMLDivElement>>,
  spanId: string,
  layoutKey: string,
) {
  const [place, setPlace] = useState({ top: 0, left: 8 });
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const card = cardRef.current;
    const rowEl = rowRefs.current.get(spanId);
    if (!body || !card || !rowEl) return;
    const bodyBox = body.getBoundingClientRect();
    const rowBox = rowEl.getBoundingClientRect();
    const barBox = rowEl.querySelector('[data-bar]')?.getBoundingClientRect();
    const below = rowBox.bottom - bodyBox.top + 4;
    const above = rowBox.top - bodyBox.top - card.offsetHeight - 4;
    const top =
      below + card.offsetHeight > body.offsetHeight && above >= 0
        ? above
        : below;
    const wanted = barBox ? barBox.left - bodyBox.left : 8;
    const left = Math.max(
      8,
      Math.min(wanted, body.offsetWidth - card.offsetWidth - 8),
    );
    setPlace((was) =>
      was.top === top && was.left === left ? was : { top, left },
    );
  }, [bodyRef, cardRef, rowRefs, spanId, layoutKey]);
  return place;
}

function SpanDetails({
  cardRef,
  bodyRef,
  rowRefs,
  layoutKey,
  span,
  duration,
  formatCost,
  animate,
  onClose,
}: {
  cardRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  rowRefs: RefObject<Map<string, HTMLDivElement>>;
  layoutKey: string;
  span: TraceSpan;
  duration: number;
  formatCost: (amount: number) => string;
  animate: boolean;
  onClose: () => void;
}) {
  const place = useCardPlacement(cardRef, bodyRef, rowRefs, span.id, layoutKey);
  const tokens = totalTokens(span);
  const cost = spanCost(span);
  const facts: [string, string][] = [
    ['Duration', formatSpanDuration(duration)],
    ['Started', `+${formatSpanDuration(span.start)}`],
  ];
  if (cost !== undefined && cost > 0) facts.push(['Cost', formatCost(cost)]);
  if (tokens.input > 0) facts.push(['Tokens in', formatTokens(tokens.input)]);
  if (tokens.output > 0)
    facts.push(['Tokens out', formatTokens(tokens.output)]);
  if ((span.children ?? []).length > 0)
    facts.push(['Spans', formatCount(descendantsAndSelf(span).length - 1)]);
  const subtitle = span.model ?? span.detail;
  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`${span.name} details`}
      className={cn(
        'absolute z-10 grid w-[min(320px,calc(100%-16px))] gap-2.5 rounded-lg bg-[var(--color-bg-surface)] p-3 shadow-lg ring-1 ring-[var(--color-border-subtle)]',
        animate && 'animate-in duration-150 fade-in-0 zoom-in-95',
      )}
      style={{ top: place.top, left: place.left }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="grid size-7 shrink-0 place-items-center rounded-md ring-1 ring-[var(--color-border-subtle)]">
          {span.icon ?? (
            <span className={cn('size-2 rounded-sm', KIND_SWATCH[span.kind])} />
          )}
        </span>
        <span className="grid min-w-0 flex-1">
          <span
            className="font-medium [overflow-wrap:anywhere] text-[var(--color-text-primary)]"
            dir="auto"
          >
            {span.name}
          </span>
          <span className="text-xs [overflow-wrap:anywhere] text-[var(--color-text-tertiary)]">
            {KIND_LABEL[span.kind]}
            {subtitle ? ` · ${subtitle}` : ''}
          </span>
        </span>
        <span
          className={cn(
            'shrink-0 rounded px-1.5 text-[11px] font-medium',
            STATUS_PILL[span.status],
          )}
        >
          {STATUS_LABEL[span.status]}
        </span>
        <button
          type="button"
          aria-label="Close details"
          className="grid size-7 shrink-0 place-items-center rounded-md text-[var(--color-text-tertiary)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-bg-accent)] focus-visible:outline-none"
          onClick={onClose}
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      <dl className="grid grid-cols-3 gap-2 rounded-md bg-[var(--color-bg-subtle)] px-2.5 py-2">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[10px] font-medium tracking-wider text-[var(--color-text-tertiary)] uppercase">
              {label}
            </dt>
            <dd className="font-medium text-[var(--color-text-primary)] tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {span.error ? (
        <p className="flex gap-2 rounded-md bg-red-500/10 px-2.5 py-2 text-xs text-[var(--color-text-danger)]">
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-3 shrink-0"
          />
          <span className="min-w-0 [overflow-wrap:anywhere]" dir="auto">
            {span.error}
          </span>
        </p>
      ) : null}
      {span.input ? <SpanText label="Input" text={span.input} /> : null}
      {span.output ? <SpanText label="Output" text={span.output} /> : null}
    </div>
  );
}

function SpanText({ label, text }: { label: string; text: string }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-[10px] font-medium tracking-wider text-[var(--color-text-tertiary)] uppercase">
        {label}
      </span>
      <p className="line-clamp-3 text-xs [overflow-wrap:anywhere]" dir="auto">
        {text}
      </p>
    </div>
  );
}
