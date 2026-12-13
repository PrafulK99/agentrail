'use client';
import { useState, type ReactNode } from 'react';
import { SIMULATION_SURFACES, type Scenario } from '@agentrail/contracts';
import { HoldOpen, useKept } from '@agentrail/ui/components/held-open';
import { MoreHorizontal, Plus } from 'lucide-react';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { toast } from '@agentrail/ui/components/sonner';
import { cn } from '@agentrail/ui/lib/utils';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { Input } from '@agentrail/ui/components/input';
import { TablePagination } from '@agentrail/ui/components/pagination';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
  TableSelectCell,
  TableSelectHead,
  TableState,
} from '@agentrail/ui/components/table';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import {
  useDeleteScenario,
  usePauseScenarios,
} from '../../api/scenarios/mutations';
import {
  useScenarioOptions,
  useUnassignedScenarios,
} from '../../api/scenarios/queries';
import type {
  ScenarioListCounts,
  ScenarioListSurface,
} from '../../api/scenarios/requests';
import { useAllTags } from '../../api/tags/queries';
import { FilterSheet } from '../../components/filter-sheet';
import { ConfirmDialog } from '../../components/feedback/confirm-dialog';
import { RequestError } from '../../components/feedback/request-error';
import { SlowLoading } from '../../components/feedback/slow-loading';
import { readFailure } from '../../lib/api-error-message';
import {
  useDebouncedSearch,
  useLocationSearch,
  useReplaceSearchParams,
} from '../../lib/url-state';
import { scenarioCopy } from '../scenarios/copy';
import { ScenarioForm } from '../scenarios/scenario-form';
import { orderedSurfaces, pageOf, RUN_STATUSES } from './list-model';
import {
  pauseFailure,
  ScenarioBulkBar,
  ScenarioDeleteConfirm,
  withoutUnconfirmed,
  type BulkRunAttempt,
} from './bulk-actions';
import {
  joinChoices,
  readChoices,
  statusesOf,
  surfaceName,
} from './workspace-list';
import { aboutLabel, tooltips } from '../../copy/tooltips';
import { workflowCopy as copy } from './copy';
import { BrandMention, TagNames } from './scenario-labels';

const PAGE_SIZES = [10, 25, 50] as const;

/**
 * Standalone scenarios intentionally have no workflow-completion check.
 * Members and Admins run, pause, re-model and delete them; creating and
 * editing are an Admin's. Search, filters and their counts come from the
 * API; the matching rows are paged here.
 */
export function UnassignedAsks({
  admin,
  onAdd,
}: {
  admin: boolean;
  onAdd: () => void;
}) {
  const params = useLocationSearch();
  const filters = readStandaloneFilters(params);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const query = useUnassignedScenarios({
    q: filters.search,
    status: filters.statuses,
    ...(filters.surface === undefined ? {} : { surface: filters.surface }),
  });
  const options = useScenarioOptions();
  const pause = usePauseScenarios();
  const [editing, setEditing] = useState<{ id: string }>();
  const keptEditing = useKept(editing);
  const [removing, setRemoving] = useState<string>();
  const [bulkRemoving, setBulkRemoving] = useState<readonly Scenario[]>();
  // A Run now batch whose answer was lost, kept past the dialog so it is
  // only ever sent again with its own key.
  const [retainedRun, setRetainedRun] = useState<BulkRunAttempt>();
  const { shown, loading, pageSize, paged, selected } = standaloneRows(
    query,
    params,
    selectedIds,
  );
  const clearSelected = () => setSelectedIds(new Set());
  const rowActions = {
    selectedIds,
    setSelected: (ids: readonly string[], checked: boolean) =>
      setSelectedIds((previous) => toggled(previous, ids, checked)),
    pausing: pause.isPending,
    onPause: (scenario: Scenario) =>
      pause.mutate(
        { scenarioIds: [scenario.id], paused: !scenario.paused },
        {
          onSuccess: (result) =>
            toast.success(
              copy.pausedScenarios(
                result.paused,
                result.updatedScenarioIds.length,
              ),
            ),
          onError: (error) => toast.error(pauseFailure(error)),
        },
      ),
    onEdit: (id: string) => setEditing({ id }),
    onRemove: setRemoving,
  };
  const table = {
    admin,
    pageSize,
    rowActions,
    onPage: () => undefined,
    onPageSize: () => undefined,
  };
  return (
    <section
      className={cn('flex flex-col gap-4 pt-3', selected.length > 0 && 'pb-16')}
    >
      <StandaloneToolbar
        filters={filters}
        counts={query.data?.counts}
        clearSelected={clearSelected}
      />
      <StandaloneReadErrors query={query} options={options} />
      <StandaloneRows
        table={table}
        loading={loading}
        shown={shown}
        paged={paged}
        narrowed={filters.narrowed}
        onAdd={onAdd}
        clearSelected={clearSelected}
      />
      {query.isPending ? <SlowLoading label={copy.loading} /> : null}
      {selected.length > 0 ? (
        <ScenarioBulkBar
          selected={selected}
          agentModels={options.data?.agentModels}
          retainedRun={retainedRun}
          retainRun={setRetainedRun}
          clear={clearSelected}
          remove={() => setBulkRemoving(selected)}
        />
      ) : null}
      <HoldOpen open={editing !== undefined}>
        {keptEditing ? (
          <ScenarioForm
            key={keptEditing.id}
            open={editing !== undefined}
            scenarioId={keptEditing.id}
            onClose={() => setEditing(undefined)}
          />
        ) : null}
      </HoldOpen>
      <StandaloneDeletes
        removing={removing}
        setRemoving={setRemoving}
        bulkRemoving={bulkRemoving}
        setBulkRemoving={setBulkRemoving}
        setSelectedIds={setSelectedIds}
      />
    </section>
  );
}

/**
 * The rows the list shows: held-out scenarios left out, then paged. While a
 * new search or filter is read the table says it is loading.
 */
function standaloneRows(
  query: ReturnType<typeof useUnassignedScenarios>,
  params: Pick<URLSearchParams, 'get'>,
  selectedIds: ReadonlySet<string>,
) {
  // Held-out scenarios are not shown.
  const shown = query.data?.items.filter((scenario) => !scenario.heldOut);
  const pageSize = readPageSize(params.get('askPerPage'));
  const paged = shown
    ? pageOf(shown, Number(params.get('askPage') ?? '1'), pageSize)
    : undefined;
  return {
    shown,
    loading: query.isPending || (query.isFetching && query.isPlaceholderData),
    pageSize,
    paged,
    // Only rows on the page shown count as selected: a bulk action never
    // reaches a row on another page, and never more than a page of rows.
    selected:
      paged?.items.filter((scenario) => selectedIds.has(scenario.id)) ?? [],
  };
}

/** The table while loading, empty, or holding a page of rows. */
function StandaloneRows({
  table,
  loading,
  shown,
  paged,
  narrowed,
  onAdd,
  clearSelected,
}: {
  table: Pick<
    Parameters<typeof StandaloneTable>[0],
    'admin' | 'pageSize' | 'rowActions' | 'onPage' | 'onPageSize'
  >;
  loading: boolean;
  shown: readonly Scenario[] | undefined;
  paged: ReturnType<typeof pageOf<Scenario>> | undefined;
  narrowed: boolean;
  onAdd: () => void;
  clearSelected: () => void;
}) {
  const replace = useReplaceSearchParams();
  if (loading)
    return (
      <StandaloneTable
        {...table}
        scenarios={[]}
        loading
        page={1}
        pageCount={1}
        range="0–0"
        total={0}
      />
    );
  if (!shown || !paged) return null;
  return (
    <StandaloneTable
      {...table}
      scenarios={paged.items}
      page={paged.page}
      pageCount={paged.pageCount}
      range={paged.range}
      total={shown.length}
      // Another page's rows are out of sight, so the selection goes.
      onPage={(page) => {
        clearSelected();
        replace({ askPage: page === 1 ? undefined : String(page) });
      }}
      onPageSize={(rows) => {
        clearSelected();
        replace({
          askPerPage: rows === 25 ? undefined : String(rows),
          askPage: undefined,
        });
      }}
      {...(shown.length === 0
        ? {
            empty: emptyOf(
              narrowed,
              table.admin,
              () => {
                clearSelected();
                replace({
                  askSearch: undefined,
                  askStatus: undefined,
                  askSurface: undefined,
                  askPage: undefined,
                });
              },
              onAdd,
            ),
          }
        : {})}
    />
  );
}

/** The search and filters from the URL; a value the API would refuse is dropped. */
function readStandaloneFilters(params: Pick<URLSearchParams, 'get'>) {
  const search = params.get('askSearch') ?? '';
  const statuses = statusesOf(readChoices(params.get('askStatus')));
  const surface = surfaceOf(params.get('askSurface'));
  return {
    search,
    statuses,
    surface,
    narrowed:
      search.trim() !== '' || statuses.length > 0 || surface !== undefined,
  };
}

/** The info mark, the search and the Filter button with its sheet. */
function StandaloneToolbar({
  filters,
  counts,
  clearSelected,
}: {
  filters: ReturnType<typeof readStandaloneFilters>;
  /** The API's counts; undefined until read. */
  counts: ScenarioListCounts | undefined;
  clearSelected: () => void;
}) {
  const replace = useReplaceSearchParams();
  const { surface } = filters;
  // A search or filter change clears the selection, so a bulk action never
  // reaches a row the person can no longer see.
  const [draft, setDraft] = useDebouncedSearch(filters.search, (value) => {
    clearSelected();
    replace({
      askSearch: value.length > 0 ? value : undefined,
      askPage: undefined,
    });
  });
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <InfoTip label={copy.aboutStandalone}>{copy.standaloneHint}</InfoTip>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          controlSize="compact"
          className="max-w-xs"
          aria-label={copy.findAsk}
          placeholder={copy.findAsk}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <FilterSheet
          selection={{
            surface: surface === undefined ? [] : [surface],
            status: filters.statuses,
          }}
          copy={{
            filter: copy.filter,
            title: copy.filterTitle,
            reset: copy.resetFilters,
            show: copy.showResults,
            buttonLabel: copy.filterButton,
          }}
          groups={[
            {
              key: 'surface',
              label: copy.filterSurface,
              single: true,
              options: orderedSurfaces([
                ...surfacesListed(Object.keys(counts?.surface ?? {})),
                ...(surface === undefined ? [] : [surface]),
              ]).map((each) => ({
                value: each,
                label:
                  each === 'any' ? scenarioCopy.anySurface : surfaceName(each),
                count: counts?.surface[each],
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
            replace({
              askSurface: next.surface?.[0],
              askStatus: joinChoices(next.status),
              askPage: undefined,
            });
          }}
        />
      </div>
    </div>
  );
}

/** Each failed read once, with a retry; a refresh keeps the last rows. */
function StandaloneReadErrors({
  query,
  options,
}: {
  query: ReturnType<typeof useUnassignedScenarios>;
  options: ReturnType<typeof useScenarioOptions>;
}) {
  // Read here so a failed read is shown once, with a retry; rows share it.
  const tags = useAllTags();
  const unread = query.data === undefined;
  return (
    <>
      {query.isError ? (
        <RequestError
          error={query.error}
          message={readFailure(
            query.error,
            unread ? copy.standaloneLoadFailed : copy.standaloneRefreshFailed,
          )}
          {...(unread ? {} : { presentation: 'refresh' as const })}
          retry={() => void query.refetch()}
        />
      ) : null}
      {tags.isError ? (
        <RequestError error={tags.error} retry={() => void tags.refetch()} />
      ) : null}
      {options.isError ? (
        <RequestError
          error={options.error}
          message={readFailure(options.error, copy.agentsFailed)}
          retry={() => void options.refetch()}
        />
      ) : null}
    </>
  );
}

/**
 * Deleting one scenario from its menu, and the selection from the pill. The
 * scenarios whose delete answer was lost may be gone, so no later bulk
 * delete sends them again; a page refresh shows what happened.
 */
function StandaloneDeletes({
  removing,
  setRemoving,
  bulkRemoving,
  setBulkRemoving,
  setSelectedIds,
}: {
  removing: string | undefined;
  setRemoving: (id: string | undefined) => void;
  bulkRemoving: readonly Scenario[] | undefined;
  setBulkRemoving: (scenarios: readonly Scenario[] | undefined) => void;
  setSelectedIds: (
    update: (previous: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
}) {
  const remove = useDeleteScenario();
  const [unconfirmedIds, setUnconfirmedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const deleting = withoutUnconfirmed(bulkRemoving, unconfirmedIds);
  return (
    <>
      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined);
        }}
        title={scenarioCopy.removeTitle}
        description={scenarioCopy.removeDescription}
        confirmLabel={scenarioCopy.remove}
        pendingLabel={scenarioCopy.removing}
        cancelLabel={copy.cancel}
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (removing)
            remove.mutate(removing, {
              onSuccess: () => setRemoving(undefined),
            });
        }}
      />
      <ScenarioDeleteConfirm
        scenarios={deleting.kept}
        leftOut={deleting.leftOut}
        close={() => setBulkRemoving(undefined)}
        done={() => {
          setBulkRemoving(undefined);
          setSelectedIds(() => new Set());
        }}
        narrow={(retryable, settledIds, unconfirmed) => {
          setBulkRemoving(retryable);
          setUnconfirmedIds(
            (previous) => new Set([...previous, ...unconfirmed]),
          );
          setSelectedIds((previous) => {
            const next = new Set(previous);
            for (const id of settledIds) next.delete(id);
            return next;
          });
        }}
      />
    </>
  );
}

/** The empty table: no matches, with a way back, or no scenarios at all. */
function emptyOf(
  narrowed: boolean,
  admin: boolean,
  clear: () => void,
  add: () => void,
) {
  if (narrowed)
    return {
      title: copy.noAskMatches,
      action: (
        <Button type="button" variant="secondary" size="sm" onClick={clear}>
          {copy.clearSearch}
        </Button>
      ),
    };
  return {
    title: copy.noStandaloneAsks,
    ...(admin
      ? {
          action: (
            <Button type="button" size="sm" onClick={add}>
              <Plus aria-hidden="true" />
              {copy.addStandalone}
            </Button>
          ),
        }
      : {}),
  };
}

/** What each row does: its checkbox and its menu. */
interface StandaloneRowActions {
  readonly selectedIds: ReadonlySet<string>;
  readonly setSelected: (ids: readonly string[], checked: boolean) => void;
  readonly pausing: boolean;
  readonly onPause: (scenario: Scenario) => void;
  readonly onEdit: (id: string) => void;
  readonly onRemove: (id: string) => void;
}

function StandaloneTable({
  scenarios,
  admin,
  page,
  pageCount,
  pageSize,
  range,
  total,
  rowActions,
  onPage,
  onPageSize,
  empty,
  loading = false,
}: {
  scenarios: readonly Scenario[];
  admin: boolean;
  page: number;
  pageCount: number;
  pageSize: number;
  range: string;
  total: number;
  rowActions: StandaloneRowActions;
  onPage: (page: number) => void;
  onPageSize: (rows: number) => void;
  empty?: { title: string; action?: ReactNode };
  loading?: boolean;
}) {
  const columns = 5;
  const { selectedIds, setSelected } = rowActions;
  const pageIds = scenarios.map(({ id }) => id);
  const ticked = pageIds.filter((id) => selectedIds.has(id)).length;
  return (
    <TableFrame>
      <Table>
        <TableHeader>
          <TableRow>
            <TableSelectHead
              label={copy.chooseScenario}
              disabled={loading || pageIds.length === 0}
              checked={
                ticked === 0
                  ? false
                  : ticked === pageIds.length
                    ? true
                    : 'indeterminate'
              }
              onCheckedChange={(checked) => setSelected(pageIds, checked)}
            />
            <TableHead className="w-[60%]">{copy.scenarioColumn}</TableHead>
            <TableHead>
              <span className="inline-flex items-center gap-1">
                {copy.naming}
                <InfoTip label={aboutLabel(copy.naming)}>
                  {tooltips.workflows.asks}
                </InfoTip>
              </span>
            </TableHead>
            <TableHead>{copy.tagsColumn}</TableHead>
            <TableHead>
              <span className="sr-only">{copy.actions}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableState
              columns={columns}
              state="loading"
              title={copy.loading}
            />
          ) : null}
          {!loading && empty ? (
            <TableState
              columns={columns}
              state="empty"
              title={empty.title}
              illustration={<RaccoonIllustration />}
              {...(empty.action ? { action: empty.action } : {})}
            />
          ) : null}
          {loading
            ? null
            : scenarios.map((scenario) => (
                <TableRow key={scenario.id}>
                  <TableSelectCell
                    label={copy.select(scenario.currentVersion.ask)}
                    checked={selectedIds.has(scenario.id)}
                    onCheckedChange={(checked) =>
                      setSelected([scenario.id], checked)
                    }
                  />
                  <TableCell className="whitespace-normal">
                    <span className="flex items-start gap-2">
                      <p
                        className={cn(
                          'line-clamp-2',
                          scenario.paused && 'opacity-60',
                        )}
                      >
                        {scenario.currentVersion.ask}
                      </p>
                      {scenario.paused ? (
                        <Badge variant="neutral">{copy.paused}</Badge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell className={cn(scenario.paused && 'opacity-60')}>
                    <BrandMention kind={scenario.kind} />
                  </TableCell>
                  <TableCell
                    className={cn(
                      'whitespace-normal',
                      scenario.paused && 'opacity-60',
                    )}
                  >
                    <TagNames ids={scenario.tagIds} />
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center justify-end gap-1">
                      <ScenarioMenu
                        scenario={scenario}
                        admin={admin}
                        pausing={rowActions.pausing}
                        onPause={() => rowActions.onPause(scenario)}
                        onEdit={() => rowActions.onEdit(scenario.id)}
                        onRemove={() => rowActions.onRemove(scenario.id)}
                      />
                    </span>
                  </TableCell>
                </TableRow>
              ))}
        </TableBody>
      </Table>
      {loading || empty ? null : (
        <TablePagination
          page={page}
          pageCount={pageCount}
          rowsPerPage={pageSize}
          rowsPerPageOptions={PAGE_SIZES}
          range={range}
          totalItems={total}
          onPageChange={onPage}
          onRowsPerPageChange={onPageSize}
        />
      )}
    </TableFrame>
  );
}

/** Pause, Resume and Delete are everyone's; Edit and Attach are an Admin's. */
function ScenarioMenu({
  scenario,
  admin,
  pausing,
  onPause,
  onEdit,
  onRemove,
}: {
  scenario: Scenario;
  admin: boolean;
  pausing: boolean;
  onPause: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={copy.actionsFor(scenario.currentVersion.ask)}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width="actions">
        <DropdownMenuItem disabled={pausing} onSelect={onPause}>
          {scenario.paused ? copy.resume : copy.pause}
        </DropdownMenuItem>
        {admin ? (
          <>
            <DropdownMenuItem onSelect={onEdit}>
              {copy.editAsk}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onEdit}>
              {copy.attachWorkflow}
            </DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onRemove}>
          {copy.deleteAsk}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function toggled<T>(
  current: ReadonlySet<T>,
  values: readonly T[],
  on: boolean,
): Set<T> {
  const next = new Set(current);
  for (const value of values) {
    if (on) next.add(value);
    else next.delete(value);
  }
  return next;
}

/** A standalone surface from the URL; one the API would refuse is dropped. */
function surfaceOf(value: string | null): ScenarioListSurface | undefined {
  return surfacesListed(value === null ? [] : [value])[0];
}

function surfacesListed(values: readonly string[]): ScenarioListSurface[] {
  const allowed: readonly string[] = [...SIMULATION_SURFACES, 'any'];
  return values.filter((value): value is ScenarioListSurface =>
    allowed.includes(value),
  );
}

function readPageSize(value: string | null) {
  const parsed = Number(value);
  return PAGE_SIZES.some((size) => size === parsed) ? parsed : 25;
}
