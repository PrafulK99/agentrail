import { isGettingStartedKey } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { personJobKey } from '../../../src/modules/workflows/management-service.js';

describe('personJobKey', () => {
  // Fails if long keys exceed 255 characters, drop the distinguishing hash,
  // split a UTF-16 surrogate pair, or produce a double hyphen at the cut.
  it('bounds long keys to 255 characters with a readable prefix and 24-hex suffix', () => {
    const base = 'Export the bounced emails and their delivery details '.repeat(
      8,
    );
    const first = personJobKey('mailer', `${base}current quarter`);
    const second = personJobKey('mailer', `${base}previous quarter`);

    expect(first.length).toBeLessThanOrEqual(255);
    expect(second.length).toBeLessThanOrEqual(255);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^mailer\/export-.*-[0-9a-f]{24}$/);
    expect(first).not.toMatch(/--[0-9a-f]{24}$/);

    // Non-BMP Unicode letters (2 UTF-16 units each) must never leave an unpaired surrogate.
    const surrogateBoundary = personJobKey(
      'mailer',
      `${'a'.repeat(222)}\u{1D400}${'b'.repeat(40)}`,
    );
    expect(surrogateBoundary.length).toBeLessThanOrEqual(255);
    expect(surrogateBoundary.isWellFormed()).toBe(true);
    expect(surrogateBoundary).toMatch(/^mailer\/a+-[0-9a-f]{24}$/);
  });

  // Fails if truncating a long key whose slug starts with "getting-startedx"
  // lands on "getting-started" and appends "-<hash>", turning an ordinary job
  // into a Getting started sign-up key.
  it('never produces a Getting started key after shortening', () => {
    const longLine = 'p'.repeat(214);
    const key = personJobKey(
      longLine,
      `getting startedx ${'details '.repeat(12)}`,
    );

    expect(key.length).toBeLessThanOrEqual(255);
    expect(isGettingStartedKey(key)).toBe(false);
    expect(key).toMatch(/^p+\/job-getting-sta-[0-9a-f]{24}$/);
  });

  // Fails if a very long product key loses its "/" separator or produces "/-<hash>".
  it('keeps the line/job separator for very long product keys', () => {
    for (const length of [229, 230, 240]) {
      const productKey = 'p'.repeat(length);
      const a = personJobKey(productKey, 'export the list of bounced emails');
      const b = personJobKey(productKey, 'delete the list of bounced emails');

      expect(a.length).toBeLessThanOrEqual(255);
      expect(b.length).toBeLessThanOrEqual(255);
      expect(a).not.toBe(b);
      expect(a).toMatch(/^p+\/[0-9a-f]{24}$/);
      expect(isGettingStartedKey(a)).toBe(false);
    }
  });

  // Fails if punctuation- or emoji-only jobs collapse to "<line>/" and collide.
  it('assigns distinct deterministic keys to punctuation-only jobs', () => {
    const bangs = personJobKey('mailer', '!!!');
    const bangsTrimmed = personJobKey('mailer', '  !!!  ');
    const questions = personJobKey('mailer', '???');

    expect(bangs).toBe(bangsTrimmed);
    expect(bangs).not.toBe(questions);
    expect(bangs).toMatch(/^mailer\/job-[0-9a-f]{24}$/);
    expect(isGettingStartedKey(bangs)).toBe(false);
  });
});
