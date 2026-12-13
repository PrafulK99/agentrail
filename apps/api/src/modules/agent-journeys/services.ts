import type { BlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';

import type { AgentJourneysConfig } from '../../plugins/config.js';
import type { JourneySandboxes } from '../../ports/journey-sandbox.js';
import type { AgentJourneyPublisher } from './events.js';
import {
  createJourneyReadService,
  type JourneyReadService,
} from './read-service.js';
import type { RecorderProgram } from './recorder-program.js';
import {
  createJourneyRecordService,
  type JourneyRecordService,
} from './record-service.js';
import {
  createJourneyRunService,
  type JourneyRunService,
} from './run-service.js';
import {
  createJourneyStartService,
  type JourneyStartService,
} from './start-service.js';

/**
 * Agent journeys on the public leaderboard: built once, where both
 * readiness and the journeys' settings are, and shared by the routes, the
 * scans' writers and the journey function.
 */
export interface AgentJourneyServices {
  readonly start: JourneyStartService;
  readonly read: JourneyReadService;
  readonly records: JourneyRecordService;
  readonly run: JourneyRunService;
  /** Checks journey tokens on the report route. */
  readonly reportSecret: string;
}

export function createAgentJourneyServices(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Readiness's evidence store: journeys are kept under `journeys/`. */
  readonly store: BlobStore;
  readonly sandboxes: JourneySandboxes;
  readonly recorder: RecorderProgram;
  readonly publisher: AgentJourneyPublisher;
  readonly settings: AgentJourneysConfig;
  /** The sandbox's own time limit. */
  readonly timeLimitMs: number;
  readonly now?: () => Date;
}): AgentJourneyServices {
  const clock = deps.now ? { now: deps.now } : {};
  return {
    start: createJourneyStartService({
      database: deps.database,
      publisher: deps.publisher,
      ...clock,
    }),
    read: createJourneyReadService({
      database: deps.database,
      store: deps.store,
    }),
    records: createJourneyRecordService({
      database: deps.database,
      store: deps.store,
      sandboxes: deps.sandboxes,
      ...clock,
    }),
    run: createJourneyRunService({
      database: deps.database,
      sandboxes: deps.sandboxes,
      recorder: deps.recorder,
      reportSecret: deps.settings.reportSecret,
      publicUrl: deps.settings.publicUrl,
      anthropicApiKey: deps.settings.anthropicApiKey,
      timeLimitMs: deps.timeLimitMs,
      ...clock,
    }),
    reportSecret: deps.settings.reportSecret,
  };
}
