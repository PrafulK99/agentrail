import type { FastifyPluginAsync } from 'fastify';
import { journeyOtlpRoutes } from './otlp-routes.js';
import { createIngestQuota } from './quota.js';
import type { JourneyIngestService } from './ingest-service.js';

import {
  browserScriptRoutes,
  journeyBrowserIngestRoutes,
  journeyIngestRoutes,
  journeySourceRoutes,
  type BrowserScriptRoutesOptions,
  type JourneySourceRoutesOptions,
} from './routes.js';

interface CaptureOptions {
  readonly ingest: JourneyIngestService;
  readonly rawIngestTasks: number;
  readonly schemas?: import('../../ports/capture-observer.js').CaptureSchemas;
  readonly sourcePolicy?: import('../../ports/capture-observer.js').OtlpSourcePolicy;
  readonly extraOtlpComponents?: ReadonlySet<string>;
  readonly collectOtlpSpanAttributes?: boolean;
}

/**
 * The collector's capture routes: what journey sources send events to, behind each
 * source's own secret or public key and nothing else. The `ingest` role
 * serves only these; `web` serves them too, for the API's own recorders,
 * which send to their own process.
 */
export const journeyCaptureRoutes: FastifyPluginAsync<CaptureOptions> = async (
  app,
  {
    ingest,
    rawIngestTasks,
    schemas,
    sourcePolicy,
    extraOtlpComponents,
    collectOtlpSpanAttributes,
  },
) => {
  const options = {
    ingest,
    ...(schemas ? { schemas } : {}),
    ...(sourcePolicy ? { sourcePolicy } : {}),
    checkQuota: createIngestQuota(rawIngestTasks),
    ...(extraOtlpComponents === undefined ? {} : { extraOtlpComponents }),
    ...(collectOtlpSpanAttributes === true
      ? { collectOtlpSpanAttributes: true }
      : {}),
  };
  await app.register(journeyIngestRoutes, options);
  await app.register(journeyOtlpRoutes, options);
  await app.register(journeyBrowserIngestRoutes, options);
};

/**
 * The whole collector: the capture routes, the browser script's file, and
 * the Admin routes that create and revoke journey sources, which need a
 * signed-in person.
 */
export const journeyIngestModule: FastifyPluginAsync<
  CaptureOptions & JourneySourceRoutesOptions & BrowserScriptRoutesOptions
> = async (app, options) => {
  await app.register(journeyCaptureRoutes, options);
  await app.register(browserScriptRoutes, options);
  await app.register(journeySourceRoutes, options);
};

export { readBrowserScript } from './script.js';
export { verifyJourneyShadowSources } from './shadow-service.js';

export {
  createJourneyIngestService,
  type JourneyIngestService,
} from './ingest-service.js';
export {
  createJourneySourceService,
  type JourneySourceService,
} from './service.js';
