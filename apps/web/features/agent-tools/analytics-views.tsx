'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { AgentToolsQuery } from '@agentrail/contracts';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@agentrail/ui/components/tabs';
import { useLoadedAgentToolSummary } from '../../api/agent-tools/queries';
import { useLocationSearch, useReplaceSearchParams } from '../../lib/url-state';
import { AnalyticsFilters } from '../simulation-analytics/filter-sheet';
import {
  ANALYTICS_VIEWS,
  readRange,
  readView,
  viewHref,
  type AnalyticsRange,
} from '../simulation-analytics/filters';
import { CompetitorScreen } from '../simulation-analytics/competitor-screen';
import { EffortScreen } from '../simulation-analytics/effort-screen';
import { InvalidFilters } from '../simulation-analytics/link-filters';
import { AnalyticsScreen } from '../simulation-analytics/screen';
import { analyticsScreenCopy as copy } from '../simulation-analytics/screen-copy';
import { compactCount, totalCalls } from './format';
import { AgentToolsScreen, readAgentToolsQuery } from './screen';

/**
 * Analytics: the range button in the top bar opens the shared filter sheet;
 * a sticky tab row, its four tabs spread evenly across the page, switches
 * between Simulations (the default), Agent effort, Competitors and Real
 * traffic, carrying the shared filters across.
 */
export function AnalyticsViews() {
  const params = useLocationSearch();
  const write = useReplaceSearchParams();
  const router = useRouter();
  const [now] = useState(() => new Date());
  const view = readView(params);
  const range = readRange(params);
  return (
    <div className="mx-auto flex w-full max-w-[1280px] min-w-0 flex-col gap-4">
      <h1 className="sr-only">{copy.title}</h1>
      {range === null ? null : (
        <AnalyticsFilters
          view={view}
          params={params}
          range={range}
          now={now}
          write={write}
        />
      )}
      <Tabs
        value={view}
        onValueChange={(next) => {
          const target = ANALYTICS_VIEWS.find((one) => one === next);
          if (target) router.push(viewHref(target, params));
        }}
        className="gap-4"
      >
        {/* Wider than the content by the page's side padding: cards draw their
            outline 1px outside their box, so a bar exactly as wide as them
            leaves the outlines of whatever scrolls under it showing at its
            edges, joining the tabs to the card below. */}
        <div className="sticky -top-8 z-10 -mx-10 -mt-8 bg-background px-10 pt-8">
          <div className="border-b border-[var(--color-border-subtle)]">
            <TabsList aria-label={copy.views.label} layout="fill" size="lg">
              <TabsTrigger value="simulations">
                {copy.views.simulations}
              </TabsTrigger>
              <TabsTrigger value="effort" badge={copy.views.new}>
                {copy.views.effort}
              </TabsTrigger>
              <TabsTrigger value="competitors">
                {copy.views.competitors}
              </TabsTrigger>
              <TrafficTab
                params={view === 'agent-tools' ? params : undefined}
                range={range}
              />
            </TabsList>
          </div>
        </div>
        {range === null ? (
          <InvalidFilters
            invalid={[{ parameter: 'period', label: copy.period }]}
            write={write}
          />
        ) : (
          <>
            <TabsContent value="simulations">
              <AnalyticsScreen
                range={range}
                now={now}
                params={params}
                write={write}
              />
            </TabsContent>
            <TabsContent value="effort">
              <EffortScreen
                range={range}
                now={now}
                params={params}
                write={write}
              />
            </TabsContent>
            <TabsContent value="competitors">
              <CompetitorScreen range={range} now={now} params={params} />
            </TabsContent>
            <TabsContent value="agent-tools">
              <AgentToolsScreen range={range} params={params} write={write} />
            </TabsContent>
          </>
        )}
      </Tabs>
    </div>
  );
}

/**
 * Real traffic's tab with its call count, once its summary has been read:
 * on Real traffic for its own filters, elsewhere for its default view over
 * the range. Never reads it, so the other tabs send no extra request.
 */
function TrafficTab({
  params,
  range,
}: {
  params: URLSearchParams | undefined;
  range: AnalyticsRange | null;
}) {
  const query =
    range === null
      ? null
      : readAgentToolsQuery(params ?? new URLSearchParams(), range);
  // Invalid filters show their own alert; there is no count to give.
  if (query === null)
    return (
      <TabsTrigger value="agent-tools">{copy.views.agentTools}</TabsTrigger>
    );
  return <LoadedTrafficTab query={query} />;
}

function LoadedTrafficTab({ query }: { query: AgentToolsQuery }) {
  const summary = useLoadedAgentToolSummary(query);
  const calls = summary.data ? totalCalls(summary.data.surfaceCounts) : 0;
  return (
    <TabsTrigger
      value="agent-tools"
      {...(calls > 0 ? { count: compactCount(calls) } : {})}
    >
      {copy.views.agentTools}
    </TabsTrigger>
  );
}
