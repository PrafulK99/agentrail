import { describe, expect, it } from 'vitest';

import { withoutRuntimeOwnedTimeoutParameters } from '../src/database.js';

function withOptions(options: string): string {
  const url = new URL('postgresql://argus:argus@localhost:5432/argus');
  url.searchParams.set('options', options);
  return url.toString();
}

function optionsOf(connectionString: string): string | null {
  return new URL(connectionString).searchParams.get('options');
}

describe('runtime-owned timeout parameters', () => {
  it.each([
    '-c statement_timeout=1',
    '-cstatement_timeout=1',
    '-c\tlock_timeout=1',
    '-c idle_in_transaction_session_timeout=1',
    '-cquery_timeout=1',
    '--STATEMENT_TIMEOUT=1',
    '--lock-timeout=1',
    '-c statement_timeout\\=1',
  ])('strips %s from startup options', (options) => {
    expect(
      optionsOf(withoutRuntimeOwnedTimeoutParameters(withOptions(options))),
    ).toBeNull();
  });

  it.each([
    '-c application_name=argus-worker -c TimeZone=UTC',
    "-c application_name=argus'worker",
    '-c application_name=argus\\ worker',
    '-c application_name=argus\\',
  ])('preserves unrelated startup options in %s', (options) => {
    expect(
      optionsOf(withoutRuntimeOwnedTimeoutParameters(withOptions(options))),
    ).toBe(options);
  });

  it('strips a runtime-owned timeout while keeping its neighbours', () => {
    const result = withoutRuntimeOwnedTimeoutParameters(
      withOptions('-c application_name=argus -c statement_timeout=1'),
    );

    expect(optionsOf(result)).toBe('-c application_name=argus');
  });
});
