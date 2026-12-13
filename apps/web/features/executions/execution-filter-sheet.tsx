'use client';

import { useState, type ReactNode } from 'react';
import {
  SIMULATION_JUDGING_STATUSES,
  SIMULATION_RUN_STATUSES,
  simulationAskTypeSchema,
  simulationJudgingStatusSchema,
  simulationRunStatusSchema,
  type SimulationRunSummaryQuery,
} from '@agentrail/contracts';
import { ActiveFilterChip } from '@agentrail/ui/components/active-filter-chip';
import { Button } from '@agentrail/ui/components/button';
import type {
  ExecutionFilters,
  ExecutionWindow,
} from '../../api/simulations/keys';
import {
  useExecutionAgentModels,
  useExecutionRepositories,
  useSimulationSummary,
} from '../../api/simulations/queries';
import {
  FilterSheet,
  type FilterGroup,
  type FilterSelection,
} from '../../components/filter-sheet';
import { RequestError } from '../../components/feedback/request-error';
import { PairNames } from '../../components/named-logo';
import { readFailure } from '../../lib/api-error-message';
import { simulationCopy } from '../simulations/copy';
import { executionCopy as copy } from './copy';
import { executionFilters, type ExecutionFilterChange } from './filters';
import { repositoryName } from './format';
import { judgingCopy } from './judging-copy';
import {
  EXECUTION_RANGES,
  executionRange,
  type ExecutionRange,
} from './list-model';

/**
 * The run filters `GET …/simulations` takes, in the shared filter sheet.
 * With `counts`, how many runs each agent/model and each status holds, from
 * the runs summary split by agent/model with the list's own search and
 * window: the options come from their own routes, and no count comes from
 * paging the list. The summary has no split by repository, so those options
 * carry no count. Without `counts` (a list the summary cannot narrow to, such
 * as recordings) no option carries one.
 */
export function ExecutionFilterSheet({
  filters,
  dateRange,
  counts,
  onApply,
}: {
  filters: ExecutionFilters;
  dateRange: ExecutionRange | undefined;
  counts?: { readonly window: ExecutionWindow; readonly search: string };
  onApply: (next: {
    filters: ExecutionFilters;
    range: ExecutionRange | undefined;
  }) => void;
}) {
  // The counts and repositories are read once the sheet opens.
  const [open, setOpen] = useState(false);
  const catalog = useSimulationSummary(summaryFilter(filters, counts), {
    keepPrevious: true,
    read: open && counts !== undefined,
  });
  // Unread, and never read without `counts`: no option is counted.
  const counted = counts === undefined ? undefined : catalog.data;
  const agentModels = useExecutionAgentModels();
  const repositories = useExecutionRepositories(open);
  const byAgentModel = new Map(
    (counted?.groups ?? []).map((group) => [group.key, group.runs]),
  );
  const note = (pending: boolean, label: string, failure: ReactNode) =>
    pending ? (
      <p className="text-xs text-muted-foreground">{label}</p>
    ) : (
      failure
    );
  const groups: FilterGroup[] = [
    {
      key: 'askType',
      label: judgingCopy.typeColumn,
      single: true,
      options: simulationAskTypeSchema.options.map((type) => ({
        value: type,
        label: judgingCopy.askTypeFilter[type],
      })),
    },
    {
      key: 'judgingStatus',
      label: judgingCopy.filterJudgingLabel,
      single: true,
      options: SIMULATION_JUDGING_STATUSES.map((status) => ({
        value: status,
        label: judgingCopy.filterStatuses[status],
      })),
    },
    {
      key: 'range',
      label: copy.range,
      single: true,
      options: EXECUTION_RANGES.map((range) => ({
        value: range,
        label: copy.ranges[range],
      })),
    },
    {
      key: 'agentModelId',
      label: copy.filterAgent,
      single: true,
      options: (agentModels.data ?? []).map((option) => ({
        value: option.id,
        label: <PairNames pair={option} />,
        count:
          counted === undefined
            ? undefined
            : (byAgentModel.get(option.id) ?? 0),
      })),
      note: note(
        agentModels.isPending,
        simulationCopy.loadingAgentModels,
        agentModels.isError ? (
          <RequestError
            error={agentModels.error}
            message={readFailure(
              agentModels.error,
              copy.agentModelsUnavailable,
            )}
            presentation="refresh"
            retry={() => void agentModels.refetch()}
          />
        ) : null,
      ),
    },
    {
      key: 'status',
      label: copy.filterStatusLabel,
      single: true,
      options: SIMULATION_RUN_STATUSES.map((status) => ({
        value: status,
        label: copy.statuses[status],
        count: counted?.statuses[status],
      })),
      note: note(
        catalog.isPending && catalog.isFetching,
        copy.countingRuns,
        catalog.isError ? (
          <RequestError
            error={catalog.error}
            message={readFailure(catalog.error, copy.unavailable)}
            presentation="refresh"
            retry={() => void catalog.refetch()}
          />
        ) : null,
      ),
    },
    {
      key: 'repository',
      label: copy.filterRepositoryLabel,
      single: true,
      options: [
        { value: 'none', label: copy.emptyProject },
        ...(repositories.data ?? []).map((url) => ({
          value: url,
          label: repositoryName(url),
        })),
      ],
      note: note(
        repositories.isPending,
        simulationCopy.loadingRepositories,
        repositories.isError ? (
          <RequestError
            error={repositories.error}
            message={readFailure(
              repositories.error,
              copy.repositoriesUnavailable,
            )}
            presentation="refresh"
            retry={() => void repositories.refetch()}
          />
        ) : null,
      ),
    },
  ];
  const selection: FilterSelection = {
    askType: listOf(filters.askType),
    judgingStatus: listOf(filters.judgingStatus),
    range: listOf(dateRange),
    agentModelId: listOf(filters.agentModelId),
    status: listOf(filters.status),
    repository: listOf(filters.repository),
  };
  return (
    <FilterSheet
      groups={groups}
      selection={selection}
      onOpenChange={setOpen}
      copy={{
        filter: copy.filter,
        title: copy.filterTitle,
        reset: copy.resetFilters,
        show: copy.showResults,
        buttonLabel: (count) =>
          count > 0
            ? `${copy.filter}, ${copy.filterCount(count)}`
            : copy.filter,
      }}
      onApply={(next) =>
        onApply({
          filters: executionFilters({
            askType: simulationAskTypeSchema.safeParse(next.askType?.[0]).data,
            judgingStatus: simulationJudgingStatusSchema.safeParse(
              next.judgingStatus?.[0],
            ).data,
            agentModelId: next.agentModelId?.[0],
            status: simulationRunStatusSchema.safeParse(next.status?.[0]).data,
            repository: next.repository?.[0],
          }),
          range: executionRange(next.range?.[0] ?? null),
        })
      }
    />
  );
}

// The runs summary's query for the list's search, window and repository.
function summaryFilter(
  filters: ExecutionFilters,
  counts:
    { readonly window: ExecutionWindow; readonly search: string } | undefined,
): SimulationRunSummaryQuery {
  const window = counts?.window ?? {};
  const search = counts?.search ?? '';
  return {
    groupBy: 'agent_model',
    ...(filters.repository === undefined
      ? {}
      : { repository: filters.repository }),
    ...(search.length === 0 ? {} : { q: search }),
    ...(window.from === undefined ? {} : { from: window.from }),
    ...(window.to === undefined ? {} : { to: window.to }),
  };
}

function listOf(value: string | undefined): readonly string[] {
  return value === undefined ? [] : [value];
}

export function ActiveFilters({
  filters,
  dateRange,
  onFiltersChange,
  onRangeClear,
  onClear,
  searching,
}: {
  filters: ExecutionFilters;
  dateRange: ExecutionRange | undefined;
  onFiltersChange: (next: ExecutionFilters) => void;
  onRangeClear: () => void;
  onClear: () => void;
  searching: boolean;
}) {
  const agentModels = useExecutionAgentModels();
  const chips = filterChips(filters, {
    agent:
      agentModels.data?.find((option) => option.id === filters.agentModelId) ??
      null,
  });
  if (chips.length === 0 && dateRange === undefined && !searching) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <ActiveFilterChip
          key={chip.key}
          filterKey={chip.key}
          value={chip.value}
          onRemove={() =>
            onFiltersChange(executionFilters({ ...filters, ...chip.clear }))
          }
        />
      ))}
      {dateRange === undefined ? null : (
        <ActiveFilterChip
          filterKey={copy.range}
          value={copy.ranges[dateRange]}
          onRemove={onRangeClear}
        />
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onClear}>
        {copy.clearFilters}
      </Button>
    </div>
  );
}

function filterChips(
  filters: ExecutionFilters,
  names: {
    agent: { agent: string; model: string } | null;
  },
) {
  const chips: {
    key: string;
    value: ReactNode;
    clear: ExecutionFilterChange;
  }[] = [];
  if (filters.askType) {
    chips.push({
      key: judgingCopy.typeColumn,
      value: judgingCopy.askTypeBadge[filters.askType],
      clear: { askType: undefined },
    });
  }
  if (filters.judgingStatus) {
    chips.push({
      key: judgingCopy.filterJudgingLabel,
      value: judgingCopy.filterStatuses[filters.judgingStatus],
      clear: { judgingStatus: undefined },
    });
  }
  if (filters.status) {
    chips.push({
      key: copy.filterStatusLabel,
      value: copy.statuses[filters.status],
      clear: { status: undefined },
    });
  }
  if (filters.agentModelId) {
    chips.push({
      key: copy.filterAgent,
      value: names.agent ? <PairNames pair={names.agent} /> : copy.filterAgent,
      clear: { agentModelId: undefined },
    });
  }
  if (filters.repository) {
    chips.push({
      key: copy.filterRepositoryLabel,
      value:
        filters.repository === 'none'
          ? copy.emptyProject
          : repositoryName(filters.repository),
      clear: { repository: undefined },
    });
  }
  return chips;
}
