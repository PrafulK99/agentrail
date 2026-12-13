'use client';
import { useState, type ReactNode } from 'react';
import {
  SIMULATION_SURFACES,
  type SimulationSurface,
  type WorkflowSummary,
} from '@agentrail/contracts';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
  TableRowLink,
  TableSelectCell,
  TableSelectHead,
  TableState,
} from '@agentrail/ui/components/table';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@agentrail/ui/components/tooltip';
import { cn } from '@agentrail/ui/lib/utils';
import { useWorkflowList } from '../../api/workflows/queries';
import type {
  RunScheduleStatus,
  WorkflowLastAttemptFilter,
  WorkflowListFilters,
} from '../../api/workflows/requests';
import {
  FilterSheet,
  type FilterSelection,
} from '../../components/filter-sheet';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { RequestError } from '../../components/feedback/request-error';
import { SlowLoading } from '../../components/feedback/slow-loading';
import { readFailure } from '../../lib/api-error-message';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import { AgentLogo } from '../simulations/agent-logo';
import { RowActions } from './workflow-actions';
import type { ActionRequest } from './workflow-actions';
import {
  groupBySurface,
  titleDistinctions,
  LAST_ATTEMPT_FILTERS,
  orderedSurfaces,
  RUN_STATUSES,
} from './list-model';
import { LastAttempt } from './last-attempt';
import { workflowCopy as copy } from './copy';

export interface WorkflowAgent {
  readonly id: string;
  readonly agent: string;
  readonly provider: string;
  readonly label: string;
}

// The URL parameters the Workflows tab's search and filters live in.
const FILTER_PARAMS = ['product', 'surface', 'lastAttempt', 'status'] as const;
const COLUMNS = 6;

/**
 * The Workflows tab's search and filters, read from the URL, and every
 * workflow they match from the API with its facet counts. The rows come in
 * the list's order: grouped by surface, each group whole, nothing paged.
 */
export function useWorkflowListView(
  catalogue: readonly { key: string; name: string }[],
) {
  const params = useLocationSearch();
  const search = params.get('workflowSearch') ?? '';
  const needle = search.trim().toLowerCase();
  // A product's name is matched too: the API is given the keys of the
  // products whose catalogue name holds the search.
  const nameKeys = needle
    ? catalogue
        .filter(
          (product) =>
            !product.key.includes(',') &&
            product.name.toLowerCase().includes(needle),
        )
        .map((product) => product.key)
        .slice(0, 50)
    : [];
  const selection = readSelection(params);
  const filters: WorkflowListFilters = {
    ...(needle ? { search: { q: search, productKeys: nameKeys } } : {}),
    product: selection.product ?? [],
    surface: surfacesOf(selection.surface),
    lastAttempt: lastAttemptsOf(selection.lastAttempt),
    status: statusesOf(selection.status),
  };
  const query = useWorkflowList(filters);
  const rows = query.data?.items;
  const ordered = rows
    ? groupBySurface(rows).flatMap(({ items }) => items)
    : undefined;
  const narrowed =
    needle.length > 0 ||
    FILTER_PARAMS.some((name) => (selection[name]?.length ?? 0) > 0);
  return { query, ordered, search, selection, narrowed };
}

export type WorkflowListView = ReturnType<typeof useWorkflowListView>;

export function WorkflowList({
  view,
  nameOf,
  admin,
  selectedIds,
  setSelected,
  clearSelected,
  bulkBar,
  onOpen,
  onCreate,
  agentsOf,
  request,
  scenarioCountOf,
}: {
  view: WorkflowListView;
  /** The workflow's running scenarios; undefined until every scenario is read. */
  scenarioCountOf: (workflowId: string) => number | undefined;
  nameOf: (key: string) => string;
  admin: boolean;
  selectedIds: ReadonlySet<string>;
  setSelected: (ids: readonly string[], checked: boolean) => void;
  clearSelected: () => void;
  /** The floating pill over the list while shown rows are selected. */
  bulkBar: (selected: readonly WorkflowSummary[]) => ReactNode;
  onOpen: (id: string) => void;
  onCreate: () => void;
  agentsOf: (workflowId: string) => readonly WorkflowAgent[];
  request: (action: ActionRequest) => void;
}) {
  const replace = useReplaceSearchParams();
  const { query, ordered, narrowed } = view;
  const rows = ordered ?? [];
  // A new search or filter is read while the last rows stay: the table says
  // it is loading rather than showing rows the new filters may not match.
  const loading =
    query.isPending || (query.isFetching && query.isPlaceholderData);
  // Only rows the list holds count as selected: a row a refresh or another
  // filter hid is never acted on.
  const selected = rows.filter((workflow) => selectedIds.has(workflow.id));
  const clearFilters = () => {
    clearSelected();
    replace({
      workflowSearch: undefined,
      ...Object.fromEntries(FILTER_PARAMS.map((name) => [name, undefined])),
    });
  };
  const unread = query.isError && query.data === undefined;
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-4',
        selected.length > 0 && 'pb-16',
      )}
    >
      <WorkflowToolbar
        view={view}
        nameOf={nameOf}
        clearSelected={clearSelected}
      />
      <ListReadError query={query} unread={unread} />
      {unread ? null : !loading && rows.length === 0 ? (
        <WorkflowsEmpty
          narrowed={narrowed}
          admin={admin}
          onClear={clearFilters}
          onCreate={onCreate}
        />
      ) : (
        <TableFrame>
          <Table>
            <WorkflowTableHeader
              rowIds={rows.map((workflow) => workflow.id)}
              selected={selected.length}
              disabled={loading || rows.length === 0}
              setSelected={setSelected}
            />
            <TableBody>
              {loading ? (
                <TableState
                  columns={COLUMNS}
                  state="loading"
                  title={copy.loading}
                />
              ) : (
                <SurfaceGroups
                  rows={rows}
                  nameOf={nameOf}
                  admin={admin}
                  selectedIds={selectedIds}
                  setSelected={setSelected}
                  scenarioCountOf={scenarioCountOf}
                  agentsOf={agentsOf}
                  request={request}
                  onOpen={onOpen}
                />
              )}
            </TableBody>
          </Table>
          {query.isPending ? <SlowLoading label={copy.loading} /> : null}
        </TableFrame>
      )}
      {selected.length > 0 ? bulkBar(selected) : null}
    </div>
  );
}

/** A failed read: before any rows, or a refresh with the last rows kept. */
function ListReadError({
  query,
  unread,
}: {
  query: WorkflowListView['query'];
  unread: boolean;
}) {
  if (!query.isError) return null;
  return (
    <RequestError
      error={query.error}
      message={readFailure(
        query.error,
        unread ? copy.loadFailed : copy.refreshFailed,
      )}
      {...(unread ? {} : { presentation: 'refresh' as const })}
      retry={() => void query.refetch()}
    />
  );
}

/** The search and the Filter button with its sheet, each in the URL. */
function WorkflowToolbar({
  view,
  nameOf,
  clearSelected,
}: {
  view: WorkflowListView;
  nameOf: (key: string) => string;
  clearSelected: () => void;
}) {
  const replace = useReplaceSearchParams();
  const { search, selection } = view;
  const counts = view.query.data?.counts;
  // A search or filter change clears the selection, so a bulk action never
  // reaches a row the person can no longer see.
  const [draft, setDraft] = useDebouncedSearch(search, (value) => {
    clearSelected();
    replace({ workflowSearch: value.length > 0 ? value : undefined });
  });
  const productKeys = Object.keys(counts?.product ?? {}).toSorted((a, b) =>
    nameOf(a).localeCompare(nameOf(b)),
  );
  return (
    <div className="flex items-center justify-end gap-2">
      <Input
        type="search"
        controlSize="compact"
        className="max-w-xs"
        aria-label={copy.findWorkflow}
        placeholder={copy.findWorkflow}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <FilterSheet
        selection={selection}
        copy={{
          filter: copy.filter,
          title: copy.filterTitle,
          reset: copy.resetFilters,
          show: copy.showResults,
          buttonLabel: copy.filterButton,
        }}
        groups={[
          {
            key: 'product',
            label: copy.filterProduct,
            options: productKeys.map((key) => ({
              value: key,
              label: nameOf(key),
              count: counts?.product[key],
            })),
          },
          {
            key: 'surface',
            label: copy.filterSurface,
            options: orderedSurfaces([
              ...surfacesOf(Object.keys(counts?.surface ?? {})),
              ...surfacesOf(selection.surface),
            ]).map((surface) => ({
              value: surface,
              label: surfaceName(surface),
              count: counts?.surface[surface],
            })),
          },
          {
            key: 'lastAttempt',
            label: copy.filterLastAttempt,
            options: LAST_ATTEMPT_FILTERS.map((result) => ({
              value: result,
              label: copy.lastAttempts[result],
              count: counts?.lastAttempt[result],
            })),
          },
          {
            key: 'status',
            label: copy.filterStatus,
            options: RUN_STATUSES.map((status) => ({
              value: status,
              label: copy.runStatuses[status],
              count: counts?.status[status],
            })),
          },
        ]}
        onApply={(next) => {
          clearSelected();
          replace(
            Object.fromEntries(
              FILTER_PARAMS.map((name) => [name, joinChoices(next[name])]),
            ),
          );
        }}
      />
    </div>
  );
}

/** No workflows: none match the search and filters, or there are none yet. */
function WorkflowsEmpty({
  narrowed,
  admin,
  onClear,
  onCreate,
}: {
  narrowed: boolean;
  admin: boolean;
  onClear: () => void;
  onCreate: () => void;
}) {
  if (narrowed)
    return (
      <EmptyState
        className="min-h-[280px] py-10"
        illustration={<RaccoonIllustration />}
        title={copy.noWorkflowMatches}
        action={
          <Button variant="secondary" size="sm" onClick={onClear}>
            {copy.clearSearch}
          </Button>
        }
      />
    );
  return (
    <EmptyState
      className="min-h-[280px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.empty}
      action={
        admin ? (
          <Button size="sm" onClick={onCreate}>
            <Plus aria-hidden="true" />
            {copy.create}
          </Button>
        ) : null
      }
    />
  );
}

function WorkflowTableHeader({
  rowIds,
  selected,
  disabled,
  setSelected,
}: {
  rowIds: readonly string[];
  /** How many of the rows are ticked. */
  selected: number;
  disabled: boolean;
  setSelected: (ids: readonly string[], checked: boolean) => void;
}) {
  return (
    <TableHeader data-tour="workflow">
      <TableRow>
        <TableSelectHead
          label={copy.chooseWorkflow}
          disabled={disabled}
          checked={
            selected === 0
              ? false
              : selected === rowIds.length
                ? true
                : 'indeterminate'
          }
          onCheckedChange={(checked) => setSelected(rowIds, checked)}
        />
        <TableHead>{copy.columnWorkflow}</TableHead>
        <TableHead>
          <span className="inline-flex items-center gap-1">
            {copy.columnLastAttempt}
            <InfoTip label={copy.lastAttemptHelpLabel}>
              <span className="flex flex-col gap-1.5">
                {LAST_ATTEMPT_FILTERS.map((result) => (
                  <span key={result}>
                    <span className="font-medium">
                      {copy.lastAttempts[result]}:
                    </span>{' '}
                    {copy.lastAttemptHelp[result]}
                  </span>
                ))}
              </span>
            </InfoTip>
          </span>
        </TableHead>
        <TableHead>{copy.columnScenarios}</TableHead>
        <TableHead>{copy.columnAgents}</TableHead>
        <TableHead>
          <span className="sr-only">{copy.actions}</span>
        </TableHead>
      </TableRow>
    </TableHeader>
  );
}

/**
 * Every row under its surface, the groups in the list's order. A group
 * folds; its count is the whole group, as nothing is paged.
 */
function SurfaceGroups({
  rows,
  nameOf,
  admin,
  selectedIds,
  setSelected,
  scenarioCountOf,
  agentsOf,
  request,
  onOpen,
}: {
  rows: readonly WorkflowSummary[];
  nameOf: (key: string) => string;
  admin: boolean;
  selectedIds: ReadonlySet<string>;
  setSelected: (ids: readonly string[], checked: boolean) => void;
  scenarioCountOf: (workflowId: string) => number | undefined;
  agentsOf: (workflowId: string) => readonly WorkflowAgent[];
  request: (action: ActionRequest) => void;
  onOpen: (id: string) => void;
}) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  // Two workflows of one title (two "Get started") read apart by what differs.
  const distinctions = titleDistinctions(rows, surfaceName);
  return groupBySurface(rows).map(({ surface, items }) => {
    const key = surface ?? 'none';
    const open = !folded.has(key);
    return [
      <GroupRow
        key={`group-${key}`}
        surface={surface}
        count={items.length}
        open={open}
        onToggle={() =>
          setFolded((before) => {
            const next = new Set(before);
            if (open) next.add(key);
            else next.delete(key);
            return next;
          })
        }
      />,
      ...(open
        ? items.map((workflow) => (
            <WorkflowRow
              key={workflow.id}
              workflow={workflow}
              distinction={distinctions.get(workflow.id)}
              productName={nameOf(workflow.productKey)}
              checked={selectedIds.has(workflow.id)}
              onChecked={(checked) => setSelected([workflow.id], checked)}
              scenarios={scenarioCountOf(workflow.id)}
              agents={agentsOf(workflow.id)}
              admin={admin}
              request={request}
              onOpen={() => onOpen(workflow.id)}
            />
          ))
        : []),
    ];
  });
}

function GroupRow({
  surface,
  count,
  open,
  onToggle,
}: {
  surface: SimulationSurface | null;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  const name = surfaceName(surface);
  return (
    <TableRow>
      <TableCell
        colSpan={COLUMNS}
        className="bg-muted/50 py-1.5 pl-2 text-xs font-medium text-muted-foreground"
      >
        <span className="inline-flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-expanded={open}
            aria-label={
              open ? copy.collapseGroup(name) : copy.expandGroup(name)
            }
            onClick={onToggle}
          >
            {open ? (
              <ChevronDown aria-hidden="true" />
            ) : (
              <ChevronRight aria-hidden="true" />
            )}
          </Button>
          {`${name} · ${String(count)}`}
          {surface === null ? (
            <InfoTip label={copy.noSurfaceLabel}>{copy.noSurfaceHelp}</InfoTip>
          ) : null}
        </span>
      </TableCell>
    </TableRow>
  );
}

function WorkflowRow({
  workflow,
  distinction,
  productName,
  checked,
  onChecked,
  scenarios,
  agents,
  admin,
  request,
  onOpen,
}: {
  workflow: WorkflowSummary;
  distinction: string | undefined;
  productName: string;
  checked: boolean;
  onChecked: (checked: boolean) => void;
  scenarios: number | undefined;
  agents: readonly WorkflowAgent[];
  admin: boolean;
  request: (action: ActionRequest) => void;
  onOpen: () => void;
}) {
  const dim = workflow.paused && 'opacity-60';
  return (
    <TableRow>
      <TableSelectCell
        label={copy.select(workflow.title)}
        checked={checked}
        onCheckedChange={onChecked}
      />
      <TableCell className="whitespace-normal">
        <span className="flex items-start gap-2">
          <TableRowLink>
            <button
              type="button"
              onClick={onOpen}
              className={cn('flex max-w-md flex-col text-left', dim)}
            >
              <span className="font-medium break-words">
                {workflow.title}
                {distinction === undefined ? null : ` · ${distinction}`}
              </span>
              <span className="text-xs text-muted-foreground">
                {productName}
              </span>
            </button>
          </TableRowLink>
          {workflow.paused ? (
            <Badge variant="neutral">{copy.paused}</Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell className={cn('whitespace-normal', dim)}>
        <LastAttempt workflow={workflow} />
      </TableCell>
      <TableCell className={cn('font-numeric', dim)}>
        {scenarioCount(scenarios)}
      </TableCell>
      <TableCell className={cn(dim)}>
        <AgentMarks agents={agents} onOpen={onOpen} />
      </TableCell>
      <TableCell>
        <div className="relative z-10 flex items-center justify-end gap-2 pr-2">
          <RowActions workflow={workflow} admin={admin} request={request} />
        </div>
      </TableCell>
    </TableRow>
  );
}

function AgentMarks({
  agents,
  onOpen,
}: {
  agents: readonly WorkflowAgent[];
  onOpen: () => void;
}) {
  if (agents.length === 0)
    return <span className="text-muted-foreground">–</span>;
  const visible = agents.slice(0, 3);
  const hidden = agents.slice(3);
  return (
    <span className="flex items-center gap-1.5">
      {visible.map((agent) => (
        <Tooltip key={agent.id}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={agent.label}
              onClick={onOpen}
              className="relative z-10 inline-flex rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <AgentLogo
                agent={agent.agent}
                provider={agent.provider}
                className="size-4"
              />
            </button>
          </TooltipTrigger>
          <TooltipContent>{agent.label}</TooltipContent>
        </Tooltip>
      ))}
      {hidden.length > 0 ? (
        <span className="text-xs text-muted-foreground">
          <span aria-hidden="true">+{hidden.length}</span>
          <span className="sr-only">
            {hidden.map((agent) => agent.label).join(', ')}
          </span>
        </span>
      ) : null}
    </span>
  );
}

/** A surface in the list's words; a workflow with none is an earlier workflow. */
export function surfaceName(surface: SimulationSurface | null): string {
  return surface === null ? copy.noSurfaceGroup : copy.surfaces[surface];
}

/** Each filter's choices from the URL; a choice the API would refuse is dropped. */
function readSelection(params: Pick<URLSearchParams, 'get'>): FilterSelection {
  return {
    product: readChoices(params.get('product')),
    surface: surfacesOf(readChoices(params.get('surface'))),
    lastAttempt: lastAttemptsOf(readChoices(params.get('lastAttempt'))),
    status: statusesOf(readChoices(params.get('status'))),
  };
}

export function readChoices(value: string | null): string[] {
  if (!value) return [];
  return [...new Set(value.split(',').filter(Boolean))];
}

export function joinChoices(values: readonly string[] | undefined) {
  const joined = [...(values ?? [])].sort().join(',');
  return joined || undefined;
}

function surfacesOf(values: readonly string[] | undefined) {
  const allowed: readonly string[] = SIMULATION_SURFACES;
  return (values ?? []).filter((value): value is SimulationSurface =>
    allowed.includes(value),
  );
}

function lastAttemptsOf(values: readonly string[] | undefined) {
  const allowed: readonly string[] = LAST_ATTEMPT_FILTERS;
  return (values ?? []).filter((value): value is WorkflowLastAttemptFilter =>
    allowed.includes(value),
  );
}

/** The Active / Paused filter's choices. Shared with standalone scenarios. */
export function statusesOf(values: readonly string[] | undefined) {
  const allowed: readonly string[] = RUN_STATUSES;
  return (values ?? []).filter((value): value is RunScheduleStatus =>
    allowed.includes(value),
  );
}

/** A workflow's running scenarios as the list shows them: "–" for none, nothing while unread. */
function scenarioCount(count: number | undefined): string {
  if (count === undefined) return '';
  return count > 0 ? String(count) : '–';
}
