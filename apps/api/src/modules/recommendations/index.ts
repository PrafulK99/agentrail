import type { FastifyPluginAsync } from 'fastify';
import { recommendationRoutes } from './routes.js';
import type { RecommendationReadService } from './read-service.js';
import type { RecommendationTestService } from './test-service.js';
export const recommendationModule: FastifyPluginAsync<{
  service: RecommendationReadService;
  tests?: RecommendationTestService | undefined;
}> = async (app, options) => {
  await app.register(recommendationRoutes, options);
};
export {
  createRecommendationReadService,
  type RecommendationReadService,
} from './read-service.js';
export {
  createRecommendationsService,
  type RecommendationsService,
} from './service.js';
export { readEditedAddresses } from './repository.js';
export {
  createRecommendationTestService,
  type RecommendationTestService,
} from './test-service.js';
