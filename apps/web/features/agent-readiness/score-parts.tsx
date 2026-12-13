import type {
  AgentReadinessCoverage,
  AgentReadinessScanView,
  ReadinessGrade,
} from '@agentrail/contracts';
import type { AgentReadinessScanDetail } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { readinessCopy as copy, readinessTerms as terms } from './copy';
import {
  dayLabel,
  finishedInOrder,
  previousFinished,
  scoreDelta,
  scoreText,
} from './format';

type Layer = NonNullable<AgentReadinessScanDetail['result']>['layers'][number];

// What the overview and a scan's page both draw of a score: the rings, the
// grade with its name, how it moved, each layer's bar, how far the scan got
// and what a fix would add.

export const gradeInk = {
  'A+': 'text-[var(--color-text-success)]',
  A: 'text-[var(--color-text-success)]',
  B: 'text-foreground',
  C: 'text-[var(--tone-warning-ink)]',
  D: 'text-[var(--tone-error-ink)]',
  F: 'text-[var(--tone-error-ink)]',
} as const satisfies Record<ReadinessGrade, string>;

const gradeStroke = {
  'A+': 'var(--color-bg-success)',
  A: 'var(--color-bg-success)',
  B: 'var(--color-tab-indicator)',
  C: 'var(--tone-warning-ink)',
  D: 'var(--color-bg-danger-solid)',
  F: 'var(--color-bg-danger-solid)',
} as const satisfies Record<ReadinessGrade, string>;

// A healthy share is green, a weak one red, and the band between them amber.
function layerFill(score: number, weight: number) {
  const share = weight === 0 ? 0 : score / weight;
  if (share >= 0.7) return 'var(--color-bg-success)';
  if (share >= 0.4) return 'var(--tone-warning-ink)';
  return 'var(--color-bg-danger-solid)';
}

// The scan page's small ring: the score on 100, in the grade's colour.
export function ScoreRing({
  score,
  grade,
}: {
  score: number;
  grade: ReadinessGrade;
}) {
  const box = 60;
  const stroke = 6;
  const number = 'text-xl leading-7';
  const center = box / 2;
  const radius = (box - stroke) / 2 - 1;
  const circumference = 2 * Math.PI * radius;
  const filled = (Math.min(100, Math.max(0, score)) / 100) * circumference;
  return (
    <span
      className="relative grid shrink-0 place-items-center"
      style={{ width: box, height: box }}
    >
      <svg
        width={box}
        height={box}
        viewBox={`0 0 ${String(box)} ${String(box)}`}
        aria-hidden="true"
        className="absolute inset-0"
      >
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--color-bg-surface-2)"
          strokeWidth={stroke}
        />
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={gradeStroke[grade]}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${String(filled)} ${String(circumference)}`}
          transform={`rotate(-90 ${String(center)} ${String(center)})`}
        />
      </svg>
      <span className={`font-numeric font-semibold tabular-nums ${number}`}>
        <span className="sr-only">{copy.scoreOf(score)}</span>
        <span aria-hidden="true">{scoreText(score)}</span>
      </span>
    </span>
  );
}

const gradeBadge = {
  'A+': 'success',
  A: 'success',
  B: 'neutral',
  C: 'warning',
  D: 'error',
  F: 'error',
} as const satisfies Record<ReadinessGrade, string>;

/** The grade's name, then its letter as a chip. */
export function GradeName({
  grade,
  className,
}: {
  grade: ReadinessGrade;
  className: string;
}) {
  return (
    <p
      className={`flex flex-wrap items-center gap-x-2 font-semibold ${gradeInk[grade]} ${className}`}
    >
      <span>{terms.grades[grade]}</span>
      <Badge variant={gradeBadge[grade]}>
        <span className="sr-only">{copy.grade} </span>
        {grade}
      </Badge>
    </p>
  );
}

// The rings, outermost first, and the chart colour each layer takes; the
// layer rows beside them use the same colours.
export const ringLayers = ['discovery', 'access', 'usability'] as const;
export const layerColor = {
  discovery: 'var(--chart-1)',
  access: 'var(--chart-3)',
  usability: 'var(--chart-4)',
  payments: 'var(--chart-5)',
} as const satisfies Record<Layer['id'], string>;

/**
 * One ring per layer, Discovery outermost, each filled to the layer's share
 * of its weight; only the overall score is printed, in the middle.
 */
export function LayerRings({
  score,
  layers,
}: {
  score: number;
  layers: readonly Layer[];
}) {
  const box = 132;
  const stroke = 9;
  const gap = 4;
  const center = box / 2;
  return (
    <span
      className="relative grid shrink-0 place-items-center"
      style={{ width: box, height: box }}
    >
      <svg
        width={box}
        height={box}
        viewBox={`0 0 ${String(box)} ${String(box)}`}
        aria-hidden="true"
        className="absolute inset-0"
      >
        {ringLayers.map((id, index) => {
          const layer = layers.find((one) => one.id === id);
          const radius = center - stroke / 2 - index * (stroke + gap) - 1;
          const circumference = 2 * Math.PI * radius;
          const share =
            layer?.score == null || layer.weight === 0
              ? 0
              : Math.min(1, layer.score / layer.weight);
          return (
            <g key={id} data-ring={id}>
              <circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke="var(--color-bg-surface-2)"
                strokeWidth={stroke}
              />
              <circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke={layerColor[id]}
                strokeWidth={stroke}
                strokeLinecap="round"
                strokeDasharray={`${String(share * circumference)} ${String(circumference)}`}
                transform={`rotate(-90 ${String(center)} ${String(center)})`}
              />
            </g>
          );
        })}
      </svg>
      <span className="font-numeric text-[28px] leading-8 font-semibold tabular-nums">
        <span className="sr-only">{copy.scoreOf(score)}</span>
        <span aria-hidden="true">{scoreText(score)}</span>
      </span>
    </span>
  );
}

// How the score moved since the finished scan before it, among the scans
// read, as "↓ 7 since 17 Nov"; nothing when that scan is not among them.
export function ScoreDelta({
  scan,
  scans,
}: {
  scan: AgentReadinessScanView;
  scans: readonly AgentReadinessScanView[];
}) {
  const previous = previousFinished(scans, scan);
  const delta = scoreDelta(scan, previous);
  if (delta === undefined || previous === undefined) return null;
  const when = dayLabel(previous.createdAt);
  const [text, tone] =
    delta > 0
      ? [copy.upSince(delta, when), 'text-[var(--color-text-success)]']
      : delta < 0
        ? [copy.downSince(-delta, when), 'text-[var(--tone-error-ink)]']
        : [copy.unchangedSince(when), 'text-muted-foreground'];
  return <span className={`font-medium ${tone}`}>{text}</span>;
}

/** Whether the scan has a finished scan before it among those read. */
export function hasPrevious(
  scan: AgentReadinessScanView,
  scans: readonly AgentReadinessScanView[],
) {
  return scoreDelta(scan, previousFinished(scans, scan)) !== undefined;
}

/** The finished scans read so far, oldest first, each with its score. */
export function finishedScores(scans: readonly AgentReadinessScanView[]) {
  return finishedInOrder(scans)
    .flatMap((scan) =>
      scan.score === null ? [] : [{ at: scan.createdAt, score: scan.score }],
    )
    .toReversed();
}

/** A layer's result as a share of its weight; an empty track when N/A. */
export function LayerBar({
  score,
  weight,
  className,
}: {
  score: number | null;
  weight: number;
  className: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`block overflow-hidden rounded-[3px] bg-[var(--color-bg-surface-2)] ${className}`}
    >
      {score === null ? null : (
        <span
          className="block h-full rounded-[3px]"
          style={{
            width: `${String(weight === 0 ? 0 : (score / weight) * 100)}%`,
            background: layerFill(score, weight),
          }}
        />
      )}
    </span>
  );
}

const coverageDot = {
  done: 'bg-[var(--dot-success)]',
  budget_ran_out: 'bg-[var(--dot-warning)]',
  stopped: 'bg-[var(--dot-warning)]',
} as const satisfies Record<AgentReadinessCoverage, string>;

/** How far the scan got, with a dot: green when it covered its scope. */
export function CoverageTerm({
  coverage,
}: {
  coverage: AgentReadinessCoverage;
}) {
  return (
    <span className="inline-flex items-center gap-2 text-[13px] font-medium">
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full ${coverageDot[coverage]}`}
      />
      {terms.coverages[coverage]}
    </span>
  );
}

/** The points fixing a check would add to the score. */
export function GainBadge({ gain }: { gain: number }) {
  return (
    <Badge variant="success" className="font-numeric">
      +{String(gain)}
      <span className="sr-only">
        {' '}
        {copy.pointsWord(gain)} {copy.ifFixed}
      </span>
    </Badge>
  );
}
