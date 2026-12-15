import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
type Scope = { readonly orgId: string; readonly workspaceId: string };
import type { ResearchService } from '../../../modules/brand-vaults/research/research-service.js';
import {
  RESEARCH_REQUESTED,
  type ResearchRequested,
} from '../../../modules/brand-vaults/version-events.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** Workspaces read and sent per step, so no step's saved result grows with them. */
export const WORKSPACES_PER_PAGE = 500;

/** The weekly refresh's clock, which its Sentry monitor shares. */
export const BRAND_VAULT_REFRESH: ScheduledJob = {
  monitor: 'brand-vault-refresh',
  crontab: '0 6 * * 1',
};

/**
 * A cron that sends one research request per workspace with a published
 * version, a page at a time: each page read in one step and sent with one
 * `step.sendEvent`. The read across tenants is the refreshes' named
 * exception (agentrail/packages/db/AGENTS.md); each request carries both ids. It checks
 * in with its Sentry monitor from inside its last step.
 */
export function createVaultedWorkspacesCron(
  inngest: Inngest,
  input: {
    readonly id: 'brand-vault-refresh' | 'brand-vault-change-check';
    readonly job: ScheduledJob;
    readonly trigger: 'weekly' | 'change';
    readonly research: ResearchService;
    readonly telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>;
    readonly pageSize: number;
  },
) {
  const { research, telemetry, pageSize } = input;
  return inngest.createFunction(
    {
      id: input.id,
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: input.job.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(input.job),
      );
      let after: string | null = null;
      let workspaces = 0;
      for (let index = 0; ; index += 1) {
        const page = { after, limit: pageSize };
        // Sequential: each page starts after the last workspace of the one before.
        // eslint-disable-next-line no-await-in-loop
        const scopes: Scope[] = await step.run(
          `find-workspaces-${String(index)}`,
          () =>
            withDatabaseErrorTranslation(() =>
              research.workspacesWithVersion(page),
            ),
        );
        if (scopes.length > 0)
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `request-research-${String(index)}`,
            scopes.map((scope) => {
              const data: ResearchRequested = {
                schemaVersion: 1,
                ...scope,
                trigger: input.trigger,
              };
              return { name: RESEARCH_REQUESTED, data };
            }),
          );
        workspaces += scopes.length;
        const last = scopes.at(-1);
        if (scopes.length < pageSize || last === undefined) break;
        after = last.workspaceId;
      }
      await step.run('check-in', () => {
        telemetry.checkIn(input.job, checkInId);
      });
      return { workspaces };
    },
  );
}

/** Weekly: a full research run for every workspace with a published version. */
export function createBrandVaultRefreshFunction(
  inngest: Inngest,
  research: ResearchService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
  pageSize = WORKSPACES_PER_PAGE,
) {
  return createVaultedWorkspacesCron(inngest, {
    id: 'brand-vault-refresh',
    job: BRAND_VAULT_REFRESH,
    trigger: 'weekly',
    research,
    telemetry,
    pageSize,
  });
}
