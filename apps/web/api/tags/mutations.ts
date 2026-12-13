'use client';

import type { TagCreateRequest, TagUpdateRequest } from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { tagKeys } from './keys';
import { createTag, deleteTag, updateTag } from './requests';

export function useCreateTagMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: TagCreateRequest) => createTag(api, scope.workspaceId, input),
    [tagKeys.all(scope)],
  );
}

export function useUpdateTagMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ tagId, input }: { tagId: string; input: TagUpdateRequest }) =>
      updateTag(api, scope.workspaceId, tagId, input),
    [tagKeys.all(scope)],
  );
}

export function useDeleteTagMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (tagId: string) => deleteTag(api, scope.workspaceId, tagId),
    [tagKeys.all(scope)],
  );
}
