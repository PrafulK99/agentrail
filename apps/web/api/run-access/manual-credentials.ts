'use client';
import { useQuery } from '@tanstack/react-query';
import {
  manualTestCredentialCreateRequestSchema,
  manualTestCredentialDeleteResponseSchema,
  manualTestCredentialListResponseSchema,
  manualTestCredentialSchema,
  manualTestCredentialUpdateRequestSchema,
  type ManualTestCredentialCreateRequest,
  type ManualTestCredentialUpdateRequest,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';

function manualCredentialsKey(scope: { orgId: string; workspaceId: string }) {
  return [
    'run-access',
    scope.orgId,
    scope.workspaceId,
    'manual-credentials',
  ] as const;
}

export function useManualTestCredentials(enabled = true) {
  const { api, scope, enabled: scoped } = useWorkspaceScope();
  return useQuery({
    queryKey: manualCredentialsKey(scope),
    enabled: scoped && enabled,
    queryFn: ({ signal }) =>
      api(
        `/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/test-credentials/custom`,
        manualTestCredentialListResponseSchema,
        { signal },
      ),
  });
}

export function useCreateManualTestCredential() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: ManualTestCredentialCreateRequest) =>
      api(
        `/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/test-credentials/custom`,
        manualTestCredentialSchema,
        {
          method: 'POST',
          body: manualTestCredentialCreateRequestSchema.parse(input),
        },
      ),
    [manualCredentialsKey(scope)],
  );
}

export function useUpdateManualTestCredential() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: {
      credentialId: string;
      body: ManualTestCredentialUpdateRequest;
    }) =>
      api(
        `/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/test-credentials/custom/${encodeURIComponent(input.credentialId)}`,
        manualTestCredentialSchema,
        {
          method: 'PATCH',
          body: manualTestCredentialUpdateRequestSchema.parse(input.body),
        },
      ),
    [manualCredentialsKey(scope)],
  );
}

export function useDeleteManualTestCredential() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (credentialId: string) =>
      api(
        `/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/test-credentials/custom/${encodeURIComponent(credentialId)}`,
        manualTestCredentialDeleteResponseSchema,
        { method: 'DELETE' },
      ),
    [manualCredentialsKey(scope)],
  );
}
