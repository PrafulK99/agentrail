'use client';

import type {
  TopicChildrenOutcome,
  TopicCreateRequest,
  TopicUpdateRequest,
} from '@agentrail/contracts';
import { useWorkspaceScope } from '../workspace-scope';
import { useWorkspaceWrite } from '../workspace-write';
import { topicKeys } from './keys';
import { createTopic, deleteTopic, updateTopic } from './requests';

export function useCreateTopicMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    (input: TopicCreateRequest) => createTopic(api, scope.workspaceId, input),
    [topicKeys.all(scope)],
  );
}

export function useUpdateTopicMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({ topicId, input }: { topicId: string; input: TopicUpdateRequest }) =>
      updateTopic(api, scope.workspaceId, topicId, input),
    [topicKeys.all(scope)],
  );
}

export function useDeleteTopicMutation() {
  const { api, scope } = useWorkspaceScope();
  return useWorkspaceWrite(
    ({
      topicId,
      children,
    }: {
      topicId: string;
      children: TopicChildrenOutcome | undefined;
    }) =>
      deleteTopic(
        api,
        scope.workspaceId,
        topicId,
        children === undefined ? {} : { children },
      ),
    [topicKeys.all(scope)],
  );
}
