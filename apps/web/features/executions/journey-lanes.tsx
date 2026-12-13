'use client';

import { useState, type MouseEvent, type ReactNode } from 'react';
import { CircleX, Undo2 } from 'lucide-react';
import type { SimulationJourneyStage } from '@agentrail/contracts';
import { FilterChip } from '@agentrail/ui/components/filter-chip';
import { cn } from '@agentrail/ui/lib/utils';
import { journeyCopy as copy } from './copy';
import type { JourneyReport } from './journey-report';
import { stageColour, stageTextColour } from './journey-style';
import { clock, stepLabel, type Journey } from './journey-view';

const { lanes: words } = copy;

type Chip = SimulationJourneyStage | 'failed' | 'returns';

// Axis steps in seconds: the first that marks the run at most eight times.
const AXIS_STEPS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const AXIS_MARKS = 8;

/**
 * Lanes on one time axis: stages,
 * steps, returns, and bytes received, with the playhead across them. A click
 * on a lane moves the playhead to that time. Chips above turn on or off;
 * while any is on, marks outside the chosen ones fade.
 */
export function JourneyLanes({
  journey,
  report,
  index,
  playhead,
  onSeek,
}: {
  journey: Journey;
  report: JourneyReport;
  index: number;
  playhead: number;
  onSeek: (seconds: number) => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<Chip>>(new Set());
  const toggle = (chip: Chip, on: boolean) =>
    setChosen((now) => {
      const next = new Set(now);
      if (on) next.add(chip);
      else next.delete(chip);
      return next;
    });
  // Whether a mark stays bright: always with no chip on, else when one of
  // its chips is.
  const bright = (...chips: readonly Chip[]) =>
    chosen.size === 0 || chips.some((chip) => chosen.has(chip));
  // The chips a step's marks answer to: its stage, a failure, a return.
  const returning = new Set(report.returns.flatMap((entry) => entry.steps));
  const chipsOf = (place: number): Chip[] => {
    const placed = report.order[place];
    if (placed === undefined) return [];
    return [
      placed.stage,
      ...(placed.step.failed ? (['failed'] as const) : []),
      ...(returning.has(place) ? (['returns'] as const) : []),
    ];
  };

  const total = report.seconds;
  const share = (seconds: number) =>
    `${String(total === 0 ? 0 : (seconds / total) * 100)}%`;
  const step = AXIS_STEPS.find((one) => total / one <= AXIS_MARKS) ?? 3600;
  const ticks = Array.from(
    { length: Math.floor(total / step) + 1 },
    (_, n) => n * step,
  );
  const most = Math.max(1, ...report.received);
  const seek = (event: MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onSeek(((event.clientX - box.left) / box.width) * total);
  };
  const reached = journey.stages.filter((view) => view.state === 'reached');

  return (
    <section
      aria-label={words.label}
      className="flex flex-col gap-3 border bg-card p-3"
    >
      <div className="flex flex-wrap gap-1.5">
        {reached.map((view) => (
          <FilterChip
            key={view.stage}
            pressed={chosen.has(view.stage)}
            onPressedChange={(on) => toggle(view.stage, on)}
          >
            <span
              aria-hidden="true"
              className="size-2"
              style={{ background: stageColour(view.stage) }}
            />
            {copy.stages[view.stage]}
          </FilterChip>
        ))}
        <FilterChip
          pressed={chosen.has('failed')}
          onPressedChange={(on) => toggle('failed', on)}
          className="text-destructive"
        >
          <CircleX aria-hidden="true" className="size-3" />
          {words.failed}
        </FilterChip>
        <FilterChip
          pressed={chosen.has('returns')}
          onPressedChange={(on) => toggle('returns', on)}
        >
          <Undo2 aria-hidden="true" className="size-3" />
          {words.wentBack}
        </FilterChip>
      </div>
      <div className="flex flex-col gap-1.5" aria-hidden="true">
        <Lane
          name={words.stages}
          ticks={ticks}
          share={share}
          playhead={playhead}
          onClick={seek}
        >
          {report.entries.map((entry) => (
            <span
              key={`${entry.stage}-${String(entry.startSeconds)}`}
              title={`${copy.stages[entry.stage]} · ${clock(entry.startSeconds)}`}
              className={cn(
                'absolute inset-y-1 flex items-center overflow-hidden px-1.5 text-[10px] font-semibold whitespace-nowrap transition-opacity motion-reduce:transition-none',
                !bright(
                  entry.stage,
                  ...(entry.after === null ? [] : (['returns'] as const)),
                ) && 'opacity-25',
              )}
              style={{
                left: share(entry.startSeconds),
                width: `calc(${share(entry.seconds)} - 1px)`,
                background: stageColour(entry.stage),
                color: stageTextColour(entry.stage),
              }}
            >
              {total > 0 && entry.seconds / total > 0.08
                ? copy.shortStages[entry.stage]
                : null}
            </span>
          ))}
        </Lane>
        <Lane
          name={words.steps}
          ticks={ticks}
          share={share}
          playhead={playhead}
          onClick={seek}
        >
          {report.order.map(({ step, stage }, place) => (
            <span
              key={place}
              title={stepLabel(step, stage)}
              className={cn(
                'absolute w-1 -translate-x-1/2 transition-opacity motion-reduce:transition-none',
                place === index ? 'inset-y-0 w-1.5' : 'inset-y-1.5',
                !bright(...chipsOf(place)) && 'opacity-25',
              )}
              style={{
                left: share(step.startSeconds),
                background: step.failed
                  ? 'var(--destructive)'
                  : place === index
                    ? 'var(--foreground)'
                    : stageColour(stage),
              }}
            />
          ))}
        </Lane>
        <Lane
          name={words.wentBack}
          ticks={ticks}
          share={share}
          playhead={playhead}
          onClick={seek}
        >
          {report.returns.map((entry) => (
            <Undo2
              key={`${entry.stage}-${String(entry.startSeconds)}`}
              className={cn(
                'absolute top-1.5 size-3.5 -translate-x-1/2 text-muted-foreground',
                !bright('returns', entry.stage) && 'opacity-25',
              )}
              style={{ left: share(entry.startSeconds) }}
            />
          ))}
        </Lane>
        <Lane
          name={words.networkIn}
          ticks={ticks}
          share={share}
          playhead={playhead}
          onClick={seek}
        >
          {report.received.map((received, place) =>
            received === 0 ? null : (
              <span
                key={place}
                className={cn(
                  'absolute bottom-0.5 w-1.5 -translate-x-1/2 transition-opacity motion-reduce:transition-none',
                  !bright(...chipsOf(place)) && 'opacity-25',
                )}
                style={{
                  left: share(report.order[place]?.step.startSeconds ?? 0),
                  height: `${String(Math.max(14, Math.sqrt(received / most) * 100))}%`,
                  background: 'var(--chart-3)',
                }}
              />
            ),
          )}
        </Lane>
        <div className="grid grid-cols-[80px_minmax(0,1fr)]">
          <span />
          <div className="relative h-4 font-mono text-[10px] text-muted-foreground">
            {ticks.map((tick) => (
              <span
                key={tick}
                className="absolute -translate-x-1/2"
                style={{ left: share(tick) }}
              >
                {clock(tick)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function Lane({
  name,
  ticks,
  share,
  playhead,
  onClick,
  children,
}: {
  name: string;
  ticks: readonly number[];
  share: (seconds: number) => string;
  playhead: number;
  onClick: (event: MouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[80px_minmax(0,1fr)] items-center">
      <span className="text-[11px] text-muted-foreground">{name}</span>
      <div
        onClick={onClick}
        className="relative h-7 cursor-pointer bg-muted/40"
      >
        {ticks.map((tick) => (
          <span
            key={tick}
            className="absolute inset-y-0 w-px bg-border"
            style={{ left: share(tick) }}
          />
        ))}
        {children}
        <span
          className="pointer-events-none absolute -inset-y-1 z-10 w-0.5 -translate-x-1/2 bg-foreground"
          style={{ left: share(playhead) }}
        />
      </div>
    </div>
  );
}
