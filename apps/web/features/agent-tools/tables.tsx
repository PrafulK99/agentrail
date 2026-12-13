import { useState } from 'react';
import type { AgentToolsQuery } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Progress } from '@agentrail/ui/components/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { useAgentTools } from '../../api/agent-tools/queries';
import { LoadMore } from '../../components/feedback/load-more';
import { RequestError } from '../../components/feedback/request-error';
import { Label, Section, SectionEmpty } from '../simulation-analytics/section';
import { tooltips } from '../../copy/tooltips';
import { agentToolsCopy as copy } from './copy';
import { cn } from '@agentrail/ui/lib/utils';
import {
  bytes,
  count,
  milliseconds,
  percentage,
  tableView,
  toolOrder,
} from './format';
import { Pending } from './pending';

const NUMBER = 'text-right tabular-nums';
// Rows shown at first, and how many more each Load more adds.
const ROWS_STEP = 15;

/** A row's name as a button that filters the page by it; plain text when there is nothing to filter by. */
function FilterName({
  value,
  label,
  onFilter,
}: {
  value: string | null;
  label: string;
  onFilter: (value: string) => void;
}) {
  if (value === null)
    return <span className="text-muted-foreground">{label}</span>;
  return (
    <button
      type="button"
      className="max-w-80 truncate text-left font-medium hover:underline"
      aria-label={copy.filterBy(label)}
      onClick={() => onFilter(value)}
    >
      {label}
    </button>
  );
}

/**
 * How many of the table's rows show: 15, then 15 more a click, reading the
 * API's next page once the loaded rows run out. A new query (surface,
 * period, filter) starts again at 15.
 */
function useRowPaging(
  query: AgentToolsQuery,
  loaded: number,
  hasNextPage: boolean,
  fetchNextPage: () => unknown,
) {
  const queryKey = JSON.stringify(query);
  const [paging, setPaging] = useState({ queryKey, shown: ROWS_STEP });
  const shown = paging.queryKey === queryKey ? paging.shown : ROWS_STEP;
  return {
    shown,
    hasMore: loaded > shown || hasNextPage,
    showMore: () => {
      const next = shown + ROWS_STEP;
      setPaging({ queryKey, shown: next });
      if (next > loaded && hasNextPage) void fetchNextPage();
    },
  };
}

/**
 * Each tool (or CLI route) in its section: requests, request errors with
 * their bar, tool errors, latency and result size. The worst error rate
 * first when every tool is loaded; busiest first, the API's order, while
 * more pages remain. The section says which. It shows 15 rows of that order
 * and Load more adds 15 at a time, reading the API's next page once the
 * loaded rows run out; the button goes when every row is shown.
 */
export function ToolsTable({
  id,
  query,
  onFilter,
}: {
  id: string;
  query: AgentToolsQuery;
  onFilter: (tool: string) => void;
}) {
  const tools = useAgentTools(query);
  const loaded = tools.data?.pages.flatMap((page) => page.items);
  const ordered =
    loaded === undefined ? undefined : toolOrder(loaded, tools.hasNextPage);
  const toolRows = ordered?.rows;
  const toolView = tableView(tools.isError, toolRows);
  const paging = useRowPaging(
    query,
    toolRows?.length ?? 0,
    tools.hasNextPage,
    tools.fetchNextPage,
  );
  return (
    <Section
      id={id}
      title={copy.tools[query.surface]}
      hint={copy.toolsHint}
      meta={
        ordered && ordered.rows.length > 0
          ? copy.toolOrder[ordered.order]
          : undefined
      }
    >
      {tools.isError ? (
        <RequestError error={tools.error} retry={() => void tools.refetch()} />
      ) : null}
      {toolView === 'loading' ? (
        <Pending label={copy.loading} className="h-40" />
      ) : toolView === 'empty' ? (
        <SectionEmpty title={copy.toolsEmpty} />
      ) : toolView === 'nothing' || toolRows === undefined ? null : (
        <Table>
          <TableHeader>
            <TableRow className="whitespace-nowrap">
              <TableHead>
                {query.surface === 'cli' ? copy.name.cli : copy.requestName}
              </TableHead>
              <TableHead className="text-right">{copy.calls}</TableHead>
              <TableHead className="text-right">
                <Label text={copy.errorRate} hint={copy.hints.errorRate} />
              </TableHead>
              <TableHead className="text-right">
                <Label
                  text={copy.toolErrorRate}
                  hint={copy.hints.toolErrorRate}
                />
              </TableHead>
              <TableHead className="text-right">
                <Label text={copy.p95Short} hint={tooltips.glossary.p95} />
              </TableHead>
              <TableHead className="text-right">{copy.averageResult}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {toolRows.slice(0, paging.shown).map((tool) => (
              <TableRow key={`${tool.method}:${tool.name ?? ''}`}>
                <TableCell className="font-mono text-xs">
                  <span className="flex items-center gap-2">
                    <FilterName
                      value={tool.name}
                      label={tool.name ?? tool.method}
                      onFilter={onFilter}
                    />
                    {tool.alwaysFails ? (
                      <Badge variant="error" line className="font-sans">
                        {copy.alwaysFails}
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className={NUMBER}>{count(tool.calls)}</TableCell>
                <TableCell>
                  <span className="flex min-w-32 items-center justify-end gap-2">
                    <span
                      className={cn(
                        'w-14 text-right tabular-nums',
                        tool.errorRate !== null && tool.errorRate > 0
                          ? 'font-semibold text-[var(--color-text-danger)]'
                          : 'text-muted-foreground',
                      )}
                    >
                      {percentage(tool.errorRate)}
                    </span>
                    <Progress
                      size="sm"
                      className="w-12"
                      value={
                        tool.errorRate === null
                          ? 0
                          : Math.min(tool.errorRate * 100, 100)
                      }
                      tone="low"
                      aria-label={copy.errorRate}
                    />
                  </span>
                </TableCell>
                <TableCell className={NUMBER}>
                  {percentage(tool.toolErrorRate)}
                </TableCell>
                <TableCell className={NUMBER}>
                  {milliseconds(tool.p95Ms)}
                </TableCell>
                <TableCell className={NUMBER}>
                  {bytes(tool.averageResultBytes)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <LoadMore
        hasNextPage={paging.hasMore}
        isFetchingNextPage={tools.isFetchingNextPage}
        fetchNextPage={paging.showMore}
        label={copy.moreRows}
        loadingLabel={copy.loadingMoreTools}
      />
    </Section>
  );
}
