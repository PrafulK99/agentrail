import type { ExecutionQuota } from '@agentrail/contracts';

import type { ExecutionQuotaPort } from '../../src/ports/execution-quota.js';
import { unlimitedExecutionQuota } from '../../src/modules/simulations/execution-quota.js';

// Count real runs through the production port and let each fixture supply
// its own policy, including changes between two launches.
export function organizationLimitQuota(
  limit: (orgId: string) => number | null,
): ExecutionQuotaPort {
  return {
    async read(executor, orgId, at) {
      const quota = await unlimitedExecutionQuota.read(executor, orgId, at);
      return capped(quota, limit(orgId));
    },
    async readMany(executor, orgIds, at) {
      const counted = await unlimitedExecutionQuota.readMany(
        executor,
        orgIds,
        at,
      );
      return new Map(
        [...counted].map(([id, quota]) => [id, capped(quota, limit(id))]),
      );
    },
  };
}

function capped(quota: ExecutionQuota, limit: number | null): ExecutionQuota {
  return {
    ...quota,
    limit,
    remaining: limit === null ? null : Math.max(0, limit - quota.used),
    isCapped: limit !== null && quota.used >= limit,
  };
}
