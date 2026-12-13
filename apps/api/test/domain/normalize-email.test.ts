import { describe, expect, it } from 'vitest';

import { normalizeEmail } from '../../src/domain/normalize-email.js';

describe('normalizeEmail', () => {
  it.each([
    ['  Person+Product@Example.COM  ', 'person+product@example.com'],
    ['First.Last+tag@example.com', 'first.last+tag@example.com'],
  ])('normalizes %s without rewriting provider aliases', (input, expected) => {
    expect(normalizeEmail(input)).toBe(expected);
  });
});
