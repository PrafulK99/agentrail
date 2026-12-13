import { describe, expect, it } from 'vitest';

import { chooseFrameBatches } from '../../src/modules/journey-linking/frames.js';

/**
 * Which stored batches of frames a run reads: each page view's earliest,
 * whole batches, up to the cap, and as many again from each WebMCP tool
 * call on its tab, decided from the batches' facts before any frame is
 * read.
 */

const batch = (
  id: string,
  page: string,
  frames: number,
  firstMs: number,
  lastMs = firstMs + 1_000,
) => ({
  batch_id: id,
  page_event_id: page,
  frame_count: frames,
  first_ms: firstMs,
  last_ms: lastMs,
});

describe('the batches a run reads', () => {
  // Fails if someone reads every batch regardless of the cap (a page a
  // person kept open all afternoon would fill the linking worker's heap
  // again), orders batches by their ids (a script mints them in no order,
  // so a page's last minutes would be judged before its first), or lets
  // one page view's cap count against another's.
  it('takes each page view’s earliest batches, by when they began, up to the cap', () => {
    const chosen = chooseFrameBatches(
      [
        // p1's batches, their ids in the reverse of their order in time.
        batch('a', 'p1', 300, 15_000),
        batch('b', 'p1', 400, 7_000),
        batch('c', 'p1', 400, 0),
        // p2's one batch, which fits on its own.
        batch('d', 'p2', 700, 2_000),
      ],
      800,
    );

    expect(chosen).toEqual({ batchIds: ['c', 'b', 'd'], frames: 1_500 });
  });

  // Fails if someone leaves a page view's allowance spent past a tool call
  // on its tab: an agent that took a person's page over after the cap would
  // be judged on nothing, and the handoff the feature is for would not show.
  // Fails too if a batch skipped before the call is taken after it.
  it('renews the allowance at a WebMCP tool call on the page’s tab, from the batch that reaches it', () => {
    const chosen = chooseFrameBatches(
      [
        batch('a', 'p1', 500, 0),
        // Past the cap before the call: left unread, as is the smaller
        // batch after it that would fit on its own.
        batch('b', 'p1', 500, 1_000),
        batch('c', 'p1', 200, 2_500, 2_900),
        // Reaches the call at 3,500 ms: the allowance is renewed for it.
        batch('d', 'p1', 300, 3_000, 3_500),
        batch('e', 'p1', 500, 4_000),
      ],
      800,
      new Map([['p1', { times: [3_500], from: 0 }]]),
    );

    expect(chosen).toEqual({ batchIds: ['a', 'd', 'e'], frames: 1_300 });
  });
});
