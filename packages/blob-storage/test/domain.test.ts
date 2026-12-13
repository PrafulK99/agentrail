import { describe, expect, it } from 'vitest';

import { blobKey } from '../src/index.js';

describe('blob-storage domain values', () => {
  it.each([
    '',
    '/absolute',
    '../escape',
    'safe/../escape',
    'safe\\ambiguous',
    'safe//empty',
    'safe/./dot',
    'safe/\u0000control',
  ])('rejects a non-normalized blob key: %s', (value) => {
    expect(() => blobKey(value)).toThrow('blob key');
  });
});
