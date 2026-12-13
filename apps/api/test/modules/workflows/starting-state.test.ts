import { describe, expect, it } from 'vitest';

import { InvariantViolationError } from '../../../src/errors/invariant-violation-error.js';
import { writeOverlay } from '../../../src/modules/workflows/starting-state.js';

describe('writeOverlay', () => {
  // Fails if someone drops the guard: a path the validator should have
  // refused would be tarred and unpacked outside the repository.
  it.each([
    ['an absolute path', '/etc/profile'],
    ['a path that climbs out', 'src/../../.bashrc'],
  ])('writes nothing for %s', async (_name, path) => {
    const written: unknown[] = [];
    const store = {
      create: (request: unknown) => {
        written.push(request);
        return Promise.reject(new Error('not reached'));
      },
    };

    await expect(
      writeOverlay(store, 'workflows/o/w/v/overlay.tar', [
        { path: 'src/lib/mailer.ts', content: 'export {};\n' },
        { path, content: 'export MAILER_API_KEY=re_test\n' },
      ]),
    ).rejects.toBeInstanceOf(InvariantViolationError);
    expect(written).toEqual([]);
  });
});
