import {
  EXECUTION_COMPARISON_LIMITS,
  executionComparisonSchema,
  type ExecutionComparison,
  type ExecutionComparisonQuery,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { readExecutionComparison } from './execution-comparison-repository.js';

const aggregate = executionComparisonSchema.pick({
  candidateRuns: true,
  totalGroups: true,
  groups: true,
});

export async function executionComparison(
  database: DatabaseRuntime['db'],
  context: OrganizationAccessContext,
  workspaceId: string,
  query: ExecutionComparisonQuery,
): Promise<ExecutionComparison> {
  const scope = await accessContextService.requireWorkspace(
    database,
    context,
    workspaceId,
  );
  const data = aggregate.parse(
    await readExecutionComparison(database, scope, query),
  );
  return {
    period: { from: query.from, to: query.to },
    candidateRuns: data.candidateRuns,
    totalGroups: data.totalGroups,
    overflow:
      data.totalGroups > EXECUTION_COMPARISON_LIMITS.groups ||
      data.groups.some(
        (group) =>
          group.seriesCount > EXECUTION_COMPARISON_LIMITS.seriesPerGroup ||
          group.sharedScenarioVersions >
            EXECUTION_COMPARISON_LIMITS.scenariosPerGroup,
      ),
    limits: EXECUTION_COMPARISON_LIMITS,
    groups: data.groups,
  };
}
