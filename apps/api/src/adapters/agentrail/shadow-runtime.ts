import diagnostics from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { init, type AgentrailNode } from 'agentrail-node';
import { mcp } from 'agentrail-node/mcp';
import { pino } from 'agentrail-node/pino';
import type { LoggerOptions } from 'pino';

import type { JourneyShadowConfig } from '../../plugins/config.js';
import type { ShadowJourneyRecorder } from '../../ports/backend-journey-recorder.js';
import {
  createBackendJourneyRecorder,
  journeyArrivals,
} from './backend-journey-recorder.js';
import {
  limitJourneyShadow,
  type AdmissionCounts,
} from './shadow-admission.js';

type ShadowHealth = ReturnType<AgentrailNode['diagnostics']> & {
  admission: AdmissionCounts;
};

export interface JourneyShadowRuntime {
  readonly recorder: ShadowJourneyRecorder;
  readonly loggerHooks: NonNullable<LoggerOptions['hooks']>;
  diagnostics(): ShadowHealth;
}

/**
 * What Node publishes as a server receives a request, just before the server
 * emits it: agentrail-node decides there whether to record it.
 */
const REQUEST_START = 'http.server.request.start';

/**
 * Called only at preload, after Sentry starts and before application
 * imports. agentrail-node keeps its own tracer and request state and
 * registers no OpenTelemetry global, so Sentry's setup is the one it has
 * with the shadow off.
 */
export async function initializeShadowTracing(
  config: JourneyShadowConfig,
  reportFailure: (error: Error) => void,
  reportHealth: (health: ShadowHealth) => void,
): Promise<JourneyShadowRuntime> {
  const admission = limitJourneyShadow(config.intervalMs);
  const arrivals = journeyArrivals((request) => admission.admit(request));
  const client = await init({
    collector: { endpoint: config.endpoint, secret: config.secret },
    hashKey: config.hashKey,
    serviceName: 'agentrail-api-shadow',
    // Backend-only comparison: no shared keys or signed handoff to other surfaces.
    outboundOrigins: [],
    ignoreIncomingRequest: arrivals.ignoreIncomingRequest,
    logs: { uncorrelated: false },
    queue: {
      maxRecords: 256,
      batchSize: 32,
      scheduledDelayMs: 1000,
      exportTimeoutMs: 1000,
      flushTimeoutMs: 2000,
      shutdownTimeoutMs: 2000,
    },
    onError: reportFailure,
  });
  // Subscribed after `init`, so it runs after the SDK has admitted the same request.
  const answering = (message: unknown) => {
    const { request, response } = message as {
      request: IncomingMessage;
      response: ServerResponse;
    };
    admission.answering(request, response);
  };
  diagnostics.subscribe(REQUEST_START, answering);
  const backend = createBackendJourneyRecorder(arrivals, {
    client,
    wrapTool: mcp({ client }).tool,
  });
  const health = () => ({
    admission: admission.counts(),
    ...client.diagnostics(),
  });
  const healthTimer = setInterval(() => {
    reportHealth(health());
  }, 60_000);
  healthTimer.unref();
  return {
    recorder: {
      ...backend,
      async shutdown() {
        clearInterval(healthTimer);
        await backend.shutdown();
        diagnostics.unsubscribe(REQUEST_START, answering);
        reportHealth(health());
      },
    },
    loggerHooks: pino(client),
    diagnostics: health,
  };
}
