import { createServer, type RequestListener, type Server } from 'node:http';

import type { DatabaseRuntime } from '@agentrail/db';
import { afterEach, describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { AuthenticationError } from '../../src/errors/index.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const config: ApiConfig = {
  appEnv: 'test',
  host: '127.0.0.1',
  port: 0,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

function database(): DatabaseRuntime {
  return {
    db: {} as DatabaseRuntime['db'],
    poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
    close: () => Promise.resolve(),
  };
}

let server: Server | undefined;

afterEach(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => (error ? reject(error) : resolve()));
    });
  }
  server = undefined;
});

async function authMdSource(handler: RequestListener): Promise<string> {
  server = createServer(handler);
  const port = await new Promise<number>((resolve, reject) => {
    server?.once('error', reject);
    server?.listen(0, '127.0.0.1', () => {
      const address = server?.address();
      if (!address || typeof address === 'string') {
        reject(new Error('auth.md source did not bind a TCP port'));
        return;
      }
      resolve(address.port);
    });
  });
  return `http://127.0.0.1:${port}/auth.md`;
}

describe('agent authentication discovery', () => {
  it('publishes RFC 9728 metadata and challenges protected requests with its URL', async () => {
    const app = await buildApp({
      config,
      database: database(),
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.reject(new AuthenticationError('Sign in to continue.')),
        },
        externalAuth: createExternalAuthStub(),
        agentAuth: {
          resource: 'https://api.example.com/',
          authorizationServer: 'https://example.authkit.test/',
          authMdSourceUrl: 'https://example.authkit.test/auth.md',
          authMdTimeoutMs: 1_000,
        },
      },
    });

    const metadata = await app.inject({
      method: 'GET',
      url: '/.well-known/oauth-protected-resource',
    });
    expect(metadata.statusCode, metadata.body).toBe(200);
    expect(metadata.json()).toEqual({
      resource: 'https://api.example.com/',
      authorization_servers: ['https://example.authkit.test'],
      scopes_supported: ['discovery:read', 'product:access'],
      bearer_methods_supported: ['header'],
    });

    const protectedResponse = await app.inject({
      method: 'POST',
      url: '/v1/auth/bootstrap',
    });
    expect(protectedResponse.statusCode).toBe(401);
    expect(protectedResponse.headers['www-authenticate']).toBe(
      'Bearer resource_metadata="https://api.example.com/.well-known/oauth-protected-resource"',
    );
    await app.close();
  });

  it('proxies only the configured auth.md source without forwarding caller credentials', async () => {
    let forwardedAuthorization: string | undefined;
    const sourceUrl = await authMdSource((request, response) => {
      forwardedAuthorization = request.headers.authorization;
      response
        .writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' })
        .end('# Synthetic agent authentication\n');
    });
    const app = await buildApp({
      config,
      database: database(),
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.reject(new AuthenticationError('Sign in to continue.')),
        },
        externalAuth: createExternalAuthStub(),
        agentAuth: {
          resource: 'https://api.example.com/',
          authorizationServer: 'https://example.authkit.test/',
          authMdSourceUrl: sourceUrl,
          authMdTimeoutMs: 1_000,
        },
      },
    });

    const response = await app.inject({
      method: 'GET',
      url: '/auth.md',
      headers: { authorization: 'Bearer must-not-be-forwarded' },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['content-type']).toContain('text/markdown');
    expect(response.body).toBe('# Synthetic agent authentication\n');
    expect(forwardedAuthorization).toBeUndefined();
    await app.close();
  });

  it('fails closed when auth.md exceeds the response limit', async () => {
    const sourceUrl = await authMdSource((_request, response) => {
      response
        .writeHead(200, { 'content-type': 'text/markdown' })
        .end('x'.repeat(262_145));
    });
    const app = await buildApp({
      config,
      database: database(),
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.reject(new AuthenticationError('Sign in to continue.')),
        },
        externalAuth: createExternalAuthStub(),
        agentAuth: {
          resource: 'https://api.example.com/',
          authorizationServer: 'https://example.authkit.test/',
          authMdSourceUrl: sourceUrl,
          authMdTimeoutMs: 1_000,
        },
      },
    });

    const response = await app.inject({ method: 'GET', url: '/auth.md' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      code: 'AGENT_AUTH_INSTRUCTIONS_UNAVAILABLE',
    });
    expect(response.body).not.toContain('x'.repeat(100));
    await app.close();
  });
});
