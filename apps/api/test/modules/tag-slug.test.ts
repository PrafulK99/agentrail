import { tagSlug } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { WORKSPACE_TAG_VOCABULARY } from '../../src/modules/tags/vocabulary.js';

describe('tagSlug', () => {
  it('turns a display name into the stored identifier', () => {
    expect(tagSlug('Stage: Migration')).toBe('stage_migration');
    expect(tagSlug('  Intent: Research  ')).toBe('intent_research');
  });

  it('derives every seeded slug from its seeded name', () => {
    for (const seeded of WORKSPACE_TAG_VOCABULARY) {
      expect(tagSlug(seeded.name)).toBe(seeded.slug);
    }
  });

  it('refuses a name that does not start with a letter from A to Z', () => {
    expect(tagSlug('123')).toBeUndefined();
    expect(tagSlug('2FA flows')).toBeUndefined();
    expect(tagSlug('---')).toBeUndefined();
    expect(tagSlug('日本語')).toBeUndefined();
  });
});
