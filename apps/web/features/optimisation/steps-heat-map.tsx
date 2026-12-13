'use client';

import Link from 'next/link';
import { useState } from 'react';
import type {
  SimulationAnalyticsContext,
  SimulationEfficiency,
  SimulationEfficiencyQuery,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Card, CardContent } from '@agentrail/ui/components/card';
import { TrendChart } from '@agentrail/ui/components/chart';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { HeatMapTable } from '@agentrail/ui/components/heat-map-table';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@agentrail/ui/components/segmented-control';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';

import {
  useAnalyticsContext,
  useEfficiency,
  usePlaces,
} from '../../api/simulation-analytics/queries';
import { useAllRecommendations } from '../../api/recommendations/queries';
import { RequestError } from '../../components/feedback/request-error';
import { routes } from '../../lib/routes';
import { pairName } from '../simulation-analytics/names';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { optimisationCopy as copy } from './copy';
import { levelsOf, panelPeriods, periodNotes } from './heat-map';

type Cell = SimulationEfficiency['cells'][number];
type Measure = 'steps' | 'tokens';

/** One chart colour per series, in order, round again after the fifth. */
function seriesColor(index: number): 1 | 2 | 3 | 4 | 5 {
  return ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5;
}

/**
 * Optimisation's view on the recommendations page:
 * every ask and agent at once, each cell the median product steps per done
 * run with its count, shaded within its agent's column and its group only
 * (O4); the picked cell's places, docs reads and graph docked beside it.
 * Desktop only, as every screen (`agentrail/apps/web` SERVICE_RULES).
 */
export function StepsHeatMap({ query }: { query: SimulationEfficiencyQuery }) {
  const efficiency = useEfficiency(query);
  const context = useAnalyticsContext({ from: query.from, to: query.to });
  const [picked, setPicked] = useState<{ row: string; column: string }>();
  const [showUnrun, setShowUnrun] = useState(false);
  if (efficiency.isPending || context.isPending)
    return (
      <div role="status" className="grid grid-cols-[1fr_420px] gap-4">
        <span className="sr-only">{copy.loading}</span>
        <Skeleton className="h-72" />
        <Skeleton className="h-72" />
      </div>
    );
  if (efficiency.isError)
    return (
      <RequestError
        error={efficiency.error}
        retry={() => void efficiency.refetch()}
      />
    );
  if (context.isError)
    return (
      <RequestError
        error={context.error}
        retry={() => void context.refetch()}
      />
    );
  const { cells } = efficiency.data;
  if (cells.length === 0)
    return (
      <EmptyState title={copy.emptyTitle} description={copy.emptyDescription} />
    );
  const levels = levelsOf(cells);
  const cellAt = (row: string, column: string) =>
    cells.find(
      (one) => one.scenarioId === row && one.agentModelId === column,
    ) ?? null;
  const pickedCell =
    (picked === undefined ? null : cellAt(picked.row, picked.column)) ??
    cells.find((one) => one.doneRuns > 0) ??
    null;
  const ask = (id: string) =>
    context.data.scenarios.find((one) => one.id === id)?.ask ?? id;
  const activeScenarioIds = new Set(
    cells.filter((one) => one.doneRuns > 0).map((one) => one.scenarioId),
  );
  const allScenarioIds = new Set(cells.map((one) => one.scenarioId));
  const hiddenUnrunCount = allScenarioIds.size - activeScenarioIds.size;
  const visibleCells = showUnrun
    ? cells
    : cells.filter((one) => activeScenarioIds.has(one.scenarioId));
  const groups = [
    { workflowAsk: true, title: copy.workflowGroup },
    { workflowAsk: false, title: copy.choiceGroup },
  ].flatMap((group) => {
    const mine = visibleCells.filter(
      (one) => one.workflowAsk === group.workflowAsk,
    );
    return mine.length === 0 ? [] : [{ ...group, cells: mine }];
  });
  return (
    <div
      className={
        pickedCell === null
          ? 'grid grid-cols-1 items-start gap-4'
          : 'grid grid-cols-[minmax(0,1fr)_420px] items-start gap-4'
      }
    >
      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-1 text-sm font-semibold">
                {copy.title}
                <InfoTip label={aboutLabel(copy.title)}>
                  {tooltips.glossary.productSteps}
                </InfoTip>
              </h2>
              <p className="text-muted-foreground text-xs">
                {copy.description}
              </p>
            </div>
            {hiddenUnrunCount > 0 ? (
              <div className="flex items-center gap-2">
                {!showUnrun ? (
                  <span className="text-muted-foreground text-xs">
                    {copy.hiddenUnrun(hiddenUnrunCount)}
                  </span>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowUnrun((prev) => !prev)}
                >
                  {showUnrun
                    ? copy.hideUnrun
                    : copy.showUnrun(hiddenUnrunCount)}
                </Button>
              </div>
            ) : null}
          </div>
          {groups.length === 0 ? (
            <EmptyState
              title={copy.emptyTitle}
              description={copy.emptyDescription}
            />
          ) : (
            groups.map((group) => (
              <section key={String(group.workflowAsk)} className="space-y-2">
                <h3 className="text-xs font-medium">{group.title}</h3>
                <HeatMapTable
                  label={`${copy.mapLabel}: ${group.title}`}
                  scale={copy.scale}
                  rowHeading={copy.askHeading}
                  rows={[
                    ...new Set(group.cells.map((one) => one.scenarioId)),
                  ].map((id) => ({ key: id, label: ask(id) }))}
                  columns={[
                    ...new Set(group.cells.map((one) => one.agentModelId)),
                  ].map((id) => {
                    const pair = context.data.pairs.find(
                      (one) => one.id === id,
                    );
                    return {
                      key: id,
                      label: pair?.agentDisplayName ?? id,
                      detail: pair?.modelDisplayName,
                    };
                  })}
                  {...(pickedCell === null
                    ? {}
                    : {
                        selected: {
                          row: pickedCell.scenarioId,
                          column: pickedCell.agentModelId,
                        },
                      })}
                  onSelect={(row, column) => setPicked({ row, column })}
                  cell={(row, column) => {
                    const one = cellAt(row, column);
                    const level = one === null ? undefined : levels.get(one);
                    // No done run: blank.
                    return one === null ||
                      one.medianSteps === null ||
                      level === undefined
                      ? null
                      : {
                          level,
                          value: copy.cellValue(one.medianSteps),
                          detail: copy.cellDetail(one.doneRuns),
                          label: copy.cellLabel(
                            ask(row),
                            pairName(context.data, column),
                            one.medianSteps,
                            one.doneRuns,
                          ),
                        };
                  }}
                />
              </section>
            ))
          )}
        </CardContent>
      </Card>
      {pickedCell === null ? null : (
        <CellPanel
          key={`${pickedCell.scenarioId}|${pickedCell.agentModelId}`}
          cell={pickedCell}
          query={query}
          points={efficiency.data.points}
          markers={efficiency.data.markers}
          context={context.data}
          ask={ask(pickedCell.scenarioId)}
        />
      )}
    </div>
  );
}

function CellPanel({
  cell,
  query,
  points,
  markers,
  context,
  ask,
}: {
  cell: Cell;
  query: SimulationEfficiencyQuery;
  points: SimulationEfficiency['points'];
  markers: SimulationEfficiency['markers'];
  context: SimulationAnalyticsContext;
  ask: string;
}) {
  const [measure, setMeasure] = useState<Measure>('steps');
  const places = usePlaces({
    from: query.from,
    ...(query.to === undefined ? {} : { to: query.to }),
    scenarioId: cell.scenarioId,
  });
  // Headlines for the recommendations this cell names, from the page's own
  // lists, so the panel words them as the list does.
  const open = useAllRecommendations('open');
  const fixed = useAllRecommendations('fixed');
  const headlineOf = (id: string) =>
    [...(open.data ?? []), ...(fixed.data ?? [])].find((one) => one.id === id)
      ?.headline;
  const pair = pairName(context, cell.agentModelId);
  const panel = panelPeriods(
    points,
    cell.scenarioId,
    cell.agentModelId,
    query.interval,
    markers,
  );
  const panelPoints = panel.periods.flatMap((one) => Object.values(one.points));
  const noTokens = panelPoints.every((one) => one.medianTotalTokens === null);
  const readsWithoutBytes = panelPoints.some(
    (one) => one.pageReadsWithoutBytes,
  );
  const periodLabel = (period: string) =>
    new Date(period).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  // One line per series, so a new series starts its own line.
  const trend = panel.periods.map((one, index) => {
    const notes = periodNotes(panel, index, headlineOf);
    return {
      label: periodLabel(one.period),
      values: Object.fromEntries(
        panel.series.map(({ key }) => {
          const point = one.points[key];
          return [
            key,
            point === undefined
              ? null
              : measure === 'steps'
                ? point.medianSteps
                : point.medianTotalTokens,
          ];
        }),
      ),
      notes,
    };
  });
  const fixes = panel.periods.flatMap((one) =>
    one.fixed.map((id) => ({ period: one.period, id })),
  );
  const mine = places.data?.pairs.find(
    (one) => one.agentModelId === cell.agentModelId,
  );
  return (
    <Card className="sticky top-4">
      <CardContent className="space-y-4">
        <div>
          <h2 className="text-sm font-semibold">{ask}</h2>
          <p className="text-muted-foreground text-xs">{pair}</p>
          <p className="mt-1 text-sm">
            {copy.doneRuns(cell.doneRuns, cell.workflowAsk)}
          </p>
          {mine === undefined ? null : (
            <p className="text-muted-foreground text-xs">
              {[
                copy.afterDeadEnd(mine.medianStepsAfterDeadEnd),
                copy.repeated(mine.medianRepeatedSteps),
              ]
                .filter((one) => one !== null)
                .join(' · ')}
            </p>
          )}
        </div>
        {places.isPending ? (
          <div role="status">
            <span className="sr-only">{copy.loading}</span>
            <Skeleton className="h-40" />
          </div>
        ) : places.isError ? (
          <RequestError
            error={places.error}
            retry={() => void places.refetch()}
          />
        ) : (
          <>
            <section className="space-y-1">
              <h3 className="text-xs font-medium">{copy.placesTitle}</h3>
              <p className="text-muted-foreground text-xs">
                {copy.placesDescription}
              </p>
              {mine === undefined || mine.places.length === 0 ? (
                <p className="text-muted-foreground text-sm">{copy.noPlaces}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{copy.placeHeading}</TableHead>
                      <TableHead className="text-right">
                        {copy.runsHeading}
                      </TableHead>
                      <TableHead className="text-right">
                        {copy.stepsHeading}
                      </TableHead>
                      <TableHead className="text-right">
                        {copy.bytesHeading}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {mine.places.map((place) => (
                      <TableRow key={place.place}>
                        <TableCell className="font-mono text-xs whitespace-normal [overflow-wrap:anywhere]">
                          {place.place}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap tabular-nums">
                          {copy.placeRuns(place.runs, mine.doneRuns)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {copy.formatSteps(place.medianSteps)}
                        </TableCell>
                        <TableCell
                          className="text-right tabular-nums"
                          title={
                            place.medianReceivedBytes === null
                              ? copy.noBytesHint
                              : undefined
                          }
                        >
                          {place.medianReceivedBytes === null
                            ? copy.noBytes
                            : copy.bytes(place.medianReceivedBytes)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
            {mine === undefined ? null : (
              <section className="space-y-1">
                <h3 className="text-xs font-medium">{copy.docsTitle}</h3>
                <dl className="space-y-1 text-sm">
                  {(
                    [
                      [copy.readDocs, mine.docsRead.read],
                      [copy.didNotRead, mine.docsRead.didNotRead],
                    ] as const
                  ).map(([label, group]) => (
                    <div key={label}>
                      <dt className="font-medium">{label}</dt>
                      <dd className="text-muted-foreground">
                        {group.runs === 0
                          ? copy.noDocsRuns
                          : copy.docsGroup(
                              group.doneRuns,
                              group.runs,
                              cell.workflowAsk,
                              group.medianSteps,
                              group.medianTotalTokens,
                            )}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="text-muted-foreground text-xs">{copy.docsNote}</p>
              </section>
            )}
            {mine === undefined || mine.recommendations.length === 0 ? null : (
              <section className="space-y-1">
                <h3 className="text-xs font-medium">
                  {copy.recommendationsTitle}
                </h3>
                <ul className="space-y-1 text-sm">
                  {mine.recommendations.map((one) => (
                    <li key={one.id}>
                      <Link
                        href={`${routes.recommendations}?${new URLSearchParams({
                          ...(one.status === 'open'
                            ? {}
                            : { status: one.status }),
                          recommendation: one.id,
                        }).toString()}`}
                        className="underline underline-offset-2"
                      >
                        {headlineOf(one.id) ?? copy.openRecommendation}
                      </Link>
                      <span className="text-muted-foreground">
                        {' · '}
                        {copy.recommendationStatus[one.status]}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        <section className="space-y-2">
          <h3 className="text-xs font-medium">{copy.overTime}</h3>
          <div className="flex items-center gap-2">
            <SegmentedControl
              aria-label={copy.measure}
              value={measure}
              onValueChange={(next) => setMeasure(next as Measure)}
            >
              <SegmentedControlItem value="steps">
                {copy.steps}
              </SegmentedControlItem>
              <SegmentedControlItem value="tokens">
                {copy.tokens}
              </SegmentedControlItem>
            </SegmentedControl>
            <InfoTip label={aboutLabel(copy.tokens)}>
              {tooltips.glossary.tokens}
            </InfoTip>
          </div>
          {measure === 'tokens' && noTokens ? (
            <p className="text-muted-foreground text-sm">{copy.noTokens}</p>
          ) : (
            <TrendChart
              points={trend}
              series={panel.series.map(({ key, first }, index) => ({
                key,
                label: copy.seriesLabel(
                  measure === 'steps' ? copy.medianSteps : copy.medianTokens,
                  index,
                  first.modelServed,
                ),
                color: seriesColor(index),
              }))}
              formatValue={
                measure === 'steps' ? copy.formatSteps : copy.formatTokens
              }
              label={copy.chartLabel(ask, pair)}
              className="h-44"
            />
          )}
          {fixes.length === 0 ? null : (
            <ul className="space-y-0.5 text-xs">
              {fixes.map((fix) => (
                <li key={`${fix.period}|${fix.id}`}>
                  {copy.fixedIn(periodLabel(fix.period), headlineOf(fix.id))}
                </li>
              ))}
            </ul>
          )}
          {readsWithoutBytes ? (
            <p className="text-muted-foreground text-xs">
              {copy.pageReadsWithoutBytes}
            </p>
          ) : null}
        </section>
      </CardContent>
    </Card>
  );
}
