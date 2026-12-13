import { describe, expect, it } from 'vitest';
import { containing } from '../../src/domain/containing.js';

describe('containing', () => {
  // Fails if a search for a literal percent matches every row.
  it('keeps percent and underscore literal', () => {
    expect(containing('100%_done')).toBe('%100\\%\\_done%');
  });

  it('keeps a backslash literal so the escapes themselves match', () => {
    expect(containing('a\\b')).toBe('%a\\\\b%');
  });
});
