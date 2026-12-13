import { expect, it } from 'vitest';
import type { ReadinessCheckStatus } from '@agentrail/readiness-contracts';

import { catalogById } from '../../src/index.js';
import { CheckOutcomeError, guardOutcome } from '../../src/domain/outcome.js';

// json-ld is worth 4 points. Fails if someone lets a check report points it
// cannot have, which would raise a score silently.
it.each<[ReadinessCheckStatus, number]>([
  ['passed', 3],
  ['warning', 4],
  ['failed', 1],
  ['not_applicable', 2],
  ['couldnt_check', 1],
  ['warning', 5],
  ['warning', -1],
])('refuses %s with %d of 4 points', (status, earned) => {
  const entry = catalogById.get('json-ld');
  if (!entry) throw new Error('no json-ld');
  expect(() =>
    guardOutcome(entry, {
      status,
      earned,
      reasonCode: 'test',
      details: {},
      findings: [],
    }),
  ).toThrow(CheckOutcomeError);
});
