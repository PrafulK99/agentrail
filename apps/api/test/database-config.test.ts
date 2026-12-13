import { describe, expect, it } from 'vitest';

import {
  API_STATEMENT_TIMEOUT_MS,
  apiDatabaseConfig,
} from '../src/database.js';
import type { ApiConfig } from '../src/plugins/config.js';

function config(appEnv: ApiConfig['appEnv']): ApiConfig {
  return {
    appEnv,
    host: '127.0.0.1',
    port: 3001,
    corsAllowedOrigins: ['http://localhost:3000'],
    database: {
      connectionString: 'postgresql://argus:argus@localhost:5432/argus',
      maxConnections: 5,
      connectionTimeoutMs: 5_000,
      idleTimeoutMs: 30_000,
    },
  };
}

describe('API database config', () => {
  it.each([
    // RDS Proxy rejects a `statement_timeout` startup parameter, which failed
    // the first dev deploy. Neither mocks nor the local database can show
    // that, so the deployed config itself must not ask for one.
    ['dev', {}],
    // No proxy and no role defaults: the API sends its own budget.
    ['test', { statementTimeoutMs: API_STATEMENT_TIMEOUT_MS }],
  ] as const)(
    'sends a startup statement timeout only where no RDS Proxy rejects it (%s)',
    (appEnv, statementTimeout) => {
      expect(apiDatabaseConfig(config(appEnv))).toStrictEqual({
        ...config(appEnv).database,
        ...statementTimeout,
      });
    },
  );
});
