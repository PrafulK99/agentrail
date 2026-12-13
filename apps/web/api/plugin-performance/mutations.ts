'use client';
import type {
  WorkflowTrackingWrite,
  AttemptNamespaceCreate,
  AttemptNamespaceProducers,
  PluginCreate,
  PluginBindingCreate,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useRetainedWriteState } from '../retained-write-state';
import { useWorkspaceWrite } from '../workspace-write';
import { performanceKeys as keys } from './keys';
import * as requests from './requests';
export function useSaveTracking(id: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: WorkflowTrackingWrite) =>
      requests.saveTracking(api, scope.workspaceId, id, input),
    [keys.all(scope)],
  );
}
export function useCreateNamespace() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: AttemptNamespaceCreate) =>
      requests.createNamespace(api, scope.workspaceId, input),
    [keys.namespaces(scope)],
    keys.creates(scope, 'namespace'),
  );
}
export function useCreatePlugin() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: PluginCreate) =>
      requests.createPlugin(api, scope.workspaceId, input),
    [keys.plugins(scope)],
    keys.creates(scope, 'plugin'),
  );
}
export function useBindPlugin(id: string) {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: PluginBindingCreate) =>
      requests.bindPlugin(api, scope.workspaceId, id, input),
    [keys.plugin(scope, id)],
    keys.creates(scope, id),
  );
}

export function usePerformanceCreateState(resource: string) {
  const { scope } = useWorkspaceScope();
  return useRetainedWriteState(keys.creates(scope, resource));
}

export function useAuthorizeProducers(namespaceId: string) {
  const { api, scope } = useWorkspaceScope();
  // Additive authorization is repeatable: retrying cannot replace grants or duplicate them.
  return useWorkspaceWrite(
    (input: AttemptNamespaceProducers) =>
      requests.authorizeProducers(api, scope.workspaceId, namespaceId, input),
    [keys.namespaces(scope)],
  );
}
