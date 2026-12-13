import { describe, expect, it } from 'vitest';

import { maskPlace } from '../../src/domain/place-masking.js';

describe('a place as every reader compares it', () => {
  // Fails if someone compares places as run again (every run then "touches"
  // its own place at the first request carrying an id), or drops the host,
  // so `GET /` on the docs and on the website read as one place.
  it.each([
    [
      'GET api.northwind.example/v1/pools/po_31x',
      'GET api.northwind.example/v1/pools/<id>',
    ],
    [
      'GET api.agentrail.co/v1/leaderboard/scans/01a1c5c2-81e3-78ac-91ae-9ff0b16bbd32',
      'GET api.agentrail.co/v1/leaderboard/scans/<id>',
    ],
    [
      'GET docs.northwind.example/introduction/quickstart?ref=nav#install',
      'GET docs.northwind.example/introduction/quickstart',
    ],
    ['nw testbox run 4821', 'nw testbox run <id>'],
    ['npm @nw/cli', 'npm @nw/cli'],
    ['create_pool', 'create_pool'],
  ])('%s → %s', (place, masked) => {
    expect(maskPlace(place)).toBe(masked);
  });
});
