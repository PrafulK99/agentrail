import { describe, expect, it } from 'vitest';

import { formatUsd } from '../src/index.js';

describe('formatUsd', () => {
  it('writes a run cost to the cent, as the spend cards do', () => {
    // Prod run 01a1e8a2-4ea3-7b4c-a934-edc49f0472c6 recorded 0.4499976,
    // which the chat printed raw.
    expect(formatUsd('0.4499976')).toBe('$0.45');
    expect(formatUsd(0.3063)).toBe('$0.31');
    expect(formatUsd(1234.5)).toBe('$1,234.50');
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('keeps a cost under a cent from reading as nothing', () => {
    expect(formatUsd('0.00268990')).toBe('$0.0027');
  });
});
