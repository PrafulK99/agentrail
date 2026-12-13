import type { DatabaseRuntime } from '@agentrail/db';

import { fillShownResult } from './public-scan-repository.js';
import type { ShownResult } from './shown-result.js';
import type { ShownResultReader } from './shown-result-reader.js';

/**
 * A scored public scan's shown result for a scan whose row has none yet --
 * scored before scoring wrote one, or scored by an older build mid-deploy:
 * read once from its `result.json` on a thread (`shown-result-reader.ts`),
 * saved to its row, and returned. The company page fills a missing one as
 * it reads it; the hourly job (`inngest/functions/agent-readiness/shown-results.ts`) fills the
 * rest, each with a fill of its own. Reads of the same scan through one fill
 * that arrive while the first is still reading share it; a failed read is not kept, so the next asks storage again.
 */
export interface ShownResultFill {
  fill(scanId: string): Promise<ShownResult>;
}

export function createShownResultFill(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly read: ShownResultReader;
}): ShownResultFill {
  const reading = new Map<string, Promise<ShownResult>>();
  return {
    fill(scanId) {
      const kept = reading.get(scanId);
      if (kept) return kept;
      const read = (async () => {
        try {
          const shown = await deps.read(scanId);
          // Another reader may have saved it first: the row keeps the
          // first, which is the same, as scoring is deterministic.
          await fillShownResult(deps.database, { scanId, shown });
          return shown;
        } finally {
          reading.delete(scanId);
        }
      })();
      reading.set(scanId, read);
      return read;
    },
  };
}
