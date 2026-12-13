import type { Inngest } from 'inngest';

import {
  ORGANIZATION_RUNS_STOPPED,
  type BrandVaultRunCanceller,
} from '../../modules/auth-sync-operations/index.js';
import type { ResearchRequestedPublisher } from '../../modules/brand-vaults/index.js';
import { RESEARCH_ENDED } from '../../modules/brand-vaults/version-events.js';
import type { ProbeReportedPublisher } from '../../modules/simulations/index.js';
import {
  reportException,
  type Telemetry,
} from '../../observability/reporter.js';

/**
 * The Brand Vault page's research requests, sent after the route's
 * transaction commits.
 */
export function createResearchRequestedPublisher(
  inngest: Pick<Inngest, 'send'>,
): ResearchRequestedPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}

/**
 * An install probe's report, sent after its transaction commits. A send that fails costs the waiting research only its timeout: it
 * reads the probe's row after every wait.
 */
export function createProbeReportedPublisher(
  inngest: Pick<Inngest, 'send'>,
): ProbeReportedPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}

/**
 * Sends Inngest cancellation events after support stops an organization's
 * runs (or suspends / soft-deletes it). Best-effort after the DB transaction
 * commits: every long-running loop also checks org liveness on its next step.
 */
export function createBrandVaultRunCanceller(
  inngest: Inngest,
  telemetry: Telemetry,
): BrandVaultRunCanceller {
  return async ({ orgId, researchRuns }) => {
    try {
      await inngest.send([
        {
          name: ORGANIZATION_RUNS_STOPPED,
          data: { schemaVersion: 1, orgId },
        },
        ...researchRuns.map((run) => ({
          name: RESEARCH_ENDED,
          data: {
            schemaVersion: 1,
            orgId: run.orgId,
            workspaceId: run.workspaceId,
            runId: run.runId,
          },
        })),
      ]);
    } catch (err) {
      inngest.logger.error(
        { err, orgId },
        'Could not send organization run cancellation events',
      );
      reportException(telemetry, err);
    }
  };
}
