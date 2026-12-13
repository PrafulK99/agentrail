import { describe, expect, it } from 'vitest';

import { recordingGap } from '../src/index.js';

const at = '2026-11-14T09:00:00.000Z';

describe('what a site whose browser script alone has sent events is missing', () => {
  // Fails if someone counts a source that has sent nothing yet as recording
  // (an edge created but never deployed would silence the notice), offers
  // to add another source when one is already listed and waiting, or stops
  // counting a server or an edge that has sent events.
  it.each([
    ['only a browser source is listed', [['browser', at]], 'add'],
    [
      'the edge beside it is still waiting for its first event',
      [
        ['browser', at],
        ['edge', null],
      ],
      'finish',
    ],
    [
      'an edge has sent events',
      [
        ['browser', at],
        ['edge', at],
      ],
      null,
    ],
    [
      'a server source has sent events',
      [
        ['browser', at],
        ['node', at],
      ],
      null,
    ],
    ['nothing has sent events', [['browser', null]], null],
    ['there are no sources', [], null],
  ] as const)('when %s', (_case, sources, expected) => {
    expect(
      recordingGap(sources.map(([kind, lastSeenAt]) => ({ kind, lastSeenAt }))),
    ).toBe(expected);
  });
});
