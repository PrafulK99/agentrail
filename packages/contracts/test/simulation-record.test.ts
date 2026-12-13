import { describe, expect, it } from 'vitest';

import { recordPartsSchema } from '../src/index.js';

/**
 * The runner's report of which parts of a record were stored. Judging marks
 * a run incomplete from these, and the customer reads an incomplete part's
 * note, so a part must never arrive without its sentence or go missing.
 */

// The report's parts from runtime LLD section 16 (a labelled example).
const complete = {
  stream: { state: 'complete' },
  stderr: { state: 'complete' },
  session: { state: 'complete' },
  workspace: { state: 'complete' },
  diff: { state: 'complete' },
  network: { state: 'complete' },
  setup: { state: 'complete' },
  state_read: { state: 'complete' },
  browser: { state: 'not_applicable' },
};

describe('record parts', () => {
  it.each([
    {
      name: 'an incomplete part with no note',
      parts: { ...complete, network: { state: 'incomplete' } },
    },
    {
      name: 'an incomplete part with an empty note',
      parts: { ...complete, network: { state: 'incomplete', note: '' } },
    },
    {
      name: 'a report missing a part',
      parts: Object.fromEntries(
        Object.entries(complete).filter(([part]) => part !== 'browser'),
      ),
    },
    {
      name: 'the simulated user part, which only the API writes',
      parts: { ...complete, simulated_user: { state: 'complete' } },
    },
  ])('refuses $name', ({ parts }) => {
    expect(recordPartsSchema.safeParse(parts).success).toBe(false);
  });

  it('accepts every part with its state', () => {
    const parts = {
      ...complete,
      stderr: {
        state: 'incomplete',
        note: 'The error output could not be stored.',
      },
    };
    expect(recordPartsSchema.parse(parts)).toEqual(parts);
  });
});
