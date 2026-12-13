import type { DatabaseRuntime } from '@agentrail/db';
import type { FastifyPluginAsync } from 'fastify';
import type { ApiConfig } from '../plugins/config.js';

/**
 * The routes for a customer's own ClickHouse as a journey source, which only
 * the Cloud API entry point builds; Core registers them where it is handed
 * them and refuses ClickHouse settings without them.
 */
export type ClickHouseRoutesFactory = (input: {
  readonly config: ApiConfig;
  readonly database: DatabaseRuntime['db'];
  readonly reportFailure: (error: Error) => void;
  readonly warn: (message: string) => void;
}) => FastifyPluginAsync;
