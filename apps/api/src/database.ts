import {
  createDatabase,
  type DatabaseConfig,
  type DatabaseRuntime,
} from '@agentrail/db';

import type { ApiConfig } from './plugins/config.js';

export const API_STATEMENT_TIMEOUT_MS = 30_000;

/**
 * Deployed environments reach PostgreSQL through RDS Proxy, which rejects a
 * `statement_timeout` startup parameter ("Feature not supported: RDS Proxy
 * currently doesn't support the option statement_timeout"). There the same
 * budget comes from the application role's default the bootstrap installs, so the
 * API sends none. Local and test databases have no proxy and no role defaults,
 * so the API sends its own.
 */
export function apiDatabaseConfig(config: ApiConfig): DatabaseConfig {
  if (config.appEnv === 'dev' || config.appEnv === 'prod') {
    return config.database;
  }
  return { ...config.database, statementTimeoutMs: API_STATEMENT_TIMEOUT_MS };
}

export function createApiDatabase(
  config: ApiConfig,
  onIdleClientError: (error: Error) => void,
): DatabaseRuntime {
  return createDatabase(apiDatabaseConfig(config), onIdleClientError);
}
