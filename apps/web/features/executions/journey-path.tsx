'use client';

import { useEffect, useRef, useState } from 'react';
import { CircleX, Clock, Undo2 } from 'lucide-react';
import { cn } from '@agentrail/ui/lib/utils';
import { journeyCopy as copy } from './copy';
import { secondsLabel } from './format';
import { pathRows, type PathChip } from './journey-path-layout';
import type { JourneyReport } from './journey-report';
import { ACTION_ICONS, stageColour } from './journey-style';
import { clock, stepLabel } from './journey-view';

// The chip grid, in pixels.
const CHIP_WIDTH = 176;
const CHIP_HEIGHT = 32;
const GAP = 14;
const LINE_HEIGHT = 48;
const LABEL_WIDTH = 124;

const left = (chip: PathChip) => LABEL_WIDTH + chip.column * (CHIP_WIDTH + GAP);
const top = (chip: PathChip) => chip.line * LINE_HEIGHT;

/**
 * The path: each stretch in one stage
 * is a row of chips hanging from the row before, wrapping at the card's
 * width; a dashed red connector marks every return. Chips after the playhead
 * are faded.
 */
export function JourneyPath({
  report,
  index,
  onSelect,
}: {
  report: JourneyReport;
  index: number;
  onSelect: (index: number) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = frame.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const columns = Math.max(
    1,
    Math.floor((width - LABEL_WIDTH + GAP) / (CHIP_WIDTH + GAP)),
  );
  const rows = pathRows(report, columns);
  const lines = (rows.at(-1)?.chips.at(-1)?.line ?? 0) + 1;
  const slowest = report.slowest[0]?.index;

  // From under a chip down to the next one's side.
  const elbow = (from: PathChip, to: PathChip) => {
    const x = left(from) + 18;
    const toY = top(to) + CHIP_HEIGHT / 2;
    return left(to) >= x
      ? `M${String(x)},${String(top(from) + CHIP_HEIGHT)} V${String(toY)} H${String(left(to))}`
      : `M${String(x)},${String(top(from) + CHIP_HEIGHT)} V${String(top(to) - 8)} H${String(left(to) + 18)} V${String(top(to))}`;
  };

  return (
    <div ref={frame} className="relative min-w-0">
      {width === 0 ? null : (
        <div className="relative" style={{ height: lines * LINE_HEIGHT }}>
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 size-full overflow-visible"
          >
            {rows.map((row, place) => {
              const previous = rows[place - 1]?.chips.at(-1);
              const [first] = row.chips;
              const reached = (first?.index ?? 0) <= index;
              return (
                <g key={place} opacity={reached ? 1 : 0.35}>
                  {row.chips.map((chip, n) => {
                    const before = row.chips[n - 1];
                    if (before === undefined) return null;
                    return before.line === chip.line ? (
                      <path
                        key={chip.index}
                        d={`M${String(left(before) + CHIP_WIDTH)},${String(top(chip) + CHIP_HEIGHT / 2)} H${String(left(chip))}`}
                        stroke="var(--color-border-strong)"
                        strokeWidth={1.5}
                      />
                    ) : (
                      <path
                        key={chip.index}
                        d={elbow(before, chip)}
                        fill="none"
                        stroke="var(--color-border-strong)"
                        strokeWidth={1.5}
                      />
                    );
                  })}
                  {previous !== undefined && first !== undefined ? (
                    <path
                      d={elbow(previous, first)}
                      fill="none"
                      stroke={
                        row.entry.after === null
                          ? 'var(--color-border-strong)'
                          : 'var(--destructive)'
                      }
                      strokeDasharray={
                        row.entry.after === null ? undefined : '4 3'
                      }
                      strokeWidth={1.5}
                    />
                  ) : null}
                </g>
              );
            })}
          </svg>
          {rows.map((row) => (
            <div
              key={`label-${String(row.entry.startSeconds)}`}
              className="absolute left-0 flex flex-col text-[12px] leading-tight"
              style={{ top: row.line * LINE_HEIGHT, width: LABEL_WIDTH - 12 }}
            >
              <span className="flex items-center gap-1 font-semibold">
                {row.entry.after === null ? null : (
                  <>
                    <Undo2 aria-hidden="true" className="size-3 shrink-0" />
                    <span className="sr-only">{copy.path.returned}</span>
                  </>
                )}
                <span className="truncate">
                  {copy.shortStages[row.entry.stage]}
                </span>
              </span>
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {copy.path.rowPlace(
                  clock(row.entry.startSeconds),
                  secondsLabel(row.entry.seconds),
                )}
              </span>
            </div>
          ))}
          {rows.flatMap((row) =>
            row.chips.map((chip) => {
              const placed = report.order[chip.index];
              if (placed === undefined) return null;
              const { step, stage } = placed;
              const Icon = ACTION_ICONS[step.action];
              const colour = step.failed
                ? 'var(--destructive)'
                : stageColour(stage);
              const selected = chip.index === index;
              return (
                <button
                  key={chip.index}
                  type="button"
                  aria-current={selected ? 'step' : undefined}
                  onClick={() => onSelect(chip.index)}
                  className={cn(
                    'absolute flex cursor-pointer items-center gap-1.5 border px-2 text-left text-[13px] transition-opacity focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none',
                    step.failed && 'text-destructive',
                    selected && 'outline-2 outline-offset-2 outline-foreground',
                    chip.index > index && 'opacity-35',
                  )}
                  style={{
                    left: left(chip),
                    top: top(chip),
                    width: CHIP_WIDTH,
                    height: CHIP_HEIGHT,
                    borderColor: colour,
                    background: `color-mix(in srgb, ${colour} 12%, var(--card))`,
                  }}
                >
                  <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="truncate">{stepLabel(step, stage)}</span>
                  <span className="sr-only">
                    {copy.stepAt(clock(step.startSeconds))}
                  </span>
                  {step.failed ? (
                    <>
                      <CircleX
                        aria-hidden="true"
                        className="absolute -top-2 -right-2 size-4 rounded-full bg-card text-destructive"
                      />
                      <span className="sr-only">{copy.stepFailed}</span>
                    </>
                  ) : null}
                  {chip.index === slowest ? (
                    <>
                      <Clock
                        aria-hidden="true"
                        className={cn(
                          'absolute -top-2 size-4 rounded-full bg-card',
                          // Beside the failed badge when the step has both.
                          step.failed ? 'right-3.5' : '-right-2',
                        )}
                      />
                      <span className="sr-only">, {copy.path.slowest}</span>
                    </>
                  ) : null}
                </button>
              );
            }),
          )}
        </div>
      )}
    </div>
  );
}
