import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * A message's headers as the network record keeps them
 * (`images/base/network-proxy/recorded_headers.py`), asked the way the addon
 * asks it. The values are made up.
 */

const SCRIPT = resolve(
  import.meta.dirname,
  '..',
  'images/base/network-proxy/recorded_headers.py',
);

const PRODUCT_TOKEN =
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.bWFkZS11cC1zaWduYXR1cmU';
const PLACEHOLDER = 're_Pl4ceh0lderMadeUp00000000';

function recorded(message: {
  readonly headers: readonly (readonly [string, string])[];
  readonly credentials: boolean;
  readonly placeholder?: string;
}): unknown {
  const run = spawnSync('python3', ['-B', '-I', SCRIPT], {
    input: JSON.stringify(message),
    encoding: 'utf8',
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return JSON.parse(run.stdout.trim()) as unknown;
}

describe("the network record's headers", () => {
  // Fails if someone stops marking a credential header in a run's record:
  // a product's bearer token reached prod records whole this way.
  it('marks what follows the scheme, a bare key, and an api-key header, in a run', () => {
    expect(
      recorded({
        credentials: true,
        headers: [
          ['Authorization', `Bearer ${PRODUCT_TOKEN}`],
          ['Proxy-Authorization', 'lin_api_made_up_7c2e9f3a1b'],
          ['X-Api-Key', 'am_us_made_up_0123456789abcdef'],
          ['Accept', 'application/json'],
        ],
      }),
    ).toEqual({
      authorization: 'Bearer [argus-secret]',
      'proxy-authorization': '[argus-secret]',
      'x-api-key': '[argus-secret]',
      accept: 'application/json',
    });
  });

  // Fails if someone marks the placeholder: the record says the request was
  // sent with it, which is worth nothing outside the run.
  it("keeps the test key's placeholder, as itself and as a Basic credential", () => {
    const basic = Buffer.from(`${PLACEHOLDER}:`).toString('base64');
    expect(
      recorded({
        credentials: true,
        placeholder: PLACEHOLDER,
        headers: [
          ['Authorization', `Bearer ${PLACEHOLDER}`],
          ['Proxy-Authorization', `Basic ${basic}`],
        ],
      }),
    ).toEqual({
      authorization: `Bearer ${PLACEHOLDER}`,
      'proxy-authorization': `Basic ${basic}`,
    });
  });

  // Fails if someone marks credential headers in a brand discovery
  // attempt's record: its keys check reads them, and its recorder masks them.
  it('leaves credential headers to a discovery attempt, and still marks its cookies', () => {
    expect(
      recorded({
        credentials: false,
        headers: [
          ['Authorization', `Bearer ${PRODUCT_TOKEN}`],
          ['Cookie', 'sid=made-up-session; theme=dark'],
        ],
      }),
    ).toEqual({
      authorization: `Bearer ${PRODUCT_TOKEN}`,
      cookie: 'sid=[argus-secret]; theme=[argus-secret]',
    });
  });
});
