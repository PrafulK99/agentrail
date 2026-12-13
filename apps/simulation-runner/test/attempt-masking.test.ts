import { readFileSync } from 'node:fs';

import {
  attemptAgentReportSchemas,
  attemptReportEnvelope,
} from '@agentrail/contracts';
import { byLength } from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  closedValuesOf,
  maskLine,
  recordSecrets,
  secretsFromMail,
  credentialHeaderValues,
  tokensInResponses,
} from '../images/discovery/attempt-masking.ts';

/**
 * Where a brand discovery attempt's record masks a secret, by its length
 * (`images/discovery/attempt-masking.ts`; runtime LLD 5.1). The lines are
 * shaped as the proxy, Claude Code's stream and the CDP log write them; the
 * values are made up.
 */

const exchange = (request: object, response: object = { status: 200 }) =>
  JSON.stringify({
    seq: 7,
    t: '2026-11-20T10:00:00.000Z',
    phase: 'agent',
    event: { type: 'exchange', client: '127.0.0.1', request, response },
  });

describe("an attempt record's masking, by length", () => {
  it('puts a long value on the global list and a short one only in place', () => {
    expect(byLength(['re_made_up_9f3a7c21', 'null', 'k3y'])).toEqual({
      global: ['re_made_up_9f3a7c21'],
      short: ['null', 'k3y'],
    });
  });

  it('masks a short credential inside a header, and leaves the same word elsewhere', () => {
    const line = exchange(
      {
        method: 'GET',
        url: 'https://api.mailer.test/emails',
        headers: { authorization: 'Bearer k3y' },
      },
      { status: 200, body: '{"name":"k3y","note":"the k3y field"}' },
    );
    const masked = JSON.parse(maskLine(line, ['k3y'], new Set())) as {
      event: { request: { headers: object }; response: { body: string } };
    };
    expect(masked.event.request.headers).toEqual({
      authorization: 'Bearer ###',
    });
    // A body field that is exactly it is masked; a sentence that holds it is not.
    expect(JSON.parse(masked.event.response.body)).toEqual({
      name: '###',
      note: 'the k3y field',
    });
  });

  it('masks a short code sent as a form field, and leaves a JSON null alone', () => {
    const line = exchange({
      method: 'POST',
      url: 'https://mailer.test/verify',
      body: 'code=481920&next=%2Fonboarding',
      extra: null,
    });
    const masked = maskLine(line, ['481920', 'null'], new Set());
    expect(masked).toContain('code=%23%23%23%23%23%23');
    expect(masked).toContain('"extra":null');
  });

  // A key supplied as a query parameter (the key maker's `as query, name
  // api_key`, handed to job attempts in PRODUCT_KEY) is short when the
  // product's keys are. Fails if someone masks a short value only in headers
  // and bodies: the key would stay readable in every recorded URL.
  it('masks a short key as a query value in every URL, and leaves the same word elsewhere', () => {
    const request = exchange({
      method: 'GET',
      url: 'https://api.mailer.test/emails?api_key=k3y&limit=10',
      headers: { 'user-agent': 'curl/8.5.0' },
    });
    const page = JSON.stringify({
      url: 'https://mailer.test/docs?key=k3y#auth',
      title: 'the k3y field',
    });
    const command = JSON.stringify({
      type: 'assistant',
      input: { command: 'curl "https://api.mailer.test/emails?api_key=k3y"' },
    });
    const masked = [request, page, command].map((line) =>
      maskLine(line, ['k3y'], new Set()),
    );
    expect(masked[0]).toContain('emails?api_key=###&limit=10');
    expect(masked[1]).toContain('docs?key=####auth');
    expect(masked[1]).toContain('the k3y field');
    expect(masked[2]).toContain('emails?api_key=###\\"');
  });

  // The agent's own text ends a URL with whatever comes next: markdown's
  // `)`, a sentence's `.`, a backtick, a shell's `|`, JSON written inside a
  // string (`\"`). Fails if someone captures a value up to a fixed set of
  // separators and compares it whole: each of these kept the key readable.
  it('masks a short query key whatever follows it, and not a longer value', () => {
    const texts = [
      '[the call](https://x.example.com/e?api_key=k3y)',
      'I called https://x.example.com/e?api_key=k3y.',
      '`curl https://x.example.com/e?api_key=k3y`',
      'curl https://x.example.com/e?api_key=k3y | jq',
      String.raw`{"command":"curl \"https://x.example.com/e?api_key=k3y\""}`,
    ];
    for (const text of texts) {
      const { t } = JSON.parse(
        maskLine(JSON.stringify({ text: 'x', t: text }), ['k3y'], new Set()),
      ) as { t: string };
      expect(t).toContain('api_key=###');
      expect(t).not.toContain('k3y');
    }
    // Encoded another way than encodeURIComponent's (`%21` for `!`).
    const encoded = JSON.stringify({
      t: 'https://x.example.com/e?k=ab%21c&x=1',
    });
    expect(maskLine(encoded, ['ab!c'], new Set())).toContain('k=######&x=1');
    const longer = JSON.stringify({
      t: 'https://x.example.com/e?api_key=k3yy',
    });
    expect(maskLine(longer, ['k3y'], new Set())).toBe(longer);
  });

  // A loaded browser state's HttpOnly cookies include flags (`1`, `true`).
  // Fails if someone lists a short cookie as a secret: `?page=1` would read
  // `?page=#` in every URL, and a job's page matching, which keeps the
  // query, would fail; the short key handed in is still masked.
  it('leaves ?page=1 readable beside a short cookie flag, and masks a short query key', () => {
    const { short } = recordSecrets({
      handedIn: [],
      environment: { PRODUCT_KEY: 'k3y' },
      loadedCookies: [
        { value: '1', httpOnly: true },
        { value: 'true', httpOnly: true },
        { value: 'sess_0195b2aa_9f3a7c21', httpOnly: true },
      ],
      seen: [],
      saved: [],
      mailTexts: [],
      recordTexts: [],
      network: '',
    });
    const line = JSON.stringify({
      url: 'https://api.mailer.test/emails?page=1&debug=true&api_key=k3y',
    });
    expect(maskLine(line, short, new Set())).toContain(
      'emails?page=1&debug=true&api_key=###',
    );
  });

  it('masks a code inside the read_mail answer the recorder gave, and nowhere else in a sentence', () => {
    const answer =
      '{"messages":[{"received":"2026-11-20T10:01:00.000Z","from":"Mailer","subject":"Your code","text":"Your code is 481920."}]}';
    const result = JSON.stringify({
      seq: 12,
      event: {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', content: [{ type: 'text', text: answer }] },
          ],
        },
      },
    });
    const typed = JSON.stringify({
      seq: 13,
      event: { type: 'assistant', note: 'I will type 481920 now' },
    });
    expect(maskLine(result, ['481920'], new Set([answer]))).toContain(
      'Your code is ######.',
    );
    expect(maskLine(typed, ['481920'], new Set([answer]))).toBe(typed);
  });

  it("finds a mail's code only when the agent then sent it as a whole field", () => {
    const mail =
      'Your Mailer code is 481920. Verify: https://mailer.test/v?token=tok_made_up_0123456789';
    const stream = JSON.stringify({
      seq: 14,
      event: { type: 'assistant', input: { element: 'Code', text: '481920' } },
    });
    expect(secretsFromMail([mail], [stream]).sort()).toEqual([
      '481920',
      'tok_made_up_0123456789',
    ]);
    expect(secretsFromMail([mail], ['{"seq":1,"event":{}}'])).toEqual([
      'tok_made_up_0123456789',
    ]);
  });

  const real = JSON.parse(
    readFileSync(
      new URL('fixtures/attempt-mail/real-mail.json', import.meta.url),
      'utf8',
    ),
  ) as {
    larderReset: { mail: { text: string }; report: Record<string, unknown> };
    agentrailCode: { mail: { text: string }; typed: object };
  };

  // Larder's real recovery: the reset mail says "password" and the report
  // says method "password", so the report reached the API as "########" and
  // was refused. Fails if someone lets a plain word of a mail be a code.
  it('takes no plain word of a real reset mail for a code, and still finds a real code', () => {
    const { mail, report } = real.larderReset;
    const stream = JSON.stringify({ seq: 40, event: { input: report } });
    expect(secretsFromMail([mail.text], [stream])).toEqual([]);
    const code = real.agentrailCode;
    const typed = JSON.stringify({ seq: 22, event: { input: code.typed } });
    expect(secretsFromMail([code.mail.text], [typed])).toEqual(['730514']);
  });

  // Fails if someone stops reading a closed value out of the report's
  // JSON Schema (the recorder's list would miss "password" and the report
  // would be masked again).
  it('reads the getting-in report’s closed values from its schema', () => {
    const closed = closedValuesOf(
      z.toJSONSchema(
        attemptReportEnvelope(attemptAgentReportSchemas.getting_in),
      ),
    );
    for (const value of ['password', 'recovered', 'web_app', 'other', 'agent'])
      expect(closed).toContain(value);
    expect(closed).not.toContain(real.larderReset.report['signInUrl']);
  });

  // Fails if someone keeps only the named fields: a product's `authToken`
  // JWT would stay readable; matches names in one spelling only: an opaque
  // `refreshToken` or `access_token` would; or takes every field ending in "token": a
  // `pageToken` cursor is no secret.
  it('takes a JWT under any field ending in token, and leaves other values there', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJtYWRlX3VwIjp0cnVlfQ.bWFkZS11cA';
    const network = exchange(
      { method: 'POST', url: 'https://app.example.com/session' },
      {
        status: 200,
        body: JSON.stringify({
          data: {
            authToken: jwt,
            refreshToken: 'AMf-vBopaque_made_up_0123456789',
            access_token: 'at_opaque_made_up_9876543210',
            pageToken: 'next-2',
            csrfToken: 'x9',
          },
        }),
      },
    );
    expect(tokensInResponses(network).sort()).toEqual(
      [
        'AMf-vBopaque_made_up_0123456789',
        'at_opaque_made_up_9876543210',
        jwt,
      ].sort(),
    );
  });
});

describe('the credentials a header carried', () => {
  // Larder Kitchen's signed-in call (keys' network seq 136), with two short
  // cookies and a quoted one beside its session: a short value (a locale, a
  // consent flag) would be masked inside every header and every equal field,
  // and a quoted one is escaped in the record, so only its inside is found.
  // Fails if someone takes cookies of any length, keeps a cookie's quotes, or
  // leaves a short Authorization value (a Basic credential) out.
  it('takes the long cookies without quotes and every Authorization value, and leaves short cookies', () => {
    const line = JSON.parse(
      readFileSync(
        new URL(
          'fixtures/network/larder-signed-in-headers.jsonl',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { event: { request: { headers: Record<string, string> } } };
    const { headers } = line.event.request;
    headers['cookie'] =
      `${headers['cookie'] ?? ''}; lang=en; consent=1; pref="quoted_value_1234567890"`;
    // A short Authorization value (Basic for user:pass) is a credential.
    headers['proxy-authorization'] = 'Basic dXNlcjpwYXNz';
    const found = credentialHeaderValues(JSON.stringify(line));
    expect(found).toContain('quoted_value_1234567890');
    expect(found).not.toContain('"quoted_value_1234567890"');
    expect(found).not.toContain('en');
    expect(found).not.toContain('1');
    expect(found).toContain('made_up_session_value_7c1e9a42b0d3e5f8');
    expect(found).toContain('dXNlcjpwYXNz');
  });
});
