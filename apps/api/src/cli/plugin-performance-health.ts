import { createApiDatabase } from '../database.js';
import {
  translateDatabaseError,
  withDatabaseErrorTranslation,
} from '../errors/database-error.js';
import { createPerformanceProjectionService } from '../modules/plugin-performance/index.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

// A read-only operator check that can run independently of Inngest. It never
// acknowledges work, enqueues jobs, or reads event payloads or customer IDs.
const config = loadConfig(process.env);
const logger = createLogger(config);
const database = createApiDatabase(config, (error) =>
  logger.error(
    { err: error },
    'Performance health database idle client failed',
  ),
);
try {
  const lag = await withDatabaseErrorTranslation(() =>
    createPerformanceProjectionService({ database: database.db }).lag(),
  );
  process.stdout.write(`${JSON.stringify(lag)}\n`);
  if (lag.seconds > 900) process.exitCode = 1;
} catch (error) {
  logger.error(
    { err: translateDatabaseError(error) },
    'Performance health check failed',
  );
  process.exitCode = 1;
} finally {
  await database.close();
}
