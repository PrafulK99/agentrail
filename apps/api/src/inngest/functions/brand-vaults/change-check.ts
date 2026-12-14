import type { Inngest } from 'inngest';

import type { ResearchService } from '../../../modules/brand-vaults/research/research-service.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';
import { WORKSPACES_PER_PAGE, createVaultedWorkspacesCron } from './refresh.js';

/** The daily change check's clock, which its Sentry monitor shares. */
export const BRAND_VAULT_CHANGE_CHECK: ScheduledJob = {
  monitor: 'brand-vault-change-check',
  crontab: '0 5 * * *',
};

/**
 * Daily: a small `change` run for every workspace with a published version. Most end early: the run reads the change files and goes on only
 * when a hash moved.
 */
export function createBrandVaultChangeCheckFunction(
  inngest: Inngest,
  research: ResearchService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
  pageSize = WORKSPACES_PER_PAGE,
) {
  return createVaultedWorkspacesCron(inngest, {
    id: 'brand-vault-change-check',
    job: BRAND_VAULT_CHANGE_CHECK,
    trigger: 'change',
    research,
    telemetry,
    pageSize,
  });
}
