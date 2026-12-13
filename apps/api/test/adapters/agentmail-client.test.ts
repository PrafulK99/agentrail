import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { createAgentMailClient } from '../../src/adapters/agentmail/agentmail-client.js';

/**
 * The AgentMail client replaying sanitized captures of AgentMail's own
 * answers (`test/fixtures/agentmail/README.md`) through its `baseUrl`: what it
 * asks for, and what getting in's "read my mail" is handed.
 */

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../fixtures/agentmail/${name}`, import.meta.url),
      'utf8',
    ),
  ) as Record<string, unknown>;

const LIST = fixture('list-messages.json');
const MESSAGES = [fixture('message-1.json'), fixture('message-2.json')];
/** The captured recipient's `+` address is this workspace's. */
const WORKSPACE = '0195b2aa-0000-7000-8000-000000000001';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function replay(messages: readonly Record<string, unknown>[] = MESSAGES) {
  const requests: URL[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://agentmail.test');
    requests.push(url);
    const id = decodeURIComponent(url.pathname.split('/messages/')[1] ?? '');
    const body =
      id === '' ? LIST : messages.find((message) => message.message_id === id);
    response.statusCode = body === undefined ? 404 : 200;
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify(body ?? { name: 'NotFoundError', message: 'no' }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  const { port } = server.address() as AddressInfo;
  const client = createAgentMailClient({
    apiKey: 'not-a-real-key',
    inbox: 'agentrail-test',
    baseUrl: `http://127.0.0.1:${String(port)}`,
  });
  return { client, requests };
}

describe('the AgentMail client on captured answers', () => {
  // Fails if someone drops an include flag: a small product's confirmation
  // with no SPF or DKIM, or a code in spam, would never reach the agent.
  it('asks for spam and unauthenticated mail on every list', async () => {
    const { client, requests } = await replay();
    await client.messagesSince(
      client.addressOf(WORKSPACE),
      new Date('2026-11-20T05:00:00Z'),
    );
    const list = requests.find((url) => url.pathname.endsWith('/messages'));
    expect(list?.searchParams.get('include_spam')).toBe('true');
    expect(list?.searchParams.get('include_unauthenticated')).toBe('true');
  });

  // Fails if someone hands back newest-only, newest first, or without ids:
  // a welcome and a confirmation arrive together, and the recorder leaves
  // out the ones it handed over by id.
  it('hands over every message to the workspace’s address, oldest first, with its id', async () => {
    const { client } = await replay();
    const messages = await client.messagesSince(
      client.addressOf(WORKSPACE),
      new Date('2026-11-20T05:00:00Z'),
    );
    expect(messages.map(({ id, received }) => [id, received])).toEqual([
      ['<synthetic-2@mail.agentmail.test>', '2026-11-20T05:27:42.000Z'],
      ['<synthetic-1@mail.agentmail.test>', '2026-11-20T05:27:59.000Z'],
    ]);
    expect(messages[0]?.text).toContain('https://product.example/confirm');
  });

  // I2. Fails if someone drops mail stamped exactly at `since`: a second mail
  // in the same whole second as one already handed over would be lost.
  it('keeps mail stamped at since', async () => {
    const { client } = await replay();
    const messages = await client.messagesSince(
      client.addressOf(WORKSPACE),
      new Date('2026-11-20T05:27:59.000Z'),
    );
    expect(messages.map(({ id }) => id)).toEqual([
      '<synthetic-1@mail.agentmail.test>',
    ]);
  });

  // Fails if someone stops turning an HTML-only mail into text with its
  // links: a magic link lives in an href. (Synthetic: the captured message
  // with its text removed.)
  it('turns an HTML-only mail into text that keeps its link', async () => {
    const htmlOnly = MESSAGES.map((message) => ({ ...message, text: null }));
    const { client } = await replay(htmlOnly);
    const [first] = await client.messagesSince(
      client.addressOf(WORKSPACE),
      new Date('2026-11-20T05:00:00Z'),
    );
    expect(first?.text).toContain(
      'https://product.example/confirm?token=synthetic-2',
    );
  });
});
