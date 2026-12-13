import { describe, expect, it } from 'vitest';

import { REDACTED, redact } from '../../src/modules/feedback/redaction.js';

// Agents paste what they sent when they report a failure. Everything that
// looks like a credential is replaced before a report is stored;
// ordinary prose about tokens and passwords is not.
describe('feedback redaction', () => {
  it.each([
    [
      'private_key',
      'Signing failed with -----BEGIN RSA PRIVATE KEY-----\nMIIEow\nIBAAK\n-----END RSA PRIVATE KEY----- in the config.',
      `Signing failed with ${REDACTED} in the config.`,
    ],
    [
      'private_key',
      'Pasted: -----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN and then it cut off',
      `Pasted: ${REDACTED}`,
    ],
    [
      'jwt',
      'The token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U expired.',
      `The token ${REDACTED} expired.`,
    ],
    [
      'bearer_token',
      'I sent Authorization: Bearer abcdef0123456789ABCDEF and got 401.',
      `I sent Authorization: Bearer ${REDACTED} and got 401.`,
    ],
    [
      'api_key',
      'Calling with sk-ant-api03-AbCdEfGhIjKlMnOpQrSt failed.',
      `Calling with ${REDACTED} failed.`,
    ],
    [
      'api_key',
      'git push with ghp_0123456789abcdefghijABCDEFGHIJ was refused.',
      `git push with ${REDACTED} was refused.`,
    ],
    [
      'api_key',
      'AWS said AKIAIOSFODNN7EXAMPLE has no permission.',
      `AWS said ${REDACTED} has no permission.`,
    ],
    [
      'api_key',
      'The Slack bot xoxb-1234567890-abcdefghij could not post.',
      `The Slack bot ${REDACTED} could not post.`,
    ],
    [
      'api_key',
      'I signed it with fbsec_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 by mistake.',
      `I signed it with ${REDACTED} by mistake.`,
    ],
    [
      'assigned_secret',
      'My .env has CLIENT_SECRET=s3cr3t-value-here and the call fails.',
      `My .env has CLIENT_SECRET=${REDACTED} and the call fails.`,
    ],
    [
      'assigned_secret',
      'The body was {"password": "hunter2hunter2"} and login failed.',
      `The body was {"password": "${REDACTED}"} and login failed.`,
    ],
    [
      'assigned_secret',
      'I logged in with "password": "correct horse battery staple" and got 401.',
      `I logged in with "password": "${REDACTED}" and got 401.`,
    ],
    [
      'assigned_secret',
      "The config read api_key: 'my long pass phrase' at the time.",
      `The config read api_key: '${REDACTED}' at the time.`,
    ],
    [
      'assigned_secret',
      'The paste ended at token: "abcdefghijk0123',
      `The paste ended at token: "${REDACTED}`,
    ],
  ] as const)('replaces a %s', (kind, text, expected) => {
    const result = redact(text);
    expect(result.text).toBe(expected);
    expect([...result.kinds]).toEqual([kind]);
  });

  it('reports a JWT sent as a bearer token once, as a JWT', () => {
    const result = redact(
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    );
    expect(result.text).toBe(`Authorization: Bearer ${REDACTED}`);
    expect([...result.kinds]).toEqual(['jwt']);
  });

  it.each([
    'The token bucket refilled too slowly for my batch job.',
    'I could not find the password reset page in the docs.',
    'Rotating the API key from the dashboard worked fine.',
    'The task-scheduling page says secrets are masked.',
  ])('leaves ordinary text alone: %s', (text) => {
    const result = redact(text);
    expect(result.text).toBe(text);
    expect(result.kinds.size).toBe(0);
  });

  it('scrubs the longest observation in time linear in practice, however its names repeat', () => {
    // 4,000 characters, the observation's limit; with a word boundary to
    // start from, this took over two seconds.
    for (const text of ['a-token-'.repeat(500), 'token.'.repeat(666)]) {
      const started = performance.now();
      redact(text);
      expect(performance.now() - started, text.slice(0, 16)).toBeLessThan(200);
    }
  });

  it('never makes text longer, so stored text stays within its limit', () => {
    const shortest = [
      'xoxb-1234567890',
      'token=12345678',
      'AKIAIOSFODNN7EXAMPLE',
    ];
    for (const text of shortest) {
      expect(redact(text).text.length).toBeLessThanOrEqual(text.length);
    }
  });
});
