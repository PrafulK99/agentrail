'use client';

import { useId } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type {
  AgentReadinessScanDetail,
  AgentReadinessScanView,
  ReadinessGrade,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useReadinessScan } from '../../api/agent-readiness/queries';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { readFailure } from '../../lib/api-error-message';
import { routes } from '../../lib/routes';
import { timeAgo } from '../executions/format';
import {
  readinessCopy as copy,
  readinessTerms as terms,
  scanCopy,
} from './copy';
import { dayLabel, latestFinished, nextFixes, scoreText } from './format';
import {
  CoverageTerm,
  GradeName,
  LayerBar,
  LayerRings,
  ScoreDelta,
  ScoreRing,
  finishedScores,
  hasPrevious,
  layerColor,
} from './score-parts';

type Result = NonNullable<AgentReadinessScanDetail['result']>;

// How many fixes the overview names before "N more fixes".
const FIXES_SHOWN = 3;

const card = 'flex min-w-0 flex-col gap-3 rounded-md border px-6 py-5';
const cardTitle = 'text-sm font-semibold';

// The latest finished scan: its score card, how the score moved over time,
// and how much of the site the scan read.
export function ScoreBand({
  scans,
  readAt,
}: {
  scans: readonly AgentReadinessScanView[];
  // When the scans were read, for "scanned 6 days ago".
  readAt: number;
}) {
  const finished = latestFinished(scans);
  if (!finished || finished.score === null || finished.grade === null) {
    return (
      <section data-tour="scores">
        <EmptyState
          illustration={<RaccoonIllustration />}
          title={copy.noScore}
          description={copy.noScoreHint}
        />
      </section>
    );
  }
  return (
    <FinishedScore
      scan={finished}
      score={finished.score}
      grade={finished.grade}
      scans={scans}
      readAt={readAt}
    />
  );
}

function OverviewRing({
  result,
  pending,
  score,
  grade,
}: {
  result: Result | undefined;
  pending: boolean;
  score: number;
  grade: ReadinessGrade;
}) {
  if (result) return <LayerRings score={score} layers={result.layers} />;
  if (pending)
    return (
      <Skeleton aria-hidden="true" className="size-[132px] rounded-full" />
    );
  return <ScoreRing score={score} grade={grade} />;
}

function FinishedScore({
  scan,
  score,
  grade,
  scans,
  readAt,
}: {
  scan: AgentReadinessScanView;
  score: number;
  grade: ReadinessGrade;
  scans: readonly AgentReadinessScanView[];
  readAt: number;
}) {
  // The layers, pages and fixes come from the scan's detail, the read its
  // page reuses.
  const detail = useReadinessScan(scan.id);
  // A finished scan always has its result; null only before it is scored.
  const result =
    detail.data?.scan.id === scan.id
      ? (detail.data.result ?? undefined)
      : undefined;
  const pending = result === undefined && detail.isPending;
  const failed = result === undefined && detail.isError;
  const fixes = result ? nextFixes(result.checks) : [];
  return (
    <>
      <section
        data-tour="scores"
        aria-labelledby="readiness-score-title"
        className="grid min-w-0 grid-cols-1 rounded-md border lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]"
      >
        <div className="flex min-w-0 flex-col gap-4 px-6 py-5">
          <h2 id="readiness-score-title" className="sr-only">
            {copy.score}
          </h2>
          <div className="flex min-w-0 items-center gap-6">
            <OverviewRing
              result={result}
              pending={pending}
              score={score}
              grade={grade}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-1">
                  <GradeName grade={grade} className="text-[22px] leading-7" />
                  <InfoTip label={aboutLabel(copy.grade)}>
                    {tooltips.readiness.grade}
                  </InfoTip>
                </div>
                <p className="text-[13px] text-muted-foreground">
                  {hasPrevious(scan, scans) ? (
                    <>
                      <ScoreDelta scan={scan} scans={scans} />
                      {' · '}
                    </>
                  ) : null}
                  {copy.scannedAgo(
                    timeAgo(scan.endedAt ?? scan.createdAt, readAt),
                  )}
                </p>
              </div>
              {result ? (
                <LayerRows layers={result.layers} />
              ) : pending ? (
                <div aria-hidden="true" className="flex flex-col gap-2">
                  {(
                    ['discovery', 'access', 'usability', 'payments'] as const
                  ).map((id) => (
                    <Skeleton key={id} className="h-5 w-full" />
                  ))}
                </div>
              ) : null}
            </div>
          </div>
          {failed ? (
            <RequestError
              error={detail.error}
              message={readFailure(detail.error, copy.detailFailed)}
              retry={() => void detail.refetch()}
            />
          ) : null}
          <Button asChild size="sm" variant="primary" className="w-fit">
            <Link href={routes.agentReadinessScan(scan.id)}>
              {copy.openScan}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </div>
        {fixes.length > 0 ? (
          <FixNext
            scanId={scan.id}
            score={score}
            layers={result?.layers ?? []}
            fixes={fixes}
          />
        ) : pending ? (
          <div aria-hidden="true" className="flex flex-col gap-3 p-5">
            <div className="flex flex-col gap-3 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-canvas)] p-4">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          </div>
        ) : null}
      </section>
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <ScoreOverTime scans={scans} />
        <Coverage scan={scan} result={result} pending={pending} />
      </div>
    </>
  );
}

// Each layer's result on its weight: the one place the overview prints them.
function LayerRows({ layers }: { layers: Result['layers'] }) {
  return (
    <ul className="flex flex-col gap-2">
      {layers.map((layer) => (
        <li
          key={layer.id}
          className="grid grid-cols-[minmax(0,1fr)_64px_minmax(48px,96px)] items-center gap-3 text-[13px]"
        >
          <span
            className={`flex min-w-0 items-center gap-1.5 ${layer.score === null ? 'text-muted-foreground' : 'font-medium'}`}
          >
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full"
              style={{ background: layerColor[layer.id] }}
            />
            {terms.layers[layer.id]}
            <InfoTip label={aboutLabel(terms.layers[layer.id])}>
              {tooltips.readinessLayer[layer.id]}
            </InfoTip>
          </span>
          {layer.score === null ? (
            <span className="text-right text-[var(--color-text-tertiary)]">
              {scanCopy.layerNotApplicable}
            </span>
          ) : (
            <span className="text-right font-numeric font-semibold tabular-nums">
              {scoreText(layer.score)}
              <span className="font-medium text-[var(--color-text-tertiary)]">
                {' '}
                / {String(layer.weight)}
              </span>
            </span>
          )}
          <LayerBar
            score={layer.score}
            weight={layer.weight}
            className="h-1.5"
          />
        </li>
      ))}
    </ul>
  );
}

function FixNextDotPattern() {
  const patternId = useId();
  return (
    <svg
      aria-hidden="true"
      data-slot="fix-next-dots"
      className="pointer-events-none absolute inset-0 size-full text-[var(--color-border-strong)] opacity-55 select-none"
    >
      <defs>
        <pattern
          id={patternId}
          width="12"
          height="12"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="2" cy="2" r="1" fill="currentColor" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} />
    </svg>
  );
}

// Independent per-check fixGain estimates can sum past what the scan or a
// single layer can still earn; bound each layer by its remaining weight and
// the combined total by the remaining headroom to 100.
function combinedFixGain(
  fixes: ReturnType<typeof nextFixes<Result['checks'][number]>>,
  score: number,
  layers: Result['layers'],
) {
  const layerHeadroom = new Map<Result['layers'][number]['id'], number>();
  for (const layer of layers) {
    if (layer.score !== null) {
      layerHeadroom.set(layer.id, Math.max(0, layer.weight - layer.score));
    }
  }
  const byLayer = new Map<Result['layers'][number]['id'], number>();
  for (const { check, gain } of fixes) {
    byLayer.set(check.layer, (byLayer.get(check.layer) ?? 0) + gain);
  }
  let sum = 0;
  for (const [layerId, raw] of byLayer) {
    const headroom = layerHeadroom.get(layerId);
    sum += headroom === undefined ? raw : Math.min(raw, headroom);
  }
  const overallHeadroom = Math.max(0, 100 - score);
  return Math.max(0, Math.round(Math.min(sum, overallHeadroom)));
}

// The three fixes that add the most points, each opening its check, then
// how many more there are, inset on a subtle dotted surface motif.
function FixNext({
  scanId,
  score,
  layers,
  fixes,
}: {
  scanId: string;
  score: number;
  layers: Result['layers'];
  fixes: ReturnType<typeof nextFixes<Result['checks'][number]>>;
}) {
  const shown = fixes.slice(0, FIXES_SHOWN);
  const more = fixes.length - shown.length;
  const totalGain = combinedFixGain(fixes, score, layers);
  return (
    <div className="relative flex min-w-0 items-center overflow-hidden p-5">
      <FixNextDotPattern />
      <div className="relative z-10 flex w-full min-w-0 flex-col rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-canvas)] px-4 py-3.5 shadow-xs">
        <div className="flex items-center gap-2 pb-1.5">
          <h2 className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            {copy.fixNext}
          </h2>
          {totalGain > 0 ? (
            <span
              data-slot="fix-next-total"
              className="font-numeric text-xs font-semibold text-[var(--color-text-success)] tabular-nums"
            >
              +{String(totalGain)}
              <span className="sr-only">
                {' '}
                {copy.pointsWord(totalGain)} {copy.ifFixed}
              </span>
            </span>
          ) : null}
        </div>
        <ol className="flex flex-col divide-y divide-[var(--color-border-subtle)]">
          {shown.map(({ check, gain }) => (
            <li
              key={check.id}
              className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-baseline gap-2 py-2"
            >
              <span className="font-numeric text-xs font-semibold text-[var(--color-text-success)] tabular-nums">
                +{String(gain)}
                <span className="sr-only">
                  {' '}
                  {copy.pointsWord(gain)} {copy.ifFixed}
                </span>
              </span>
              <Link
                href={routes.agentReadinessScanCheck(scanId, check.id)}
                className="truncate text-[13px] font-medium text-foreground underline-offset-4 hover:underline"
              >
                {check.name}
              </Link>
            </li>
          ))}
        </ol>
        {more > 0 ? (
          <Link
            href={routes.agentReadinessScan(scanId)}
            className="mt-1 border-t border-[var(--color-border-subtle)] pt-2.5 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {copy.moreFixes(more)}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

// Where an A grade starts (`gradeOf` in the readiness engine).
const A_GRADE_FROM = 90;

const chart = {
  width: 560,
  height: 210,
  left: 28,
  right: 28,
  top: 28,
  bottom: 26,
};

// Only so many labels fit along the line; past that, every few points.
const LABELS_SHOWN = 12;

function monotoneTangents(coords: readonly { x: number; y: number }[]) {
  const n = coords.length;
  const secants = Array.from({ length: n - 1 }, (_, i) => {
    const a = coords[i];
    const b = coords[i + 1];
    if (!a || !b || b.x === a.x) return 0;
    return (b.y - a.y) / (b.x - a.x);
  });
  const tangents = new Array<number>(n).fill(0);
  tangents[0] = secants[0] ?? 0;
  tangents[n - 1] = secants[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i += 1) {
    const prev = secants[i - 1] ?? 0;
    const next = secants[i] ?? 0;
    tangents[i] = prev * next <= 0 ? 0 : (prev + next) / 2;
  }
  for (let i = 0; i < n - 1; i += 1) {
    const slope = secants[i] ?? 0;
    if (slope === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = (tangents[i] ?? 0) / slope;
    const b = (tangents[i + 1] ?? 0) / slope;
    const mag = Math.hypot(a, b);
    if (mag > 3) {
      const scale = 3 / mag;
      tangents[i] = scale * a * slope;
      tangents[i + 1] = scale * b * slope;
    }
  }
  return tangents;
}

// Fritsch-Carlson monotone cubic spline so flat stretches stay flat and curves
// never overshoot [0, 100].
function smoothCurvePath(coords: readonly { x: number; y: number }[]) {
  const first = coords[0];
  if (coords.length < 2 || !first) return '';
  const tangents = monotoneTangents(coords);
  const parts = [`M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`];
  for (let i = 0; i < coords.length - 1; i += 1) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    if (!p0 || !p1) continue;
    const dx = (p1.x - p0.x) / 3;
    const cp1x = p0.x + dx;
    const cp1y = p0.y + (tangents[i] ?? 0) * dx;
    const cp2x = p1.x - dx;
    const cp2y = p1.y - (tangents[i + 1] ?? 0) * dx;
    parts.push(
      `C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    );
  }
  return parts.join(' ');
}

const A_GRADE_LABEL_WIDTH = 72;
const LABEL_ASCENT = 11;
const LABEL_DESCENT = 2;
const SCORE_LABEL_OFFSET = 10;
const SCORE_LABEL_HALF_WIDTH = 15;
const LABEL_CLEARANCE = 2;

function rectsOverlap(
  a: { x0: number; x1: number; y0: number; y1: number },
  b: { x0: number; x1: number; y0: number; y1: number },
) {
  return (
    a.x0 < b.x1 + LABEL_CLEARANCE &&
    a.x1 + LABEL_CLEARANCE > b.x0 &&
    a.y0 < b.y1 + LABEL_CLEARANCE &&
    a.y1 + LABEL_CLEARANCE > b.y0
  );
}

// Pick the first clean corner around the dashed A-grade line that clears every
// plotted circle and score label, preferring left-above-line as in Figma.
function aGradeLabelLayout(
  coords: readonly { x: number; y: number }[],
  labelled: (index: number) => boolean,
  lineY: number,
) {
  const obstacles = coords.flatMap((coord, index) => {
    const marker = {
      x0: coord.x - 5,
      x1: coord.x + 5,
      y0: coord.y - 5,
      y1: coord.y + 5,
    };
    if (!labelled(index)) return [marker];
    const scoreBaseline = coord.y - SCORE_LABEL_OFFSET;
    return [
      marker,
      {
        x0: coord.x - SCORE_LABEL_HALF_WIDTH,
        x1: coord.x + SCORE_LABEL_HALF_WIDTH,
        y0: scoreBaseline - LABEL_ASCENT,
        y1: scoreBaseline + LABEL_DESCENT,
      },
    ];
  });
  const candidates = [
    { x: chart.left, y: lineY - 8, anchor: 'start' as const },
    { x: chart.width - chart.right, y: lineY - 8, anchor: 'end' as const },
    { x: chart.left, y: lineY + 14, anchor: 'start' as const },
    { x: chart.width - chart.right, y: lineY + 14, anchor: 'end' as const },
  ];
  for (const candidate of candidates) {
    const box = {
      x0:
        candidate.anchor === 'start'
          ? candidate.x
          : candidate.x - A_GRADE_LABEL_WIDTH,
      x1:
        candidate.anchor === 'start'
          ? candidate.x + A_GRADE_LABEL_WIDTH
          : candidate.x,
      y0: candidate.y - LABEL_ASCENT,
      y1: candidate.y + LABEL_DESCENT,
    };
    if (!obstacles.some((obstacle) => rectsOverlap(box, obstacle))) {
      return candidate;
    }
  }
  return candidates[0] as (typeof candidates)[number];
}

// The finished scans' scores as a smooth curved area chart, each point
// labelled, dates beneath and a dashed line where an A grade starts.
function ScoreOverTime({
  scans,
}: {
  scans: readonly AgentReadinessScanView[];
}) {
  const areaGradientId = useId();
  const points = finishedScores(scans);
  const plotWidth = chart.width - chart.left - chart.right;
  const plotHeight = chart.height - chart.top - chart.bottom;
  const baselineY = chart.top + plotHeight;
  const x = (index: number) =>
    chart.left +
    (points.length === 1
      ? plotWidth / 2
      : (index / (points.length - 1)) * plotWidth);
  const y = (score: number) => chart.top + (1 - score / 100) * plotHeight;
  const coords = points.map(({ score }, index) => ({
    x: x(index),
    y: y(score),
  }));
  const curvePath = smoothCurvePath(coords);
  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const areaPath =
    curvePath && firstCoord && lastCoord
      ? `${curvePath} L ${lastCoord.x.toFixed(2)} ${baselineY.toFixed(2)} L ${firstCoord.x.toFixed(2)} ${baselineY.toFixed(2)} Z`
      : '';
  const every = Math.ceil(points.length / LABELS_SHOWN);
  const labelled = (index: number) =>
    index === points.length - 1 || index % every === 0;
  const thresholdLabel = aGradeLabelLayout(coords, labelled, y(A_GRADE_FROM));
  return (
    <section aria-labelledby="readiness-trend-title" className={card}>
      <div className="flex items-baseline gap-2">
        <h2 id="readiness-trend-title" className={cardTitle}>
          {copy.scoreOverTime}
        </h2>
        {points.length > 0 ? (
          <span className="text-xs text-muted-foreground">
            {copy.lastScans(points.length)}
          </span>
        ) : null}
      </div>
      <svg
        role="img"
        aria-label={copy.scoreTrend(points.map(({ score }) => score))}
        viewBox={`0 0 ${String(chart.width)} ${String(chart.height)}`}
        className="h-auto w-full overflow-visible text-[11px]"
      >
        <defs>
          <linearGradient id={areaGradientId} x1="0" y1="0" x2="0" y2="1">
            <stop
              offset="0%"
              stopColor="var(--color-text-primary)"
              stopOpacity={0.1}
            />
            <stop
              offset="100%"
              stopColor="var(--color-text-primary)"
              stopOpacity={0.01}
            />
          </linearGradient>
        </defs>
        <line
          data-threshold={A_GRADE_FROM}
          x1={chart.left}
          x2={chart.width - chart.right}
          y1={y(A_GRADE_FROM)}
          y2={y(A_GRADE_FROM)}
          stroke="var(--color-text-success)"
          strokeOpacity={0.45}
          strokeDasharray="4 4"
        />
        <text
          data-slot="a-grade-label"
          x={thresholdLabel.x}
          y={thresholdLabel.y}
          textAnchor={thresholdLabel.anchor}
          fill="var(--color-text-success)"
          className="font-medium"
        >
          {copy.aGradeLine(A_GRADE_FROM)}
        </text>
        <line
          x1={chart.left}
          x2={chart.width - chart.right}
          y1={baselineY}
          y2={baselineY}
          stroke="var(--color-border-subtle)"
        />
        {areaPath ? (
          <path
            data-slot="score-area"
            d={areaPath}
            fill={`url(#${areaGradientId})`}
          />
        ) : null}
        {curvePath ? (
          <path
            data-slot="score-curve"
            fill="none"
            stroke="var(--color-text-primary)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            d={curvePath}
          />
        ) : null}
        {points.map(({ at, score }, index) => (
          <g key={at}>
            <circle
              cx={x(index)}
              cy={y(score)}
              r={4}
              fill="var(--color-bg-canvas)"
              stroke="var(--color-text-primary)"
              strokeWidth={2}
            />
            {labelled(index) ? (
              <>
                <text
                  data-slot="score-label"
                  x={x(index)}
                  y={y(score) - SCORE_LABEL_OFFSET}
                  textAnchor="middle"
                  className="font-numeric font-semibold"
                  fill="var(--color-text-primary)"
                >
                  {scoreText(score)}
                </text>
                <text
                  x={x(index)}
                  y={chart.height - 6}
                  textAnchor="middle"
                  fill="var(--color-text-tertiary)"
                >
                  {dayLabel(at)}
                </text>
              </>
            ) : null}
          </g>
        ))}
      </svg>
    </section>
  );
}

const percent = new Intl.NumberFormat('en', {
  style: 'percent',
  maximumFractionDigits: 0,
});

const WAFFLE_COLS = 32;
const WAFFLE_ROWS = 8;
const WAFFLE_TOTAL = WAFFLE_COLS * WAFFLE_ROWS;

type WaffleCategory = 'read' | 'rendered' | 'cut_short' | 'empty';

const WAFFLE_FILL: Record<WaffleCategory, string> = {
  read: 'var(--color-text-primary)',
  rendered: 'var(--chart-1)',
  cut_short: 'var(--dot-warning)',
  empty: 'var(--color-border-subtle)',
};

// Largest-remainder apportionment across the three coverage buckets, keeping at
// least one visible dot for every non-zero category.
function allocateWaffleDots(
  readPlain: number,
  readJs: number,
  cutShortCount: number,
  slots = WAFFLE_TOTAL,
): readonly WaffleCategory[] {
  const total = readPlain + readJs + cutShortCount;
  if (total <= 0) return Array<WaffleCategory>(slots).fill('empty');
  const entries: { key: Exclude<WaffleCategory, 'empty'>; count: number }[] = [
    { key: 'read', count: readPlain },
    { key: 'rendered', count: readJs },
    { key: 'cut_short', count: cutShortCount },
  ];
  const exact = entries.map((entry) => ({
    ...entry,
    quota: (entry.count / total) * slots,
  }));
  const allocated = exact.map((entry) => ({
    ...entry,
    dots: entry.count > 0 ? Math.max(1, Math.floor(entry.quota)) : 0,
  }));
  let assigned = allocated.reduce((sum, entry) => sum + entry.dots, 0);
  while (assigned < slots) {
    const best = allocated
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.quota - b.dots - (a.quota - a.dots))[0];
    if (!best) break;
    best.dots += 1;
    assigned += 1;
  }
  while (assigned > slots) {
    const best = allocated
      .filter((entry) => entry.dots > 1)
      .sort((a, b) => a.quota - a.dots - (b.quota - b.dots))[0];
    if (!best) break;
    best.dots -= 1;
    assigned -= 1;
  }
  const result: WaffleCategory[] = [];
  for (const entry of allocated) {
    for (let i = 0; i < entry.dots; i += 1) result.push(entry.key);
  }
  return result;
}

function CoverageWaffle({
  readPlain,
  readJs,
  cutShortCount,
}: {
  readPlain: number;
  readJs: number;
  cutShortCount: number;
}) {
  const dots = allocateWaffleDots(readPlain, readJs, cutShortCount);
  const pitch = 9;
  const radius = 2.6;
  const width = WAFFLE_COLS * pitch;
  const height = WAFFLE_ROWS * pitch;
  return (
    <svg
      aria-hidden="true"
      data-slot="coverage-waffle"
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      className="h-auto w-full"
    >
      {dots.map((category, index) => {
        const col = index % WAFFLE_COLS;
        const row = Math.floor(index / WAFFLE_COLS);
        return (
          <circle
            key={index}
            data-category={category}
            cx={col * pitch + pitch / 2}
            cy={row * pitch + pitch / 2}
            r={radius}
            fill={WAFFLE_FILL[category]}
          />
        );
      })}
    </svg>
  );
}

// How many pages the scan read, plain and with JavaScript, and, when it ran
// out of time, how many it found but never read.
function Coverage({
  scan,
  result,
  pending,
}: {
  scan: AgentReadinessScanView;
  result: Result | undefined;
  pending: boolean;
}) {
  const pages = result?.pageCoverage;
  const cutShort = scan.coverage === 'budget_ran_out';
  const readPlain = pages ? Math.max(0, pages.captured - pages.rendered) : 0;
  const readJs = pages ? Math.max(0, pages.rendered) : 0;
  const cutShortCount =
    pages && cutShort ? Math.max(0, pages.found - pages.captured) : 0;
  return (
    <section aria-labelledby="readiness-coverage-title" className={card}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="readiness-coverage-title" className={cardTitle}>
          {copy.coverage}
        </h2>
        {scan.coverage && scan.coverage !== 'done' ? (
          <CoverageTerm coverage={scan.coverage} />
        ) : null}
      </div>
      {pages ? (
        <div className="flex flex-1 flex-col justify-between gap-4">
          <p className="flex flex-wrap items-baseline gap-1.5">
            {cutShort && pages.found > 0 ? (
              <>
                <span className="font-numeric text-2xl leading-none font-semibold text-foreground tabular-nums">
                  {percent.format(pages.captured / pages.found)}
                </span>{' '}
                <span className="text-sm text-muted-foreground">
                  {copy.ofPagesRead(pages.found)}
                </span>
              </>
            ) : (
              <>
                <span className="font-numeric text-2xl leading-none font-semibold text-foreground tabular-nums">
                  {pages.captured.toLocaleString('en-US')}
                </span>{' '}
                <span className="text-sm text-muted-foreground">
                  {copy.pagesReadNoun(pages.captured)}
                </span>
              </>
            )}
          </p>
          <CoverageWaffle
            readPlain={readPlain}
            readJs={readJs}
            cutShortCount={cutShortCount}
          />
          <dl className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
            <CoverageLegendItem
              label={copy.read}
              value={readPlain}
              color={WAFFLE_FILL.read}
            />
            <CoverageLegendItem
              label={copy.readWithJavaScript}
              value={readJs}
              color={WAFFLE_FILL.rendered}
              tip={tooltips.readiness.pagesRendered}
            />
            {cutShort ? (
              <CoverageLegendItem
                label={copy.cutShort}
                value={cutShortCount}
                color={WAFFLE_FILL.cut_short}
              />
            ) : null}
          </dl>
        </div>
      ) : pending ? (
        <div aria-hidden="true" className="flex flex-col gap-3">
          <Skeleton className="h-6 w-44" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-4 w-56" />
        </div>
      ) : null}
    </section>
  );
}

function CoverageLegendItem({
  label,
  value,
  color,
  tip,
}: {
  label: string;
  value: number;
  color: string;
  tip?: string;
}) {
  return (
    <div className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ background: color }}
      />
      <dt className="inline-flex items-center gap-1 text-muted-foreground">
        {label}
        {tip ? <InfoTip label={aboutLabel(label)}>{tip}</InfoTip> : null}
      </dt>
      <dd className="font-numeric font-semibold text-foreground tabular-nums">
        {value.toLocaleString('en-US')}
      </dd>
    </div>
  );
}
