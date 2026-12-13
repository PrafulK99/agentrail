import { useState } from 'react';
import type {
  SimulationAnalyticsContext,
  SimulationAnalyticsReport,
} from '@agentrail/contracts';
import { TrendChart } from '@agentrail/ui/components/chart';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { analyticsScreenCopy as copy } from './screen-copy';
import { flatTrendRuns } from './takeaways';
import { Section, SectionEmpty } from './section';
import {
  atcrByPair,
  atcrSeries,
  choseOwnSeries,
  headToHeadSeries,
} from './measures';
import { pairName } from './names';
import { AgentLogo } from '../simulations/agent-logo';
import { trendLines, type PairLine } from './trend-lines';

const MODES = ['organic', 'headToHead', 'completion'] as const;
type Mode = (typeof MODES)[number];

type Pair = SimulationAnalyticsContext['pairs'][number];

function linesOf(
  mode: Mode,
  report: SimulationAnalyticsReport,
  context: SimulationAnalyticsContext,
  pairs: readonly Pair[],
): PairLine[] {
  const byPair = atcrByPair(report.metrics);
  return pairs.map((pair) => {
    const atcr = byPair.get(pair.id);
    return {
      id: pair.id,
      label: pairName(context, pair.id),
      icon: (
        <AgentLogo agent={pair.agent} provider="" className="size-[15px]" />
      ),
      points:
        mode === 'completion'
          ? atcr
            ? atcrSeries(atcr)
            : []
          : mode === 'headToHead'
            ? headToHeadSeries(report.metrics, pair.id)
            : choseOwnSeries(report.metrics, 'not_named', pair.id),
    };
  });
}

/** One full-width chart that switches between organic choice, head-to-head and job completion, one line per agent and model. */
export function TrendCard({
  report,
  context,
  pairs,
  hasWorkflows,
}: {
  report: SimulationAnalyticsReport;
  context: SimulationAnalyticsContext;
  /** The agents and models the view shows, one line each. */
  pairs: readonly Pair[];
  hasWorkflows: boolean;
}) {
  const modes: readonly Mode[] = hasWorkflows
    ? MODES
    : MODES.filter((one) => one !== 'completion');
  const [picked, setMode] = useState<Mode>('organic');
  const mode = modes.includes(picked) ? picked : 'organic';
  const title = copy.trend.titles[mode];
  const flatRuns = flatTrendRuns(mode, report);
  const flat = copy.trend.flat[mode];
  const chart = trendLines(linesOf(mode, report, context, pairs));
  const hasPoints = chart.points.some((point) =>
    Object.values(point.values).some((value) => value !== null),
  );
  return (
    <Section
      variant="plain"
      title={copy.trend.title}
      hint={copy.trend.hint}
      action={
        <Select
          value={mode}
          onValueChange={(value) => {
            const next = MODES.find((one) => one === value);
            if (next) setMode(next);
          }}
        >
          <SelectTrigger
            aria-label={copy.trend.label}
            size="sm"
            className="w-auto"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {modes.map((one) => (
                <SelectItem key={one} value={one}>
                  {copy.trend.modes[one]}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      }
    >
      <div className="relative" data-slot="trend-plot">
        {flatRuns !== null && hasPoints ? (
          <p
            data-slot="trend-flat-note"
            className="pointer-events-none absolute top-2 left-14 z-[1] flex max-w-[calc(100%-4rem)] flex-wrap items-baseline gap-x-2 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)]/95 px-3 py-1.5 text-xs"
          >
            <span className="font-semibold text-foreground">{flat.title}</span>
            <span className="text-muted-foreground tabular-nums">
              {flat.line(flatRuns)}
            </span>
          </p>
        ) : null}
        <TrendChart
          label={title}
          {...chart}
          formatValue={(value) => `${value.toFixed(0)}%`}
          fitToValues
          className="h-64"
          empty={<SectionEmpty title={copy.trend.empty[mode]} />}
        />
      </div>
    </Section>
  );
}
