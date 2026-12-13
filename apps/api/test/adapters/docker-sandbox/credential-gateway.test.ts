import { get } from 'node:http';
import { expect, it } from 'vitest';
import {
  credentialHeaders,
  startCredentialGateway,
} from '../../../src/adapters/docker-sandbox/credential-gateway.js';

const rules = [
  {
    host: 'example.com',
    pathPrefix: '/model/v1',
    headers: { 'x-api-key': 'synthetic-test-secret' },
  },
];

it('adds a credential only to the configured HTTPS host and path subtree', () => {
  expect(
    credentialHeaders(rules, new URL('https://example.com/model/v1/chat')),
  ).toEqual(rules[0]?.headers);
  for (const address of [
    'https://example.com/model/v10/chat',
    'https://example.com/model/v1/../../report',
    'https://example.com.example.net/model/v1/chat',
    'http://example.com/model/v1/chat',
    'https://example.com:444/model/v1/chat',
  ])
    expect(credentialHeaders(rules, new URL(address))).toEqual({});
});

it('rejects use of a sandbox gateway without its disposable proxy identity', async () => {
  const gateway = await startCredentialGateway({
    rules,
    bindHost: '127.0.0.1',
    sandboxHost: '127.0.0.1',
  });
  try {
    const proxy = new URL(gateway.proxyUrl);
    proxy.username = '';
    proxy.password = '';
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(proxy, { signal: AbortSignal.timeout(2_000) }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).once('error', reject);
    });
    expect(status).toBe(407);
  } finally {
    await gateway.close();
  }
});
