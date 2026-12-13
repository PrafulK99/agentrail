import { describe, expect, it } from 'vitest';
import { readinessCopy } from '../../features/agent-readiness/copy';

describe('readinessCopy', () => {
  // Fails if counts go back to String(): the Coverage card read "of 3907
  // pages read" while the rest of the app writes 3,907.
  it('writes page counts with thousands separators', () => {
    expect(readinessCopy.ofPagesRead(3907)).toBe('of 3,907 pages read');
  });
});
