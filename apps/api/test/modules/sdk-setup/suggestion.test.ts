import { describe, expect, it } from 'vitest';

import { suggestionOf } from '../../../src/modules/sdk-setup/domain/suggestion.js';

/**
 * Which repositories the list ticks first, and why: GitHub's own guess at
 * a repository's language, from the listing already read.
 */

const NOW = new Date('2026-11-29T12:00:00.000Z');

describe('a suggested repository', () => {
  // Fails if someone suggests a repository in a language no SDK covers, or
  // with none, drops a language an SDK covers, or loses the reason's age.
  it.each([
    ['TypeScript', '2026-11-26T09:00:00Z', 'TypeScript, pushed 3 days ago'],
    ['JavaScript', '2026-11-28T11:00:00Z', 'JavaScript, pushed 1 day ago'],
    ['Go', '2026-11-29T08:00:00Z', 'Go, pushed today'],
    ['Python', null, 'Python'],
    ['Rust', '2026-11-29T08:00:00Z', null],
    [null, '2026-11-29T08:00:00Z', null],
  ])('in %s, pushed at %s', (language, pushedAt, reason) => {
    expect(suggestionOf({ language, pushedAt }, NOW)).toBe(reason);
  });
});
