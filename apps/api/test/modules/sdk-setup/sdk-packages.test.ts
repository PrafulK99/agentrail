import { describe, expect, it } from 'vitest';

import { receiverBelowMinimum } from '../../../src/modules/sdk-setup/domain/sdk-packages.js';

/** Whether a command-line tool's receiver declares an SDK too old to read its mark. */

describe('a receiver below its minimum', () => {
  // Fails if someone reads a PEP 440 specifier as an npm range (a comma
  // list, `~=` or `>` would be unreadable or misread), a Go version with its
  // `v`, drops Poetry's `^` and `~` (a pyproject's usual constraint), or
  // claims a receiver with no lower bound is below.
  it.each([
    ['agentrail-node', '^0.3.0', 'below'],
    ['agentrail-node', '^0.4.0', 'meets'],
    ['agentrail-edge', 'workspace:*', 'unknown'],
    ['agentrail-go', 'v0.3.2', 'below'],
    ['agentrail-go', 'v0.5.1', 'meets'],
    ['agentrail-python', '>=0.3,<1', 'meets'],
    ['agentrail-python', '~=0.2.9', 'below'],
    ['agentrail-python', '==0.4.1', 'meets'],
    ['agentrail-python', '>0.2.9', 'below'],
    ['agentrail-python', '>=0.2,>=0.3', 'meets'],
    ['agentrail-python', '^0.3.1', 'meets'],
    ['agentrail-python', '^0.2.0', 'below'],
    ['agentrail-python', '~0.2', 'below'],
    ['agentrail-python', '<1', 'unknown'],
    ['agentrail-python', '*', 'unknown'],
  ] as const)('reads %s %s as %s', (sdk, range, answer) => {
    expect(receiverBelowMinimum(sdk, range)).toBe(answer);
  });
});
