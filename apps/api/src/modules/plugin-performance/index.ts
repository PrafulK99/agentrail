export {
  createTrackingService,
  type TrackingService,
} from './tracking-service.js';

export {
  capturePerformanceFacts,
  captureQueuedPerformanceFacts,
  readPerformanceAuthorization,
  validatePerformanceEvidence,
  type PerformanceAuthorization,
} from './capture-service.js';
export {
  createPerformanceProjectionService,
  type PerformanceProjectionService,
} from './projection-service.js';
export {
  PERFORMANCE_EVIDENCE_ARRIVED,
  performanceEvidenceArrivedSchema,
} from './events.js';
export { plugin as findPlugin } from './plugin-registry-repository.js';
export {
  createPluginRegistryService,
  pluginMcpTarget,
  type PluginRegistryService,
} from './plugin-registry-service.js';
import type { FastifyPluginAsync } from 'fastify';
import type { PluginRegistryService } from './plugin-registry-service.js';
import { pluginRegistryRoutes } from './routes.js';
import { performanceRoutes } from './performance-routes.js';
import type { PerformanceReadService } from './performance-read-service.js';
export {
  createPerformanceReadService,
  type PerformanceReadService,
} from './performance-read-service.js';
export const pluginPerformanceModule: FastifyPluginAsync<{
  registry: PluginRegistryService;
  performance: PerformanceReadService;
}> = async (app, options) => {
  await app.register(pluginRegistryRoutes, options);
  await app.register(performanceRoutes, options);
};
