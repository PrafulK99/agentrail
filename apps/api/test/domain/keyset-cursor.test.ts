import { describe, expect, it } from 'vitest';

import {
  decodeOrderedKeysCursor,
  decodeTextIdCursor,
  decodeTimestampIdCursor,
  encodeOrderedKeysCursor,
} from '../../src/domain/keyset-cursor.js';
import { ValidationError } from '../../src/errors/index.js';

const ID = '00000000-0000-4000-8000-000000000000';

function encoded(value: object): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

// A cursor is opaque but not trusted: one PostgreSQL cannot compare against
// is the client's invalid request, not a query that fails as our error.
describe('a cursor the API could not have issued', () => {
  it('refuses a time before the first year PostgreSQL stores', () => {
    const cursor = encoded({
      v: 1,
      kind: 'current_user_organizations',
      createdAt: new Date('-005000-01-01T00:00:00.000Z').toISOString(),
      id: ID,
    });

    expect(() =>
      decodeTimestampIdCursor('current_user_organizations', cursor),
    ).toThrow(ValidationError);
  });

  it('refuses a key holding the NUL character', () => {
    const cursor = encoded({ v: 1, kind: 'tags', key: 'a\u0000b', id: ID });

    expect(() => decodeTextIdCursor('tags', cursor)).toThrow(ValidationError);
  });

  // Fails if a cursor over rows keyed by several texts is accepted with the
  // wrong number of keys or a key PostgreSQL cannot hold, so the page's
  // comparison reads an undefined or refused value instead of a clear 400.
  it('refuses keys of the wrong count or holding the NUL character', () => {
    const expected = {
      ordering: 'calls.desc',
      value: 'number',
      keys: 2,
    } as const;
    const cursor = (keys: unknown) =>
      encoded({
        v: 1,
        kind: 'connector_tools',
        ordering: 'calls.desc',
        value: 3,
        keys,
      });

    expect(
      decodeOrderedKeysCursor(
        'connector_tools',
        expected,
        encodeOrderedKeysCursor('connector_tools', {
          ordering: 'calls.desc',
          value: 3,
          keys: ['tools/call', 'search'],
        }),
      ),
    ).toEqual({
      ordering: 'calls.desc',
      value: 3,
      keys: ['tools/call', 'search'],
    });
    for (const keys of [['tools/call'], ['tools/call', 'a\u0000b'], 'x'])
      expect(() =>
        decodeOrderedKeysCursor('connector_tools', expected, cursor(keys)),
      ).toThrow(ValidationError);
  });
});
