'use client';

import { useMutation } from '@tanstack/react-query';
import type {
  SimulationBulkRunRequest,
  SimulationScenarioRunRequest,
  SimulationSettingsUpdateRequest,
} from '@agentrail/contracts';
import { executionQuotaKeys } from '../execution-quota/keys';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { simulationKeys } from './keys';
import {
  downloadWorkspace,
  runScenario,
  runScenariosBulk,
  updateSimulationSettings,
} from './requests';

// Only the changed fields are sent, so a repeat sets the same values.
export function useSaveSimulationSettingsMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: SimulationSettingsUpdateRequest) =>
      updateSimulationSettings(api, scope.workspaceId, input),
    [simulationKeys.settings(scope)],
  );
}

// The archive of an attempt's code, as bytes to save. Nothing is written, so
// nothing is invalidated.
export function useWorkspaceDownload(runId: string) {
  const { api, scope } = useWorkspaceScope();
  return useMutation({
    mutationFn: (attempt: number | undefined) =>
      downloadWorkspace(api, scope.workspaceId, runId, attempt),
  });
}

// Runs one scenario now; the new run is listed with the workspace's runs and
// counts against the organization's monthly quota.
export function useRunScenarioMutation(scenarioId: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: SimulationScenarioRunRequest) =>
      runScenario(api, scope.workspaceId, scenarioId, input),
    [simulationKeys.lists(scope), executionQuotaKeys.all(scope)],
  );
}

// Runs the selection now; the new runs are listed with the workspace's runs and
// count against the organization's monthly quota.
export function useBulkRunMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({
      input,
      idempotencyKey,
    }: {
      input: SimulationBulkRunRequest;
      idempotencyKey: string;
    }) => runScenariosBulk(api, scope.workspaceId, input, idempotencyKey),
    [simulationKeys.lists(scope), executionQuotaKeys.all(scope)],
  );
}
