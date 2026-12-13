'use client';

import { useQuery } from '@tanstack/react-query';
import { useWorkspaceScope } from '../workspace-scope';
import { setupKeys } from './keys';
import { isSetupRunning } from './progress';
import { getSetupProgress } from './requests';

const SETUP_POLL_MS = 5_000;

export function useSetupProgress() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: setupKeys.progress(scope),
    enabled,
    queryFn: ({ signal }) => getSetupProgress(api, scope.workspaceId, signal),
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) =>
      isSetupRunning(query.state.data) ? SETUP_POLL_MS : false,
  });
}
