'use client';

import { executionQuotaSchema } from '@agentrail/contracts';
import { useQuery } from '@tanstack/react-query';

import { useWorkspaceScope } from '../workspace-scope';
import { executionQuotaKeys } from './keys';

// The organization's runs this month against its monthly limit. Any active
// member may read it.
export function useExecutionQuota() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: executionQuotaKeys.all(scope),
    enabled,
    queryFn: ({ signal }) =>
      api('/v1/execution-quota', executionQuotaSchema, { signal }),
  });
}
