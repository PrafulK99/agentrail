import { describe, expect, it } from 'vitest';

import { linkMarker, mintMarker, parseMarker } from '../src/index.js';

/**
 * A marker is a proof only if a corrupted copy can never match another
 * journey's marker. These fail if someone drops the check character, makes
 * parsing case-sensitive, or stops reading Crockford's look-alikes.
 */

const marker = mintMarker(
  Uint8Array.from([0x7f, 0x01, 0xa2, 0x33, 0x9c, 0x40, 0xee, 0x15]),
);
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

describe('marker codec', () => {
  it('reads back what it minted, and a per-link marker with its lane', () => {
    const response = parseMarker(marker);
    expect(response).toEqual({
      valid: true,
      base: marker.slice(0, 13),
      link: null,
    });
    expect(parseMarker(linkMarker(marker, 37))).toEqual({
      valid: true,
      base: marker.slice(0, 13),
      link: 37,
    });
  });

  it.each([
    ['lower case', marker.toLowerCase()],
    ['hyphens an agent inserted', `${marker.slice(0, 5)}-${marker.slice(5)}`],
    [
      'O typed for 0 and I for 1',
      marker.replaceAll('0', 'O').replaceAll('1', 'I'),
    ],
  ])('reads a marker copied with %s', (_case, copied) => {
    expect(parseMarker(copied)).toMatchObject({
      valid: true,
      base: marker.slice(0, 13),
    });
  });

  it('refuses every single-character substitution', () => {
    for (const text of [marker, linkMarker(marker, 5)])
      for (let position = 0; position < text.length; position += 1)
        for (const character of ALPHABET) {
          if (character === text[position]) continue;
          const changed = `${text.slice(0, position)}${character}${text.slice(position + 1)}`;
          expect(
            parseMarker(changed),
            `${changed} at ${String(position)}`,
          ).toMatchObject({
            valid: false,
          });
        }
  });

  it('refuses a marker of the wrong length or with a letter outside the alphabet', () => {
    expect(parseMarker(marker.slice(0, -1))).toEqual({
      valid: false,
      reason: 'length',
    });
    expect(parseMarker(`${marker.slice(0, -1)}U`)).toEqual({
      valid: false,
      reason: 'alphabet',
    });
  });
});
