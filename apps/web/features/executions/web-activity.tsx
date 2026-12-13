'use client';

import {
  Globe,
  MousePointerClick,
  Plug,
  Search,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react';
import {
  SIMULATION_WEB_TOOLS,
  type SimulationRenderedRow,
  type SimulationRowContent,
} from '@agentrail/contracts';
import { withoutQuery } from '@agentrail/contracts/site';
import { Button } from '@agentrail/ui/components/button';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import { useRunLogPages } from '../../api/simulations/queries';
import { hasBlockingQueryError } from '../../api/query-state';
import { LoadMore } from '../../components/feedback/load-more';
import { RequestError } from '../../components/feedback/request-error';
import { executionDetailCopy as copy } from './copy';
import { readFailure } from '../../lib/api-error-message';

type Call = Extract<SimulationRowContent, { type: 'call' }>;

/** The log's kinds this panel lists, and the ones "View all activity" shows. */
export const ACTIVITY_KINDS = ['web', 'browser', 'mcp', 'cli'] as const;

/** The page Playwright says it showed after a call. */
const PAGE_URL = /^- Page URL: (\S+)/m;

/**
 * What the panel lists from the log's rows: the web's searches and fetched
 * pages, the pages the run's browser reached (each once, in order), the MCP
 * calls by server and tool, and the commands; every address without its
 * query.
 */
export function activityOf(rows: readonly SimulationRenderedRow[]) {
  const calls = (kind: SimulationRenderedRow['kind']) =>
    rows
      .filter((row) => row.kind === kind)
      .flatMap((row) => row.content)
      .filter((one): one is Call => one.type === 'call');
  const web = calls('web');
  const reached = rows
    .filter((row) => row.kind === 'browser')
    .flatMap((row) => row.content)
    .flatMap((one) => {
      if (one.type === 'call')
        return /^https?:\/\//i.test(one.input) ? [one.input] : [];
      if (one.type === 'output') {
        const shown = PAGE_URL.exec(one.text)?.[1];
        return shown === undefined ? [] : [shown];
      }
      return [];
    });
  // An address is shown without its query, as the Network tab shows one:
  // it can hold a token minted during the run.
  return {
    searches: web.filter((one) => one.tool === SIMULATION_WEB_TOOLS.search),
    fetched: web
      .filter((one) => one.tool === SIMULATION_WEB_TOOLS.fetch)
      .map((one) => ({ ...one, input: withoutQuery(one.input) })),
    pages: [...new Set(reached.map(withoutQuery))],
    mcp: calls('mcp').map((one) => {
      const named = /^mcp__(.+?)__(.+)$/.exec(one.tool);
      return named === null
        ? one.tool
        : `${named[1] ?? ''} · ${named[2] ?? ''}`;
    }),
    commands: calls('cli').map((one) => one.input),
  };
}

// What the agent did on the web, in its browser, over MCP and on the command
// line. The full calls, with what came back, are the log's rows of those
// kinds, which `onViewAll` shows.
export function WebActivity({
  runId,
  attempt,
  onViewAll,
  presentation,
}: {
  runId: string;
  attempt: number | undefined;
  onViewAll: () => void;
  presentation: 'stack' | 'rail';
}) {
  const width = presentation === 'rail' ? 'w-full xl:w-[300px]' : 'w-full';
  const pages = useRunLogPages(runId, attempt, ACTIVITY_KINDS);
  const retry = () => void pages.refetch();
  if (pages.isPending)
    return (
      <div role="status" className={`shrink-0 ${width}`}>
        <span className="sr-only">{copy.loadingWebActivity}</span>
        <Skeleton aria-hidden="true" className="h-32 w-full" />
      </div>
    );
  const loaded = pages.data?.pages ?? [];
  const [first] = loaded;
  if (hasBlockingQueryError(pages) || !first)
    return (
      <div className={`shrink-0 ${width}`}>
        <RequestError
          error={pages.error}
          message={readFailure(pages.error, copy.webActivityUnavailable)}
          retry={retry}
        />
      </div>
    );
  // With no record there is no activity to list; the log says why.
  if ('unavailable' in first) return null;
  const activity = activityOf(loaded.flatMap((page) => page.rows));
  const { searches, fetched } = activity;
  const empty =
    searches.length +
      fetched.length +
      activity.pages.length +
      activity.mcp.length +
      activity.commands.length ===
    0;
  const counts = [
    searches.length === 0
      ? undefined
      : searches.length === 1
        ? '1 search'
        : `${String(searches.length)} searches`,
    fetched.length === 0
      ? undefined
      : fetched.length === 1
        ? '1 page'
        : `${String(fetched.length)} pages`,
  ].filter((part) => part !== undefined);
  return (
    <section
      aria-labelledby="web-activity"
      className={`flex shrink-0 flex-col gap-2 self-start rounded-md border border-[var(--color-border-menu)] bg-card p-4 ${width}`}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="web-activity" className="text-sm font-semibold">
          {copy.webActivity}
        </h2>
        <p className="flex shrink-0 items-center gap-x-1.5 text-xs text-[var(--color-icon-secondary)]">
          {counts.map((part, index) => (
            <span key={part} className="inline-flex items-center gap-x-1.5">
              {index > 0 ? <MetaSeparator /> : null}
              {part}
            </span>
          ))}
          {pages.hasNextPage ? (
            <span className="inline-flex items-center gap-x-1.5">
              {counts.length > 0 ? <MetaSeparator /> : null}
              {copy.countsSoFar}
            </span>
          ) : null}
        </p>
      </div>
      {pages.isError ? (
        <RequestError
          error={pages.error}
          message={readFailure(pages.error, copy.webActivityUnavailable)}
          presentation="refresh"
          retry={retry}
        />
      ) : null}
      {empty ? (
        <p className="text-[13px] text-[var(--color-icon-secondary)]">
          {copy.noWebActivity}
        </p>
      ) : (
        <>
          <Section
            title={copy.web}
            shown={searches.length + fetched.length > 0}
          >
            <Activity
              label={copy.searches}
              icon={Search}
              items={searches.map((one) => one.input)}
            />
            <Activity
              label={copy.pagesOpened}
              icon={Globe}
              items={fetched.map((one) => one.input)}
            />
          </Section>
          <Section title={copy.browser} shown={activity.pages.length > 0}>
            <Activity
              label={copy.pagesReached}
              icon={MousePointerClick}
              items={activity.pages}
            />
          </Section>
          <Section title={copy.mcp} shown={activity.mcp.length > 0}>
            <Activity label={copy.toolCalls} icon={Plug} items={activity.mcp} />
          </Section>
          <Section title={copy.cli} shown={activity.commands.length > 0}>
            <Activity
              label={copy.commands}
              icon={SquareTerminal}
              items={activity.commands}
            />
          </Section>
          <Button
            type="button"
            size="sm"
            variant="link"
            className="h-auto self-start px-0 text-[13px] font-medium text-foreground no-underline hover:no-underline"
            onClick={onViewAll}
          >
            {copy.viewAllActivity}
          </Button>
        </>
      )}
      <LoadMore
        hasNextPage={pages.hasNextPage}
        isFetchingNextPage={pages.isFetchingNextPage}
        fetchNextPage={pages.fetchNextPage}
        label={copy.moreWebActivity}
        loadingLabel={copy.loadingMoreLogs}
      />
    </section>
  );
}

// One kind of activity, shown only when the run has some of it.
function Section({
  title,
  shown,
  children,
}: {
  title: string;
  shown: boolean;
  children: React.ReactNode;
}) {
  if (!shown) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-[var(--color-border-menu)] pt-2 first-of-type:border-t-0 first-of-type:pt-0">
      <h3 className="text-xs font-semibold text-foreground">{title}</h3>
      {children}
    </div>
  );
}

function Activity({
  label,
  icon: Icon,
  items,
}: {
  label: string;
  icon: LucideIcon;
  items: readonly string[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs text-[var(--color-icon-secondary)]">{label}</h3>
      <ul className="flex flex-col gap-2">
        {items.map((item, index) => (
          <li
            key={index}
            className="flex min-w-0 items-center gap-2 text-[13px] text-foreground"
          >
            <Icon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[var(--color-icon-secondary)]"
            />
            <span className="truncate" title={item}>
              {item}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
