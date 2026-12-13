'use client';

import { useQuery } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { getStartedKeys } from './keys';
import { getChecklist } from './requests';

export function useGetStartedChecklist() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: getStartedKeys.checklist(scope),
    enabled,
    queryFn: ({ signal }) => getChecklist(api, scope.workspaceId, signal),
  });
}
