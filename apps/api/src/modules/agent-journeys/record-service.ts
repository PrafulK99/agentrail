import type { BlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';

import type { JourneySandboxes } from '../../ports/journey-sandbox.js';
import type { JourneyRecord } from './journey-record.js';
import { readJourney } from './journey-reading.js';
import { storeReport } from './record-store.js';
import { endJourney, findJourneyState } from './repository.js';

/** Our own sentence for a recorder whose agent could not be started at all. */
const AGENT_NOT_STARTED = 'Claude Code could not be started in the sandbox.';

/**
 * The recorder could not start Claude Code in the sandbox (`spawn claude
 * ENOENT`: Vercel's image changed, say). Only a person can fix it, so the
 * route reports it; the message is the recorder's own words.
 */
export class JourneyAgentNotStartedError extends Error {
  override readonly name = 'JourneyAgentNotStartedError';
}

type ReportOutcome =
  /** The journey ended already: no report is taken. */
  | { readonly kind: 'ended' }
  | {
      readonly kind: 'stored';
      /** When its agent could not be started. */
      readonly agentError?: JourneyAgentNotStartedError;
    };

/** What a journey's sandbox reports, taken while the journey runs. */
export interface JourneyRecordService {
  /** The caller's journey token was checked by the route. */
  report(input: {
    readonly journeyId: string;
    readonly record: JourneyRecord;
  }): Promise<ReportOutcome>;
}

export function createJourneyRecordService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly store: BlobStore;
  readonly sandboxes: JourneySandboxes;
  readonly now?: () => Date;
}): JourneyRecordService {
  const now = deps.now ?? (() => new Date());
  return {
    async report({ journeyId, record }) {
      const journey = await findJourneyState(deps.database, journeyId);
      // A valid token names a journey this API started, and journeys are
      // never deleted: only its state refuses a report.
      if (journey?.state !== 'running') return { kind: 'ended' };

      // Serialized as parsed, so one request that arrives twice is the same
      // bytes, which storage takes as the same file.
      await storeReport(deps.store, journeyId, {
        number: record.report,
        body: Buffer.from(JSON.stringify(record)),
      });
      if (record.ended === undefined) return { kind: 'stored' };

      const reading = readJourney(record, journey.domain);
      const agentError =
        record.ended.error === null
          ? undefined
          : new JourneyAgentNotStartedError(record.ended.error);
      await endJourney(deps.database, {
        journeyId,
        ending:
          agentError !== undefined
            ? 'failed'
            : reading.ended?.answered === true
              ? 'answered'
              : 'not_answered',
        cause: agentError !== undefined ? AGENT_NOT_STARTED : null,
        agentVersion: reading.agentVersion,
        costUsd: reading.ended?.costUsd ?? null,
        now: now(),
      });
      // Outside any transaction: the sandbox's work is done.
      await deps.sandboxes.stop(journeyId);
      return agentError !== undefined
        ? { kind: 'stored', agentError }
        : { kind: 'stored' };
    },
  };
}
