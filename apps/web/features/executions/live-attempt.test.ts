import { describe, expect, it } from 'vitest';
import { isLiveAttempt } from './live-attempt';

describe('whether the attempt shown is read as it goes', () => {
  it.each([
    {
      rule: 'a run nobody claimed yet',
      state: 'queued',
      attempt: null,
      shown: undefined,
      expected: true,
    },
    {
      rule: 'the run’s own attempt while it runs',
      state: 'running',
      attempt: 2,
      shown: 2,
      expected: true,
    },
    {
      rule: 'an earlier attempt chosen while a retry runs',
      state: 'running',
      attempt: 2,
      shown: 1,
      expected: false,
    },
    {
      rule: 'an attempt that ended, its run back in the queue for a retry',
      state: 'queued',
      attempt: 1,
      shown: 1,
      expected: false,
    },
    {
      rule: 'an ended run',
      state: 'ended',
      attempt: 1,
      shown: 1,
      expected: false,
    },
  ] as const)('$rule: $expected', ({ state, attempt, shown, expected }) => {
    expect(isLiveAttempt({ state, attempt }, shown)).toBe(expected);
  });
});
