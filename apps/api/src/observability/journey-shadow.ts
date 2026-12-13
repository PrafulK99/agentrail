import type { ApiConfig } from '../plugins/config.js';
import {
  initializeShadowTracing,
  type JourneyShadowRuntime,
} from '../adapters/agentrail/shadow-runtime.js';
import { createLogger } from './logger.js';

/**
 * The journey shadow, when it is configured: agentrail-node beside the
 * Sentry `initializeSentry` started, at preload. Its failures are reported
 * like the API's own.
 */
export function initializeJourneyShadow(
  config: ApiConfig,
  reportShadowFailure: (error: unknown) => void = () => undefined,
): Promise<JourneyShadowRuntime> | undefined {
  const shadow = config.journeyRecorder?.shadow;
  if (shadow === undefined) return undefined;
  const diagnosticLogger = createLogger(config);
  return initializeShadowTracing(
    shadow,
    (error) => {
      diagnosticLogger.error(
        { err: error, operation: 'journey-shadow' },
        'shadow capture failed',
      );
      reportShadowFailure(error);
    },
    (health) => {
      diagnosticLogger.info(
        { operation: 'journey-shadow-health', ...health },
        'shadow capture health',
      );
    },
  );
}
