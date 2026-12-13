import { initializeJourneyShadow } from './observability/journey-shadow.js';
import { ConfigurationError } from './errors/index.js';
import { loadConfig } from './plugins/config.js';
import type { JourneyShadowRuntime } from './adapters/agentrail/shadow-runtime.js';

let initializationFailure: unknown;
let journeyShadow: JourneyShadowRuntime | undefined;

export function getJourneyShadow(): JourneyShadowRuntime | undefined {
  return journeyShadow;
}

export async function initializeInstrumentation(
  environment: NodeJS.ProcessEnv = process.env,
  initialize: (config: ReturnType<typeof loadConfig>) => void = () => undefined,
  reportShadowFailure?: (error: unknown) => void,
  readConfig: (
    environment: NodeJS.ProcessEnv,
  ) => ReturnType<typeof loadConfig> = loadConfig,
): Promise<void> {
  try {
    const config = readConfig(environment);
    initialize(config);
    journeyShadow = await initializeJourneyShadow(config, reportShadowFailure);
  } catch (error) {
    if (!(error instanceof ConfigurationError)) {
      initializationFailure = error;
    }
  }
}

export function takeInstrumentationFailure(): unknown {
  const failure = initializationFailure;
  initializationFailure = undefined;
  return failure;
}
