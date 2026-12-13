'use client';
import type {
  Scenario,
  ScenarioBulkAgentModelsRequest,
  ScenarioPauseRequest,
  ScenarioWriteRequest,
  ScenarioUpdateRequest,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { useRetainedWriteState } from '../retained-write-state';
import { workflowKeys } from '../workflows/keys';
import { scenarioKeys } from './keys';
import {
  createScenario,
  updateScenario,
  deleteScenario,
  archiveScenarios,
  pauseScenarios,
  setScenarioAgentModels,
} from './requests';
export function useCreateScenario() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: ScenarioWriteRequest) =>
      createScenario(api, scope.workspaceId, input),
    [scenarioKeys.all(scope), workflowKeys.all(scope)],
    scenarioKeys.creates(scope),
  );
}
export function useScenarioCreateState() {
  const { scope } = useWorkspaceScope();
  return useRetainedWriteState(scenarioKeys.creates(scope));
}
export function useUpdateScenario() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ id, input }: { id: string; input: ScenarioUpdateRequest }) =>
      updateScenario(api, scope.workspaceId, id, input),
    [scenarioKeys.all(scope), workflowKeys.all(scope)],
  );
}
export function useDeleteScenario() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (id: string) => deleteScenario(api, scope.workspaceId, id),
    [scenarioKeys.all(scope), workflowKeys.all(scope)],
  );
}
/** Pause or resume scenarios' scheduled runs. */
export function usePauseScenarios() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: ScenarioPauseRequest) =>
      pauseScenarios(api, scope.workspaceId, input),
    [scenarioKeys.all(scope), workflowKeys.all(scope)],
  );
}
/** Replace the agent models of every scenario in the selection at once. */
export function useSetScenarioAgentModels() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: ScenarioBulkAgentModelsRequest) =>
      setScenarioAgentModels(api, scope.workspaceId, input),
    [scenarioKeys.all(scope), workflowKeys.all(scope)],
  );
}
/** Max scenario IDs per bulk archive call. */
const ARCHIVE_BATCH = 100;
/**
 * Soft-deletes (archives) selected scenarios in atomic batches of up to 100.
 */
export function useBulkDeleteScenarios() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    async (scenarios: readonly Scenario[]) => {
      const results: {
        scenario: Scenario;
        outcome: PromiseSettledResult<unknown>;
      }[] = [];
      for (let start = 0; start < scenarios.length; start += ARCHIVE_BATCH) {
        const chunk = scenarios.slice(start, start + ARCHIVE_BATCH);
        try {
          const response = await archiveScenarios(api, scope.workspaceId, {
            scenarioIds: chunk.map((s) => s.id),
          });
          for (const scenario of chunk) {
            results.push({
              scenario,
              outcome: { status: 'fulfilled', value: response },
            });
          }
        } catch (reason) {
          for (const scenario of chunk) {
            results.push({
              scenario,
              outcome: { status: 'rejected', reason },
            });
          }
        }
      }
      return results;
    },
    [scenarioKeys.all(scope), workflowKeys.all(scope)],
  );
}
