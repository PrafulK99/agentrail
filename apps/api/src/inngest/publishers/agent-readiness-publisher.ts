import type { Inngest } from 'inngest';

import type { CaptureReportedPublisher } from '../../modules/brand-vaults/index.js';

import type {
  PublicScanEndedPublisher,
  ScoringPublisher,
} from '../../modules/agent-readiness/index.js';

/**
 * The report route sends this after its transaction commits; a send that
 * fails ends the scan failed in the caller rather than being swallowed.
 */
export function createReadinessScoringPublisher(
  inngest: Pick<Inngest, 'send'>,
): ScoringPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}

/**
 * Sent after the transaction that ended a public scan commits; a send that
 * fails reaches the caller rather than being swallowed.
 */
export function createPublicScanEndedPublisher(
  inngest: Pick<Inngest, 'send'>,
): PublicScanEndedPublisher {
  return {
    async publish(events) {
      await inngest.send([...events]);
    },
  };
}

/**
 * The capture report route sends this after its transaction commits; a send
 * that fails reaches the worker, whose repeated report is `replayed`.
 */
export function createCaptureReportedPublisher(
  inngest: Pick<Inngest, 'send'>,
): CaptureReportedPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}
