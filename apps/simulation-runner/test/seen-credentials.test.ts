import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The credentials a message's sign-in headers carry
 * (`images/base/network-proxy/seen_credentials.py`), asked the way the addon
 * asks it: with the message's header pairs. The values are made up; the
 * header shapes are the ones Mailer's API and dashboard use.
 */

const SCRIPT = resolve(
  import.meta.dirname,
  '..',
  'images/base/network-proxy/seen_credentials.py',
);

function seenIn(headers: readonly (readonly [string, string])[]): unknown {
  const run = spawnSync('python3', ['-B', '-I', SCRIPT], {
    input: JSON.stringify(headers),
    encoding: 'utf8',
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return JSON.parse(run.stdout.trim()) as unknown;
}

describe('the credentials seen in sign-in headers', () => {
  it('takes what follows the scheme of an Authorization header', () => {
    expect(
      seenIn([
        ['Content-Type', 'application/json'],
        ['Authorization', 'Bearer re_made_up_9f3a'],
      ]),
    ).toEqual(['re_made_up_9f3a']);
  });

  it('takes a key sent bare, with no scheme', () => {
    expect(seenIn([['Authorization', 'lin_api_made_up_7c2e']])).toEqual([
      'lin_api_made_up_7c2e',
    ]);
  });

  it('takes nothing from a scheme word with nothing after it', () => {
    expect(seenIn([['Authorization', 'Bearer']])).toEqual([]);
  });

  it('takes a Basic credential, and the login and password inside it', () => {
    const credential = Buffer.from('agentrail:made-up-pass').toString('base64');
    expect(seenIn([['authorization', `Basic ${credential}`]])).toEqual([
      credential,
      'agentrail',
      'made-up-pass',
    ]);
  });

  // Fails if someone stops reading these headers: a key sent in one would
  // stay in every other file of the record.
  it('takes a Proxy-Authorization credential and an api-key header whole', () => {
    expect(
      seenIn([
        ['Proxy-Authorization', 'Bearer made_up_proxy_token_1'],
        ['X-Api-Key', 'am_us_made_up_0123456789'],
        ['api-key', 'made-up-azure-style-key'],
      ]),
    ).toEqual([
      'made_up_proxy_token_1',
      'am_us_made_up_0123456789',
      'made-up-azure-style-key',
    ]);
  });

  it('takes a cookie the product marked HttpOnly, and no other cookie', () => {
    expect(
      seenIn([
        ['Set-Cookie', 'session=made-up-session; Path=/; HttpOnly; Secure'],
        ['Set-Cookie', 'theme=dark; Path=/'],
      ]),
    ).toEqual(['made-up-session']);
  });

  // A product's `Set-Cookie: consent=1; HttpOnly`. Fails if someone takes
  // a short HttpOnly cookie: `1` would mask every `?page=1` in the record.
  it('takes no HttpOnly cookie under 14 bytes, a flag rather than a session', () => {
    expect(
      seenIn([
        ['Set-Cookie', 'consent=1; Path=/; HttpOnly'],
        ['Set-Cookie', 'sid=a1b2c3d4e5f6g7h8; Path=/; HttpOnly'],
      ]),
    ).toEqual(['a1b2c3d4e5f6g7h8']);
  });

  it('takes nothing from a Cookie header, whose values carry no mark', () => {
    expect(seenIn([['Cookie', 'session=made-up-session; theme=dark']])).toEqual(
      [],
    );
  });
});
