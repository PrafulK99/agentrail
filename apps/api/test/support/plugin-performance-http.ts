import type { DatabaseRuntime } from '@agentrail/db';
import { buildApp } from '../../src/app.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { createExternalAuthStub } from './external-auth.js';
export function performanceApp(
  runtime: DatabaseRuntime,
  principal: () => AuthenticatedPrincipal,
) {
  return buildApp({
    config: {
      appEnv: 'test',
      host: '127.0.0.1',
      port: 0,
      corsAllowedOrigins: [],
      database: {
        connectionString: 'postgresql://unused',
        maxConnections: 1,
        connectionTimeoutMs: 1000,
        idleTimeoutMs: 1000,
      },
    },
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(principal()),
      },
      externalAuth: createExternalAuthStub(),
    },
  });
}
