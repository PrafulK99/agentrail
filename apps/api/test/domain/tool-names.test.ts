import { describe, expect, it } from 'vitest';

import {
  TOOL_NAME_LIMIT,
  storedToolName,
} from '../../src/domain/tool-names.js';

describe('the name a tool call is counted under', () => {
  // Fails if a name ingest accepts but storage cannot hold reaches the
  // insert unchanged (the whole rollup batch then rolls back, every hour), or
  // if two long names that share a beginning are folded into one.
  it('fits a long name in the limit and keeps two long names apart', () => {
    const shared = 'x'.repeat(300);
    const first = storedToolName(`${shared}-first`);
    const second = storedToolName(`${shared}-second`);
    expect(Array.from(first)).toHaveLength(TOOL_NAME_LIMIT);
    expect(first).toMatch(/… \(306 characters, [0-9a-f]{12}\)$/u);
    expect(first).not.toBe(second);
  });

  // Fails if the limit is counted in UTF-16 units, so a name of characters
  // outside the Basic Multilingual Plane is cut early or split in half.
  it('counts characters as PostgreSQL does and never splits one', () => {
    const emoji = '🔧'.repeat(TOOL_NAME_LIMIT);
    expect(storedToolName(emoji)).toBe(emoji);
    const folded = storedToolName(`${emoji}🔧`);
    expect(Array.from(folded)).toHaveLength(TOOL_NAME_LIMIT);
    expect(folded.isWellFormed()).toBe(true);
  });
});
