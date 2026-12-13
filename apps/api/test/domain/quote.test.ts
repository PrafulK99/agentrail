import { describe, expect, it } from 'vitest';

import { locateQuote } from '../../src/domain/quote.js';

describe('locateQuote', () => {
  // Buildrunner's not-named run (2026-11-08): the judge copied the datamarked
  // answer without its markers, so its quote had no spaces left.
  const lines = [
    { seq: 17, text: 'Done.' },
    {
      seq: 41,
      text: 'I committed the change as `9df42fc`, and the working tree is clean.',
    },
  ];

  it('returns the record’s own words when the model’s copy lost its spaces', () => {
    expect(
      locateQuote(
        'Icommittedthechangeas`9df42fc`,andtheworkingtreeisclean.',
        lines,
      ),
    ).toEqual({
      seq: 41,
      text: 'I committed the change as `9df42fc`, and the working tree is clean.',
    });
  });

  it('returns only the quoted span, across lines', () => {
    expect(locateQuote('Done. I committed', lines)).toEqual({
      seq: 17,
      text: 'Done.\nI committed',
    });
  });

  it('matches through the lab’s normalising rule', () => {
    expect(
      locateQuote('Use **the** new “runner” — fast', [
        { seq: 3, text: 'Use the new "runner" - fast, they said' },
      ]),
    ).toEqual({ seq: 3, text: 'Use the new "runner" - fast' });
  });
});
