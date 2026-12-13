import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  askPersonaPage,
  personaAt,
  PersonaPageError,
} from '../images/base/driver/persona-client.ts';

/**
 * The driver's side of the persona: a question posted under the run's own
 * base URL at the credential gateway, through a real HTTP server standing in
 * for the gateway, because what is checked is what goes over the wire and
 * what a refused or unreachable gateway leaves the driver holding.
 */

describe('asking the persona', () => {
  const TOKEN = 'sk-argus-stand-in.not-a-signature';

  it('posts the question under the run’s own base URL, and keeps a refusal’s status and words', async () => {
    const seen: { url: string; body: string }[] = [];
    const answers = [
      { status: 200, body: '{"reply":"SQLite."}' },
      { status: 502, body: 'no key for this provider' },
      {
        status: 502,
        body: '{"code":"UPSTREAM_REJECTED","message":"The persona could not answer: Workers AI answered HTTP 503.","requestId":"req-1"}',
      },
      {
        status: 200,
        body: '{"reply":"Done.","action":{"kind":"open_link","url":"https://app.ledgerline.test/signup"}}',
      },
    ];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      request.on('end', () => {
        seen.push({ url: request.url ?? '', body });
        const answer = answers[seen.length - 1];
        response.writeHead(answer?.status ?? 500);
        response.end(answer?.body);
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/r/${TOKEN}/v1`;
    const question = {
      via: 'turn',
      agentText: 'Which database?',
      options: [],
    } as const;

    try {
      const ask = personaAt(base);
      expect(await ask(question)).toEqual({ kind: 'reply', reply: 'SQLite.' });
      expect(await ask(question)).toEqual({
        kind: 'failed',
        reason: 'the persona answered 502: no key for this provider',
      });
      // The API's envelope: its sentence is the reason, not the JSON around it.
      expect(await ask(question)).toEqual({
        kind: 'failed',
        reason:
          'the persona answered 502: The persona could not answer: Workers AI answered HTTP 503.',
      });
      // The simulated user's action rides with its words; fails if someone
      // drops it, and the link is never opened.
      expect(await ask(question)).toEqual({
        kind: 'reply',
        reply: 'Done.',
        action: {
          kind: 'open_link',
          url: 'https://app.ledgerline.test/signup',
        },
      });
    } finally {
      server.close();
    }
    expect(seen[0]).toEqual({
      url: `/r/${TOKEN}/v1/persona`,
      body: JSON.stringify(question),
    });
  });

  it('says why when the gateway cannot be reached, without the token its address holds', async () => {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    server.close();
    await once(server, 'close');

    const answer = await personaAt(
      `http://127.0.0.1:${String(port)}/r/${TOKEN}`,
    )({ via: 'turn', agentText: 'Which database?', options: [] });

    expect(answer).toMatchObject({
      kind: 'failed',
      reason: expect.stringContaining('ECONNREFUSED') as string,
    });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });

  // Fails if someone stops sending `acceptsNullNode: true` on `consent_button`,
  // rejects `{ node: null }`, allows negative/zero node sentinels, or copies
  // the raw malformed 200 response body into `PersonaPageError`.
  it('advertises acceptsNullNode for consent_button, accepts { node: null }, and rejects malformed bodies without leaking them', async () => {
    const LEAK_CONSENT = 'sensitive-consent-body-leak';
    const LEAK_LOGIN = 'sensitive-login-body-leak';
    const LEAK_RAW = 'sensitive-non-object-body-leak';
    const seen: unknown[] = [];
    const answers = [
      { status: 200, body: '{"node":null}' },
      { status: 200, body: '{"node":4}' },
      { status: 200, body: JSON.stringify({ node: -1, extra: LEAK_CONSENT }) },
      { status: 200, body: '{"node":0}' },
      {
        status: 200,
        body: JSON.stringify({
          login: 0,
          password: 2,
          submit: 3,
          extra: LEAK_LOGIN,
        }),
      },
      { status: 200, body: JSON.stringify(LEAK_RAW) },
    ];
    let index = 0;
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      request.on('end', () => {
        seen.push(JSON.parse(body));
        const answer = answers[index];
        index += 1;
        response.writeHead(answer?.status ?? 500, {
          'content-type': 'application/json',
        });
        response.end(answer?.body);
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/r/${TOKEN}/v1`;
    const page = {
      url: 'https://app.example.com/oauth/consent',
      nodes: [{ n: 4, role: 'button', name: 'Approve' }],
    };

    try {
      expect(await askPersonaPage(base, 'consent_button', page)).toEqual({
        node: null,
      });
      expect(await askPersonaPage(base, 'consent_button', page)).toEqual({
        node: 4,
      });

      const badConsent = await askPersonaPage(
        base,
        'consent_button',
        page,
      ).catch((error: unknown) => error);
      expect(badConsent).toBeInstanceOf(PersonaPageError);
      expect((badConsent as Error).message).toBe(
        "the persona's consent_button answer must be { node: positive integer | null }",
      );
      expect((badConsent as Error).message).not.toContain(LEAK_CONSENT);

      await expect(
        askPersonaPage(base, 'consent_button', page),
      ).rejects.toThrow(PersonaPageError);

      const badLogin = await askPersonaPage(base, 'login_fields', page).catch(
        (error: unknown) => error,
      );
      expect(badLogin).toBeInstanceOf(PersonaPageError);
      expect((badLogin as Error).message).toBe(
        "the persona's login_fields answer must be { login, password, submit } positive integers",
      );
      expect((badLogin as Error).message).not.toContain(LEAK_LOGIN);

      const nonObject = await askPersonaPage(base, 'signed_in', page).catch(
        (error: unknown) => error,
      );
      expect(nonObject).toBeInstanceOf(PersonaPageError);
      expect((nonObject as Error).message).toBe(
        "the persona's signed_in answer must be a JSON object",
      );
      expect((nonObject as Error).message).not.toContain(LEAK_RAW);
    } finally {
      server.close();
    }

    expect(seen[0]).toEqual({
      purpose: 'consent_button',
      page,
      acceptsNullNode: true,
    });
    expect(seen[4]).toEqual({ purpose: 'login_fields', page });
    expect(seen[5]).toEqual({ purpose: 'signed_in', page });
  });
});
