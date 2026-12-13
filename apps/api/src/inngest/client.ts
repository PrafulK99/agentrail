import { Inngest, type Middleware } from 'inngest';
import type { Logger } from 'pino';

import type { ApiConfig } from '../plugins/config.js';

export function createInngestClient(
  config: ApiConfig,
  logger: Logger,
  options?: {
    fetch?: typeof fetch;
    baseUrl?: string;
    /** Only the client that serves the jobs has any. */
    middleware?: Middleware.Class[];
  },
): Inngest {
  const inngestConfig = config.inngest ?? { isDev: false };

  return new Inngest({
    id: 'argus-api',
    ...(inngestConfig.baseUrl ? { baseUrl: inngestConfig.baseUrl } : {}),
    ...options,
    isDev: inngestConfig.isDev,
    ...(inngestConfig.eventKey ? { eventKey: inngestConfig.eventKey } : {}),
    ...(inngestConfig.signingKey
      ? { signingKey: inngestConfig.signingKey }
      : {}),
    // Always explicit in deployed environments. Without it the SDK derives its
    // environment from ambient branch variables such as BRANCH_NAME or
    // VERCEL_GIT_COMMIT_REF, which routes events to the wrong Inngest
    // environment with no error.
    ...(inngestConfig.env ? { env: inngestConfig.env } : {}),
    logger,
    internalLogger: logger.child({ integration: 'inngest-sdk' }),
  });
}
