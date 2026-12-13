import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import type { FrameHandoffs } from '../../ports/linking-engine.js';

/**
 * Which stored frames a run reads. The browser script records every mouse
 * move, so one page view a person keeps open all afternoon holds hundreds
 * of thousands of frames, and a run reads them into the API's heap and then
 * its linking worker's (`LINK_LIMITS`): the run bounds what it reads before
 * it reads anything, from the batches' facts alone.
 */

/** What is known of a stored batch before its frames are read. */
export interface FrameBatchFacts {
  readonly batch_id: string;
  readonly page_event_id: string;
  readonly frame_count: number;
  /** When its first and last frames happened, on the page's clock. */
  readonly first_ms: number;
  readonly last_ms: number;
}

/** One tab's sorted call times, shared by its pages without copying suffixes. */
export type { FrameHandoffs } from '../../ports/linking-engine.js';

/** First call after a batch's end, without walking all the calls it spans. */
function afterTime(
  times: readonly number[],
  from: number,
  end: number,
): number {
  let low = from;
  let high = times.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const time = times[middle];
    if (time === undefined)
      throw new InvariantViolationError('A browser handoff time is missing.');
    if (time <= end) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The batches a run reads of these page views: each page view's earliest,
 * by when they began, as many whole batches as hold at most
 * `framesPerPageView` frames of it, and as many again from each WebMCP tool
 * call on its tab (`cuts`, by the page view: the call's time on the same
 * clock), since who drove the page may change there and the call's own
 * step says who drove what followed it. A page view is judged on how it
 * was first used, and on how it was first used after each handoff; what
 * it recorded in between past the allowance is left unread. The batch ids
 * a script mints say nothing of order, so the facts decide it.
 */
export function chooseFrameBatches(
  batches: readonly FrameBatchFacts[],
  framesPerPageView: number,
  cuts: ReadonlyMap<string, FrameHandoffs> = new Map(),
): { readonly batchIds: string[]; readonly frames: number } {
  const byPage = new Map<string, FrameBatchFacts[]>();
  for (const batch of batches) {
    const held = byPage.get(batch.page_event_id) ?? [];
    held.push(batch);
    byPage.set(batch.page_event_id, held);
  }
  const batchIds: string[] = [];
  let frames = 0;
  for (const [page, held] of byPage) {
    held.sort(
      (a, b) => a.first_ms - b.first_ms || a.batch_id.localeCompare(b.batch_id),
    );
    const handoffs = cuts.get(page);
    const renewals = handoffs?.times ?? [];
    let next = handoffs?.from ?? 0;
    let taken = 0;
    let full = false;
    for (const batch of held) {
      // A batch that reaches a tool call renews the allowance, whole.
      const after = afterTime(renewals, next, batch.last_ms);
      if (after > next) {
        next = after;
        taken = 0;
        full = false;
      }
      if (full || taken + batch.frame_count > framesPerPageView) {
        full = true;
        continue;
      }
      taken += batch.frame_count;
      frames += batch.frame_count;
      batchIds.push(batch.batch_id);
    }
  }
  return { batchIds, frames };
}
