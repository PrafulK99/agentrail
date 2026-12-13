import type { DatabaseRuntime } from '@agentrail/db';

import { deleteEndedRecords } from './record-repository.js';

/** Rows per delete: bounded, so one statement never holds many locks. */
const BATCH = 5_000;

export interface SignInCleanupService {
  /** Deletes every record that has ended; how many. */
  deleteEnded(): Promise<number>;
}

/**
 * The sign-in server's records each end by time (database design §2.3), and
 * nothing removes one when it ends: without this, the table holds every code,
 * token and sign-in ever issued.
 */
export function createSignInCleanupService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly now?: () => Date;
}): SignInCleanupService {
  const now = deps.now ?? (() => new Date());
  return {
    async deleteEnded() {
      const at = now();
      let total = 0;
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- one batch at a time, so one delete never holds many locks
        const deleted = await deleteEndedRecords(deps.database, {
          now: at,
          limit: BATCH,
        });
        total += deleted;
        if (deleted < BATCH) return total;
      }
    },
  };
}
