import { expect, it } from 'vitest';
import { secretValueErrors } from '../src/plugins/config.js';

it.each(['ACTOR_TRUST_SECRET', 'ACTOR_TRUST_SECRET_PREVIOUS'])(
  'requires %s only when requested by the stack',
  (key) => {
    expect(secretValueErrors({})).toEqual([]);
    expect(secretValueErrors({}, [key]).map((error) => error.message)).toEqual([
      `${key} is required`,
    ]);
    // A value long enough for the field's own rule (32 characters).
    expect(secretValueErrors({ [key]: 'c'.repeat(32) }, [key])).toEqual([]);
  },
);
