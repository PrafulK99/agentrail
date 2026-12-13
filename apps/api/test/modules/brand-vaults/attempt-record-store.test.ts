import { describe, expect, it } from 'vitest';

import { isRecordName } from '../../../src/modules/brand-vaults/attempts/attempt-record-store.js';

describe('isRecordName', () => {
  // Fails if someone drops browser/video-started.txt from FIXED_NAMES:
  // argus-browser writes it on every browser attempt, so rejecting it causes
  // HTTP 400 and marks recordParts.browser incomplete.
  it('accepts every fixed browser recording file including video-started.txt', () => {
    expect(isRecordName('browser/video.mp4')).toBe(true);
    expect(isRecordName('browser/video-started.txt')).toBe(true);
    expect(isRecordName('browser/pages.jsonl')).toBe(true);
    expect(isRecordName('browser/cdp-commands.jsonl')).toBe(true);
    expect(isRecordName('browser/address.txt')).toBe(true);
    expect(isRecordName('browser/recording-errors.log')).toBe(true);
    expect(isRecordName('browser/screenshots/1.png')).toBe(true);
    expect(isRecordName('browser/other.txt')).toBe(false);
  });
});
