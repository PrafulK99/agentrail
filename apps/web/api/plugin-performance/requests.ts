import {
  PLUGIN_MCP_SURFACE_HEADER,
  workflowTrackingSchema,
  workflowTrackingWriteSchema,
  attemptNamespaceSchema,
  attemptNamespaceListSchema,
  attemptNamespaceCreateSchema,
  attemptNamespaceProducersSchema,
  type AttemptNamespaceProducers,
  pluginSchema,
  pluginListSchema,
  pluginDetailSchema,
  pluginCreateSchema,
  pluginBindingSchema,
  pluginBindingCreateSchema,
  workflowPerformanceSchema,
  pluginPerformanceSchema,
  workflowAttemptDetailSchema,
  type WorkflowTrackingWrite,
  type AttemptNamespaceCreate,
  type PluginCreate,
  type PluginBindingCreate,
  type WorkflowPerformanceQuery,
  type PerformanceWindowQuery,
} from '@agentrail/contracts';
import type { Api } from '../client';
const base = (workspaceId: string) =>
  `/v1/workspaces/${encodeURIComponent(workspaceId)}`;
function search(fields: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined && value !== '') query.set(key, String(value));
  return query.toString();
}
export const getTracking = (
  api: Api,
  workspaceId: string,
  id: string,
  signal: AbortSignal,
) =>
  api(
    `${base(workspaceId)}/workflows/${encodeURIComponent(id)}/tracking`,
    workflowTrackingSchema,
    { signal },
  );
export const saveTracking = (
  api: Api,
  workspaceId: string,
  id: string,
  input: WorkflowTrackingWrite,
) =>
  api(
    `${base(workspaceId)}/workflows/${encodeURIComponent(id)}/tracking`,
    workflowTrackingSchema,
    { method: 'PUT', body: workflowTrackingWriteSchema.parse(input) },
  );
export const listNamespaces = (
  api: Api,
  workspaceId: string,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `${base(workspaceId)}/attempt-namespaces?${search({ cursor, limit: 50 })}`,
    attemptNamespaceListSchema,
    { signal },
  );
export const createNamespace = (
  api: Api,
  workspaceId: string,
  input: AttemptNamespaceCreate,
) =>
  api(`${base(workspaceId)}/attempt-namespaces`, attemptNamespaceSchema, {
    method: 'POST',
    body: attemptNamespaceCreateSchema.parse(input),
  });
export const listPlugins = (
  api: Api,
  workspaceId: string,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `${base(workspaceId)}/plugins?${search({ cursor, limit: 50 })}`,
    pluginListSchema,
    { signal },
  );
export const createPlugin = (
  api: Api,
  workspaceId: string,
  input: PluginCreate,
) =>
  api(`${base(workspaceId)}/plugins`, pluginSchema, {
    method: 'POST',
    body: pluginCreateSchema.parse(input),
  });
export const getPlugin = (
  api: Api,
  workspaceId: string,
  id: string,
  signal: AbortSignal,
) =>
  api(
    `${base(workspaceId)}/plugins/${encodeURIComponent(id)}`,
    pluginDetailSchema,
    { signal, headers: { [PLUGIN_MCP_SURFACE_HEADER]: 'true' } },
  );
export const bindPlugin = (
  api: Api,
  workspaceId: string,
  id: string,
  input: PluginBindingCreate,
) =>
  api(
    `${base(workspaceId)}/plugins/${encodeURIComponent(id)}/deployments`,
    pluginBindingSchema,
    { method: 'POST', body: pluginBindingCreateSchema.parse(input) },
  );
export const workflowPerformance = (
  api: Api,
  workspaceId: string,
  id: string,
  query: WorkflowPerformanceQuery,
  signal: AbortSignal,
) =>
  api(
    `${base(workspaceId)}/workflows/${encodeURIComponent(id)}/performance?${search(query)}`,
    workflowPerformanceSchema,
    { signal },
  );
export const pluginPerformance = (
  api: Api,
  workspaceId: string,
  id: string,
  query: PerformanceWindowQuery,
  signal: AbortSignal,
) =>
  api(
    `${base(workspaceId)}/plugins/${encodeURIComponent(id)}/performance?${search(query)}`,
    pluginPerformanceSchema,
    { signal },
  );
export const attemptEvidence = (
  api: Api,
  workspaceId: string,
  id: string,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `${base(workspaceId)}/workflow-attempts/${encodeURIComponent(id)}?${search({ cursor, limit: 50 })}`,
    workflowAttemptDetailSchema,
    { signal },
  );
export const authorizeProducers = (
  api: Api,
  workspaceId: string,
  namespaceId: string,
  input: AttemptNamespaceProducers,
) =>
  api(
    `${base(workspaceId)}/attempt-namespaces/${encodeURIComponent(namespaceId)}/producers`,
    attemptNamespaceSchema,
    { method: 'POST', body: attemptNamespaceProducersSchema.parse(input) },
  );
