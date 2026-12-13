import { simulationExecutionListQuerySchema } from '@agentrail/contracts';
import type { ExecutionFilters } from '../../api/simulations/keys';

const listQuery = simulationExecutionListQuerySchema.shape;

export type ExecutionFilterChange = {
  [Key in keyof ExecutionFilters]?: ExecutionFilters[Key] | undefined;
};

// Only active filters are kept.
export function executionFilters(
  change: ExecutionFilterChange,
): ExecutionFilters {
  return {
    ...(change.agentModelId ? { agentModelId: change.agentModelId } : {}),
    ...(change.repository ? { repository: change.repository } : {}),
    ...(change.status ? { status: change.status } : {}),
    ...(change.askType ? { askType: change.askType } : {}),
    ...(change.judgingStatus ? { judgingStatus: change.judgingStatus } : {}),
  };
}

// A value the list query would refuse is ignored rather than sent.
export function readExecutionFilters(
  params: Pick<URLSearchParams, 'get'>,
): ExecutionFilters {
  return executionFilters({
    agentModelId: listQuery.agentModelId.safeParse(params.get('agentModelId'))
      .data,
    repository: listQuery.repository.safeParse(params.get('repository')).data,
    status: listQuery.status.safeParse(params.get('status')).data,
    askType: listQuery.askType.safeParse(params.get('askType')).data,
    judgingStatus: listQuery.judgingStatus.safeParse(
      params.get('judgingStatus'),
    ).data,
  });
}

export function executionFilterParams(filters: ExecutionFilters) {
  return {
    agentModelId: filters.agentModelId,
    repository: filters.repository,
    status: filters.status,
    askType: filters.askType,
    judgingStatus: filters.judgingStatus,
  };
}

export function hasExecutionFilters(filters: ExecutionFilters) {
  return Object.keys(executionFilters(filters)).length > 0;
}
