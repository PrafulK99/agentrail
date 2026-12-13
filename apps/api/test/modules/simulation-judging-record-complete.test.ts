import { recordPartSchema, type RecordParts } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { recordCompleteOf } from '../../src/modules/simulation-judging/judging-service.js';
import {
  reportedParts,
  sweptParts,
} from '../../src/modules/simulations/record-parts.js';

/** What a runner reports when every part it wrote is whole. */
const whole = Object.fromEntries(
  recordPartSchema.options.map((part) => [part, { state: 'complete' }]),
) as RecordParts;

describe('whether a judged record is complete', () => {
  // Fails if someone reads the stored parts with the runner's report schema,
  // which has no simulated-user part (every stored record has one, so the
  // facts step throws), or stops marking a swept attempt incomplete.
  it.each([
    [
      'a reported attempt with the simulated user',
      reportedParts(whole, 2),
      true,
    ],
    [
      'a reported attempt with no simulated user',
      reportedParts(whole, 0),
      true,
    ],
    // Fails if someone drops the browser part from what judging reads:
    // missing browser steps would then look like work the agent never did.
    [
      'an attempt whose browser pages were stored incomplete',
      reportedParts(
        {
          ...whole,
          browser: {
            state: 'incomplete',
            note: 'The pages file was cut short.',
          },
        },
        0,
      ),
      false,
    ],
    [
      'an attempt the sweep closed',
      sweptParts(
        {
          browserSetup: null,
          productStart: null,
          keyPlacement: null,
          startedSignedIn: false,
          content: null,
          simulatedUserFiles: 0,
        },
        'The run stopped reporting.',
      ),
      false,
    ],
  ] as const)('%s → %s', (_name, stored, complete) => {
    expect(recordCompleteOf(stored)).toBe(complete);
  });
});
