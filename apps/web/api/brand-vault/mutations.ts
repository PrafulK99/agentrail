'use client';
import type {
  BrandVaultCompetitorCreateRequest,
  BrandVaultFactCreateRequest,
  BrandVaultFactEditRequest,
} from '@agentrail/contracts';
import { canonicalUuidSchema } from '@agentrail/contracts';
import { useMutationState } from '@tanstack/react-query';
import { z } from 'zod';
import { isUnconfirmedWrite } from '../errors';
import type { WorkspaceKeyScope } from '../workspace-scope';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { vaultKeys } from './keys';
import {
  addCompetitor,
  addFact,
  changeCompetitorDomain,
  deleteFact,
  editFact,
  requestResearch,
} from './requests';
export function useAddCompetitor() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: BrandVaultCompetitorCreateRequest) =>
      addCompetitor(api, scope.workspaceId, input),
    [vaultKeys.all(scope)],
    vaultKeys.writes(scope),
  );
}
export function useAddVaultFact() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: BrandVaultFactCreateRequest) =>
      addFact(api, scope.workspaceId, input),
    [vaultKeys.all(scope)],
    vaultKeys.writes(scope),
  );
}
export function useEditVaultFact() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ factId, input }: { factId: string; input: BrandVaultFactEditRequest }) =>
      editFact(api, scope.workspaceId, factId, input),
    [vaultKeys.all(scope)],
    vaultKeys.writes(scope),
  );
}
export function useChangeCompetitorDomain() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ entityId, domain }: { entityId: string; domain: string }) =>
      changeCompetitorDomain(api, scope.workspaceId, entityId, { domain }),
    [vaultKeys.all(scope)],
    vaultKeys.writes(scope),
  );
}
export function useDeleteVaultFact() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (factId: string) => deleteFact(api, scope.workspaceId, factId),
    [vaultKeys.all(scope)],
    vaultKeys.writes(scope),
  );
}
const researchRequestBaselineSchema = z.strictObject({
  baselineRunId: canonicalUuidSchema.nullable(),
});
export type ResearchRequestBaseline = z.infer<
  typeof researchRequestBaselineSchema
>;
export function useRequestVaultResearch() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite<
    ResearchRequestBaseline,
    Awaited<ReturnType<typeof requestResearch>>
  >(
    () => requestResearch(api, scope.workspaceId),
    [vaultKeys.all(scope)],
    vaultKeys.researchRequests(scope),
  );
}
// Successful publication and the run's insertion are different events. Keep
// the read baseline with the confirmed request even when its page unmounts.
export function useLatestVaultResearchRequest(scope: WorkspaceKeyScope) {
  const requests = useMutationState({
    filters: {
      mutationKey: vaultKeys.researchRequests(scope),
      status: 'success',
    },
    select: (mutation) =>
      researchRequestBaselineSchema.parse(mutation.state.variables),
  });
  return requests.at(-1);
}
// A lost response can mean the change committed. Retain that outcome across
// dialogs and route changes; read again rather than offer a blind write retry.
export function useVaultWriteState() {
  const { scope } = useWorkspaceScope();
  const writes = useMutationState({
    filters: { mutationKey: vaultKeys.writes(scope) },
    select: (mutation) => ({
      status: mutation.state.status,
      error: mutation.state.error,
    }),
  });
  const uncertain = writes.find(
    (write) => write.status === 'error' && isUnconfirmedWrite(write.error),
  );
  const latest = writes.at(-1);
  const error =
    uncertain?.error ?? (latest?.status === 'error' ? latest.error : undefined);
  return {
    error,
    uncertain: uncertain !== undefined,
    pending: writes.some((write) => write.status === 'pending'),
  };
}
