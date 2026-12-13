'use client';
import type {
  WorkflowSummary,
  WorkflowDefinitionRequest,
  WorkflowJobRequest,
  SimulationSurface,
  WorkflowUpdateRequest,
  WorkflowPauseRequest,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { useRetainedWriteState } from '../retained-write-state';
import { scenarioKeys } from '../scenarios/keys';
import { workflowKeys } from './keys';
import {
  addWorkflowJob,
  changeWorkflowSurface,
  archiveWorkflow,
  createWorkflow,
  pauseWorkflows,
  regenerateWorkflow,
  updateWorkflow,
} from './requests';
export function useCreateWorkflow() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: WorkflowDefinitionRequest) =>
      createWorkflow(api, scope.workspaceId, input),
    [workflowKeys.all(scope)],
    workflowKeys.creates(scope),
  );
}
/** Add a workflow in one sentence: one workflow per ticked surface. */
export function useAddWorkflowJob() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: WorkflowJobRequest) =>
      addWorkflowJob(api, scope.workspaceId, input),
    [workflowKeys.all(scope)],
    workflowKeys.creates(scope),
  );
}
export function useWorkflowCreateState() {
  const { scope } = useWorkspaceScope();
  return useRetainedWriteState(workflowKeys.creates(scope));
}
/** Move a workflow to another surface; it is tried there. */
export function useChangeWorkflowSurface() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({
      workflowId,
      surface,
    }: {
      workflowId: string;
      surface: SimulationSurface;
    }) => changeWorkflowSurface(api, scope.workspaceId, workflowId, surface),
    [workflowKeys.all(scope)],
  );
}
/** "Try the job again": a new attempt of the job; the steps follow from it. */
export function useRegenerateWorkflow() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (workflowId: string) =>
      regenerateWorkflow(api, scope.workspaceId, workflowId),
    [workflowKeys.all(scope)],
  );
}
export function useUpdateWorkflow() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({
      workflowId,
      input,
    }: {
      workflowId: string;
      input: WorkflowUpdateRequest;
    }) => updateWorkflow(api, scope.workspaceId, workflowId, input),
    [workflowKeys.all(scope)],
  );
}
/** Archive is the one bulk action: trying a job again and gates are Agentrail's (decided 2026-11-21). */
export type BulkWorkflowAction = 'archive';
/** One request per workflow; each outcome is kept, so a failure is shown by name, never dropped. */
export function useBulkWorkflowAction() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    async ({
      workflows,
    }: {
      kind: BulkWorkflowAction;
      workflows: readonly WorkflowSummary[];
    }) => {
      const outcomes = await Promise.allSettled(
        workflows.map((workflow) =>
          archiveWorkflow(api, scope.workspaceId, workflow.id),
        ),
      );
      return workflows.map((workflow, index) => ({
        workflow,
        outcome: outcomes[index],
      }));
    },
    [workflowKeys.all(scope)],
  );
}
/**
 * Pause or resume workflows' scheduled runs. A paused workflow's scenarios
 * stop running on schedule too, so the scenario lists are read again.
 */
export function usePauseWorkflows() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: WorkflowPauseRequest) =>
      pauseWorkflows(api, scope.workspaceId, input),
    [workflowKeys.all(scope), scenarioKeys.all(scope)],
  );
}
